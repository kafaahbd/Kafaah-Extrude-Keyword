import { isExtensionContextValid } from '../browser/browser-adapter';
import { EXTENSION_UI_ATTR, OVERLAY_HOST_ID } from '../shared/constants';
import type { DiagnosticRecorder } from '../shared/diagnostics';
import type { DetectionResult } from '../shared/types';
import type { IncrementalScanSession, PageScanner } from './page-scanner';
import {
  isElementVisible,
  isIgnoredElement,
  resolveNearestBlockContainer,
  type ScanRoot,
} from './text-extractor';

export interface DomMonitorCallbacks {
  onDetection: (detection: DetectionResult, traceId?: string) => void;
  onUrlChanged: (newUrl: string) => void;
  onOverlayDetached?: () => void;
  isConfigReady?: () => boolean;
  shouldScan: () => boolean;
  diagnostics?: DiagnosticRecorder;
}

const MUTATION_DEBOUNCE_MS = 120;
const MUTATION_MAX_WAIT_MS = 350;
const CONTINUATION_DELAY_MS = 16;
const MAX_PENDING_ROOTS_PER_BATCH = 80;
const MAX_OVERFLOW_ROOTS = 320;
const INCREMENTAL_CHUNK_BUDGET = 250;
const INCREMENTAL_TIME_BUDGET_MS = 12;

const OBSERVED_ATTRIBUTES = ['hidden', 'aria-hidden', 'style', 'class'];

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function isExtensionOwnedNode(node: Node | null | undefined): boolean {
  if (!node || node.nodeType !== 1) {
    return false;
  }
  const el = node as Element;
  if (el.id === OVERLAY_HOST_ID || el.hasAttribute(EXTENSION_UI_ATTR)) {
    return true;
  }
  return typeof el.closest === 'function'
    ? Boolean(el.closest(`#${OVERLAY_HOST_ID}, [${EXTENSION_UI_ATTR}]`))
    : false;
}

export class DomMonitor {
  private readonly scanner: PageScanner;
  private readonly callbacks: DomMonitorCallbacks;
  private observer: MutationObserver | null = null;
  private readonly shadowObservers = new WeakMap<ShadowRoot, MutationObserver>();
  private readonly activeObservers = new Set<MutationObserver>();

  private pendingRoots = new Set<ScanRoot>();
  private overflowRoots = new Set<ScanRoot>();
  private overflowCoalescedBody = false;
  private titleDirty = false;

  private activeDocumentSession: IncrementalScanSession | null = null;
  private activeMutationSession: IncrementalScanSession | null = null;

  private debounceTimer: number | null = null;
  private maxWaitTimer: number | null = null;
  private continuationTimer: number | null = null;
  private rafId: number | null = null;
  private firstPendingAt: number | null = null;

  private lastKnownUrl =
    typeof window !== 'undefined' ? window.location.href : '';
  private destroyed = false;
  private lifecycleListenersAttached = false;
  private navigationApiTarget: EventTarget | null = null;

  constructor(scanner: PageScanner, callbacks: DomMonitorCallbacks) {
    this.scanner = scanner;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed || this.observer) {
      return;
    }

    if (!this.lifecycleListenersAttached) {
      this.lifecycleListenersAttached = true;
      window.addEventListener('popstate', this.handleNavigationSignal, true);
      window.addEventListener('hashchange', this.handleNavigationSignal, true);

      const navApi = (window as unknown as { navigation?: EventTarget }).navigation;
      if (navApi && typeof navApi.addEventListener === 'function') {
        this.navigationApiTarget = navApi;
        navApi.addEventListener('currententrychange', this.handleNavigationSignal);
      }

      if (document.readyState !== 'complete') {
        document.addEventListener('readystatechange', this.handleLifecycleStateChange);
        document.addEventListener('DOMContentLoaded', this.handleDomReady, { once: true });
      }
    }

    if (document.documentElement) {
      this.attachObserver();
      this.discoverOpenShadowRoots(document.documentElement);
    }
  }

  destroy(): void {
    this.destroyed = true;

    for (const obs of this.activeObservers) {
      try {
        obs.disconnect();
      } catch {
        // Ignore observer disconnect errors during teardown.
      }
    }
    this.activeObservers.clear();
    this.observer = null;

    this.clearAllTimers();
    this.pendingRoots.clear();
    this.overflowRoots.clear();
    this.overflowCoalescedBody = false;
    this.activeDocumentSession = null;
    this.activeMutationSession = null;

    if (this.lifecycleListenersAttached) {
      this.lifecycleListenersAttached = false;
      window.removeEventListener('popstate', this.handleNavigationSignal, true);
      window.removeEventListener('hashchange', this.handleNavigationSignal, true);
      if (this.navigationApiTarget) {
        this.navigationApiTarget.removeEventListener(
          'currententrychange',
          this.handleNavigationSignal
        );
        this.navigationApiTarget = null;
      }
      document.removeEventListener('readystatechange', this.handleLifecycleStateChange);
      document.removeEventListener('DOMContentLoaded', this.handleDomReady);
    }
  }

  /**
   * Called after settings/keywords load or update so buffered pre-init mutations
   * and the initial document scan execute immediately, even while readyState === 'loading'.
   */
  notifyConfigurationReady(): void {
    if (this.destroyed) {
      return;
    }

    if (!this.observer && document.documentElement) {
      this.attachObserver();
      this.discoverOpenShadowRoots(document.documentElement);
    }

    if (!this.isReady() || !this.callbacks.shouldScan()) {
      return;
    }

    if (this.runInitialScan()) {
      return;
    }

    if (
      this.titleDirty ||
      this.pendingRoots.size > 0 ||
      this.overflowRoots.size > 0 ||
      this.overflowCoalescedBody ||
      this.activeDocumentSession ||
      this.activeMutationSession
    ) {
      this.flush();
    }
  }

  syncUrl(candidateUrl?: string): boolean {
    const nextUrl = candidateUrl ?? window.location.href;
    if (nextUrl && nextUrl !== this.lastKnownUrl) {
      this.lastKnownUrl = nextUrl;
      this.resetPendingState();
      this.scanner.clearCache();
      this.callbacks.onUrlChanged(nextUrl);
      return true;
    }
    return false;
  }

  getPendingQueueStats(): { pendingCount: number; overflowCount: number; coalesced: boolean } {
    return {
      pendingCount: this.pendingRoots.size,
      overflowCount: this.overflowRoots.size,
      coalesced: this.overflowCoalescedBody,
    };
  }

  /**
   * Exposed for deterministic tests that feed MutationRecord arrays directly.
   */
  processMutationRecords(records: MutationRecord[]): void {
    this.handleMutations(records);
  }

  /**
   * Runs an immediate initial scan step (title + initial visible batch) and
   * schedules bounded continuation slices if the page exceeds one batch.
   * Returns true if a match was detected synchronously.
   */
  runInitialScan(): boolean {
    if (this.destroyed || !this.isReady() || !this.callbacks.shouldScan()) {
      return false;
    }

    const diagnostics = this.callbacks.diagnostics;
    const traceId = diagnostics?.createTraceId('init');
    const startedAt = diagnostics?.isEnabled() ? nowMs() : 0;
    diagnostics?.record('initial_scan_start', { traceId });

    const titleMatch = this.scanner.scanTitle();
    if (titleMatch) {
      diagnostics?.record('initial_scan_finish', {
        traceId,
        durationMs: nowMs() - startedAt,
        count: 1,
        ok: true,
      });
      diagnostics?.record('match_found', {
        traceId,
        source: titleMatch.detectionSource,
        matchRule: titleMatch.matchRule,
      });
      this.callbacks.onDetection(titleMatch, traceId);
      return true;
    }

    if (!document.body) {
      diagnostics?.record('initial_scan_finish', {
        traceId,
        durationMs: nowMs() - startedAt,
        count: 0,
        ok: false,
        reason: 'no_body_yet',
      });
      return false;
    }

    const session = this.scanner.createDocumentScanSession();
    if (!session) {
      diagnostics?.record('initial_scan_finish', {
        traceId,
        durationMs: nowMs() - startedAt,
        count: 0,
        ok: true,
      });
      return false;
    }

    const step = this.scanner.stepScanSession(session, {
      maxChunks: INCREMENTAL_CHUNK_BUDGET,
      maxDurationMs: INCREMENTAL_TIME_BUDGET_MS,
    });

    for (const shadowRoot of step.discoveredShadowRoots) {
      this.observeShadowRoot(shadowRoot);
    }

    diagnostics?.record('initial_scan_finish', {
      traceId,
      durationMs: nowMs() - startedAt,
      count: step.chunksEvaluated,
      ok: true,
    });

    if (step.detection) {
      this.activeDocumentSession = null;
      diagnostics?.record('match_found', {
        traceId,
        source: step.detection.detectionSource,
        matchRule: step.detection.matchRule,
      });
      this.callbacks.onDetection(step.detection, traceId);
      return true;
    }

    if (!step.done) {
      this.activeDocumentSession = session;
      this.scheduleContinuation();
    } else {
      this.activeDocumentSession = null;
    }

    return false;
  }

  private isReady(): boolean {
    if (typeof this.callbacks.isConfigReady === 'function') {
      return this.callbacks.isConfigReady();
    }
    return true;
  }

  private resetPendingState(): void {
    this.clearFlushTimers();
    this.pendingRoots.clear();
    this.overflowRoots.clear();
    this.overflowCoalescedBody = false;
    this.titleDirty = false;
    this.activeDocumentSession = null;
    this.activeMutationSession = null;
  }

  private clearFlushTimers(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      window.clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    if (this.rafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.firstPendingAt = null;
  }

  private clearAllTimers(): void {
    this.clearFlushTimers();
    if (this.continuationTimer !== null) {
      window.clearTimeout(this.continuationTimer);
      this.continuationTimer = null;
    }
  }

  private readonly handleLifecycleStateChange = (): void => {
    if (this.destroyed) {
      return;
    }

    if (!this.observer && document.documentElement) {
      this.attachObserver();
      this.discoverOpenShadowRoots(document.documentElement);
    }

    if (
      (document.readyState === 'interactive' || document.readyState === 'complete') &&
      this.isReady() &&
      this.callbacks.shouldScan()
    ) {
      if (this.runInitialScan()) {
        return;
      }
    }

    if (document.readyState === 'complete') {
      document.removeEventListener('readystatechange', this.handleLifecycleStateChange);
    }
  };

  private readonly handleDomReady = (): void => {
    if (this.destroyed) {
      return;
    }
    if (!this.observer && document.documentElement) {
      this.attachObserver();
      this.discoverOpenShadowRoots(document.documentElement);
    }
    if (this.isReady() && this.callbacks.shouldScan()) {
      this.runInitialScan();
    }
  };

  private attachObserver(): void {
    if (this.observer || !document.documentElement || typeof MutationObserver === 'undefined') {
      return;
    }

    this.observer = new MutationObserver(this.handleMutations);
    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: OBSERVED_ATTRIBUTES,
    });
    this.activeObservers.add(this.observer);
  }

  observeShadowRoot(shadowRoot: ShadowRoot): boolean {
    if (
      this.destroyed ||
      !shadowRoot ||
      shadowRoot.mode !== 'open' ||
      this.shadowObservers.has(shadowRoot) ||
      typeof MutationObserver === 'undefined'
    ) {
      return false;
    }

    const host = shadowRoot.host;
    if (host && (isExtensionOwnedNode(host) || isIgnoredElement(host))) {
      return false;
    }

    const observer = new MutationObserver(this.handleMutations);
    observer.observe(shadowRoot, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: OBSERVED_ATTRIBUTES,
    });
    this.shadowObservers.set(shadowRoot, observer);
    this.activeObservers.add(observer);
    this.enqueueRoot(shadowRoot);
    this.discoverOpenShadowRoots(shadowRoot);
    return true;
  }

  private discoverOpenShadowRoots(root: ScanRoot): void {
    try {
      if (root.nodeType === 1) {
        const ownSr = (root as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
        if (ownSr && ownSr.mode === 'open') {
          this.observeShadowRoot(ownSr);
        }
      }

      if (typeof root.querySelectorAll === 'function') {
        const all = root.querySelectorAll('*');
        for (const el of all) {
          const sr = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
          if (sr && sr.mode === 'open') {
            this.observeShadowRoot(sr);
          }
        }
      }
    } catch {
      // Ignore DOM inspection errors on custom elements.
    }
  }

  private readonly handleNavigationSignal = (): void => {
    this.checkForSpaUrlChange();
  };

  private checkForSpaUrlChange(): boolean {
    return this.syncUrl(window.location.href);
  }

  private checkOverlayDetachment(records: MutationRecord[]): boolean {
    for (const record of records) {
      if (record.type !== 'childList' || !record.removedNodes) {
        continue;
      }
      for (const removed of record.removedNodes) {
        if (removed.nodeType === 1 && (removed as Element).id === OVERLAY_HOST_ID) {
          return true;
        }
      }
    }
    return false;
  }

  private readonly handleMutations = (records: MutationRecord[]): void => {
    if (this.destroyed || !isExtensionContextValid()) {
      this.destroy();
      return;
    }

    this.checkForSpaUrlChange();

    if (this.checkOverlayDetachment(records)) {
      this.callbacks.onOverlayDetached?.();
    }

    const ready = this.isReady();
    if (ready && !this.callbacks.shouldScan()) {
      return;
    }

    let queuedNewWork = false;
    const bodyBoundary = document.body ?? document.documentElement;

    for (const record of records) {
      if (isExtensionOwnedNode(record.target)) {
        continue;
      }

      if (record.type === 'attributes') {
        if (record.target.nodeType !== 1) {
          continue;
        }
        const targetEl = record.target as Element;
        if (isIgnoredElement(targetEl)) {
          continue;
        }
        if (targetEl.tagName === 'TITLE') {
          this.titleDirty = true;
          this.scanner.invalidateTitle();
          queuedNewWork = true;
          continue;
        }
        if (!isElementVisible(targetEl)) {
          continue;
        }
        const blockRoot = resolveNearestBlockContainer(targetEl, bodyBoundary) ?? targetEl;
        this.scanner.invalidateElement(blockRoot);
        this.enqueueRoot(blockRoot);
        this.discoverOpenShadowRoots(targetEl);
        queuedNewWork = true;
        continue;
      }

      if (record.type === 'characterData') {
        const parent = record.target.parentElement;
        if (!parent || isIgnoredElement(parent)) {
          continue;
        }
        if (parent.tagName === 'TITLE') {
          this.titleDirty = true;
          this.scanner.invalidateTitle();
          queuedNewWork = true;
          continue;
        }
        const rootBoundary = record.target.getRootNode?.();
        const boundary =
          rootBoundary && rootBoundary.nodeType === 11
            ? (rootBoundary as ShadowRoot)
            : bodyBoundary;
        const blockRoot = resolveNearestBlockContainer(record.target, boundary) ?? parent;
        this.scanner.invalidateElement(blockRoot);
        this.enqueueRoot(blockRoot);
        queuedNewWork = true;
        continue;
      }

      if (record.type === 'childList') {
        const targetEl =
          record.target.nodeType === 1
            ? (record.target as Element)
            : record.target.parentElement;

        if (targetEl && targetEl.tagName === 'TITLE') {
          this.titleDirty = true;
          this.scanner.invalidateTitle();
          queuedNewWork = true;
          continue;
        }

        const rootBoundary = record.target.getRootNode?.();
        const boundary =
          rootBoundary && rootBoundary.nodeType === 11
            ? (rootBoundary as ShadowRoot)
            : bodyBoundary;

        if (record.addedNodes) {
          for (const added of record.addedNodes) {
            if (isExtensionOwnedNode(added)) {
              continue;
            }
            if (added.nodeType === 1) {
              const addedEl = added as Element;
              if (isIgnoredElement(addedEl)) {
                continue;
              }
              const blockRoot = resolveNearestBlockContainer(addedEl, boundary) ?? addedEl;
              this.scanner.invalidateElement(blockRoot);
              this.enqueueRoot(blockRoot);
              this.discoverOpenShadowRoots(addedEl);
              queuedNewWork = true;
            } else if (added.nodeType === 3 && added.parentElement) {
              if (!isIgnoredElement(added.parentElement)) {
                const blockRoot =
                  resolveNearestBlockContainer(added, boundary) ?? added.parentElement;
                this.scanner.invalidateElement(blockRoot);
                this.enqueueRoot(blockRoot);
                queuedNewWork = true;
              }
            }
          }
        }

        // Removing inline elements between text nodes can form a new adjacent phrase.
        if (
          record.removedNodes &&
          record.removedNodes.length > 0 &&
          targetEl &&
          !isIgnoredElement(targetEl) &&
          !isExtensionOwnedNode(targetEl)
        ) {
          let hadRelevantRemoval = false;
          for (const removed of record.removedNodes) {
            if (!isExtensionOwnedNode(removed)) {
              hadRelevantRemoval = true;
              break;
            }
          }
          if (hadRelevantRemoval) {
            const blockRoot = resolveNearestBlockContainer(targetEl, boundary) ?? targetEl;
            this.scanner.invalidateElement(blockRoot);
            this.enqueueRoot(blockRoot);
            queuedNewWork = true;
          }
        }
      }
    }

    if (queuedNewWork) {
      this.callbacks.diagnostics?.record('mutation_detected', {
        count: records.length,
      });

      // Pre-initialization buffering: keep bounded pending roots until config is ready.
      if (ready && (this.titleDirty || this.pendingRoots.size > 0 || this.overflowRoots.size > 0)) {
        this.scheduleFlush();
      }
    }
  };

  private enqueueRoot(element: ScanRoot): void {
    // Check containment against pendingRoots first.
    if (this.insertIntoRootSet(this.pendingRoots, element)) {
      return;
    }

    if (this.pendingRoots.size < MAX_PENDING_ROOTS_PER_BATCH) {
      this.pendingRoots.add(element);
      return;
    }

    // Batch capacity reached: retain overflow in bounded overflowRoots instead of dropping.
    if (this.insertIntoRootSet(this.overflowRoots, element)) {
      return;
    }

    if (this.overflowRoots.size < MAX_OVERFLOW_ROOTS) {
      this.overflowRoots.add(element);
      return;
    }

    // Overflow queue also saturated: coalesce safely onto parent container or document.body.
    const fallbackRoot: ScanRoot | null =
      element.nodeType === 1 && (element as Element).parentElement && (element as Element).parentElement!.tagName !== 'HTML'
        ? (element as Element).parentElement
        : (document.body ?? null);

    if (fallbackRoot && !this.pendingRoots.has(fallbackRoot)) {
      this.overflowRoots.add(fallbackRoot);
    }
    this.overflowCoalescedBody = true;
  }

  private insertIntoRootSet(targetSet: Set<ScanRoot>, candidate: ScanRoot): boolean {
    if (targetSet.has(candidate)) {
      return true;
    }

    if (candidate.nodeType !== 1) {
      return false;
    }

    const candidateEl = candidate as Element;
    for (const existing of targetSet) {
      if (existing.nodeType !== 1) {
        continue;
      }
      const existingEl = existing as Element;
      if (existingEl === candidateEl || existingEl.contains(candidateEl)) {
        return true;
      }
      if (candidateEl.contains(existingEl)) {
        targetSet.delete(existing);
      }
    }

    return false;
  }

  private scheduleFlush(): void {
    if (this.firstPendingAt === null) {
      this.firstPendingAt = nowMs();
    }

    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const diagnostics = this.callbacks.diagnostics;
    const traceId = diagnostics?.createTraceId('sched');
    diagnostics?.record('scan_scheduled', {
      traceId,
      count: this.pendingRoots.size + this.overflowRoots.size,
    });

    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = window.setTimeout(() => {
        this.clearFlushTimers();
        if (this.destroyed || !isExtensionContextValid()) {
          this.destroy();
          return;
        }
        this.flush();
      }, MUTATION_MAX_WAIT_MS);
    }

    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (this.destroyed || !isExtensionContextValid()) {
        this.destroy();
        return;
      }

      const elapsed =
        this.firstPendingAt !== null ? nowMs() - this.firstPendingAt : MUTATION_MAX_WAIT_MS;
      const canUseRaf =
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        typeof window.requestAnimationFrame === 'function' &&
        elapsed < MUTATION_MAX_WAIT_MS - 32;

      if (canUseRaf) {
        if (this.rafId !== null && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(this.rafId);
        }
        this.rafId = window.requestAnimationFrame(() => {
          this.clearFlushTimers();
          this.flush();
        });
      } else {
        this.clearFlushTimers();
        this.flush();
      }
    }, MUTATION_DEBOUNCE_MS);
  }

  private scheduleContinuation(): void {
    if (this.destroyed || this.continuationTimer !== null) {
      return;
    }

    this.continuationTimer = window.setTimeout(() => {
      this.continuationTimer = null;
      if (this.destroyed || !isExtensionContextValid()) {
        this.destroy();
        return;
      }
      this.flush();
    }, CONTINUATION_DELAY_MS);
  }

  private promoteOverflowRoots(): void {
    if (this.overflowRoots.size > 0) {
      for (const root of this.overflowRoots) {
        if (this.pendingRoots.size >= MAX_PENDING_ROOTS_PER_BATCH) {
          break;
        }
        this.overflowRoots.delete(root);
        this.pendingRoots.add(root);
      }
    }

    if (
      this.overflowCoalescedBody &&
      this.overflowRoots.size === 0 &&
      this.pendingRoots.size < MAX_PENDING_ROOTS_PER_BATCH &&
      document.body
    ) {
      this.overflowCoalescedBody = false;
      this.pendingRoots.add(document.body);
    }
  }

  private flush(): void {
    if (this.destroyed || !this.isReady() || !this.callbacks.shouldScan()) {
      this.clearFlushTimers();
      this.pendingRoots.clear();
      this.overflowRoots.clear();
      this.overflowCoalescedBody = false;
      this.titleDirty = false;
      this.activeDocumentSession = null;
      this.activeMutationSession = null;
      return;
    }

    const diagnostics = this.callbacks.diagnostics;
    const traceId = diagnostics?.createTraceId('scan');
    diagnostics?.record('scan_started', {
      traceId,
      count: this.pendingRoots.size + this.overflowRoots.size,
    });

    if (this.titleDirty) {
      this.titleDirty = false;
      const titleMatch = this.scanner.scanTitle();
      if (titleMatch) {
        this.resetPendingState();
        diagnostics?.record('match_found', {
          traceId,
          source: titleMatch.detectionSource,
          matchRule: titleMatch.matchRule,
        });
        this.callbacks.onDetection(titleMatch, traceId);
        return;
      }
    }

    // 1. Continue an active incremental document scan if one is in progress.
    if (this.activeDocumentSession) {
      const docStep = this.scanner.stepScanSession(this.activeDocumentSession, {
        maxChunks: INCREMENTAL_CHUNK_BUDGET,
        maxDurationMs: INCREMENTAL_TIME_BUDGET_MS,
      });
      for (const sr of docStep.discoveredShadowRoots) {
        this.observeShadowRoot(sr);
      }
      if (docStep.detection) {
        this.resetPendingState();
        diagnostics?.record('match_found', {
          traceId,
          source: docStep.detection.detectionSource,
          matchRule: docStep.detection.matchRule,
        });
        this.callbacks.onDetection(docStep.detection, traceId);
        return;
      }
      if (docStep.done) {
        this.activeDocumentSession = null;
      }
    }

    // 2. Promote pending/overflow roots into an incremental mutation scan session.
    this.promoteOverflowRoots();
    if (this.pendingRoots.size > 0) {
      const batch = Array.from(this.pendingRoots);
      this.pendingRoots.clear();

      if (this.activeMutationSession) {
        for (const root of batch) {
          if (!this.activeMutationSession.queuedRoots.has(root)) {
            this.activeMutationSession.queuedRoots.add(root);
            this.activeMutationSession.pendingRoots.push(root);
          }
        }
      } else {
        this.activeMutationSession = this.scanner.createElementsScanSession(
          batch,
          'dynamic_mutation'
        );
      }
    }

    if (this.activeMutationSession) {
      const mutStep = this.scanner.stepScanSession(this.activeMutationSession, {
        maxChunks: INCREMENTAL_CHUNK_BUDGET,
        maxDurationMs: INCREMENTAL_TIME_BUDGET_MS,
      });
      for (const sr of mutStep.discoveredShadowRoots) {
        this.observeShadowRoot(sr);
      }
      if (mutStep.detection) {
        this.resetPendingState();
        diagnostics?.record('match_found', {
          traceId,
          source: mutStep.detection.detectionSource,
          matchRule: mutStep.detection.matchRule,
        });
        this.callbacks.onDetection(mutStep.detection, traceId);
        return;
      }
      if (mutStep.done) {
        this.activeMutationSession = null;
      }
    }

    // 3. If any continuation work remains (doc session, mutation session, or overflow), keep scheduling.
    if (
      this.activeDocumentSession ||
      this.activeMutationSession ||
      this.pendingRoots.size > 0 ||
      this.overflowRoots.size > 0 ||
      this.overflowCoalescedBody
    ) {
      this.scheduleContinuation();
    }
  }
}
