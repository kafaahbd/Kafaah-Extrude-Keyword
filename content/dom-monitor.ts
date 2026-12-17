import { isExtensionContextValid } from '../browser/browser-adapter';
import type { DetectionResult } from '../shared/types';
import type { PageScanner } from './page-scanner';
import { isIgnoredElement } from './text-extractor';

export interface DomMonitorCallbacks {
  onDetection: (detection: DetectionResult) => void;
  onUrlChanged: (newUrl: string) => void;
  shouldScan: () => boolean;
}

const MUTATION_DEBOUNCE_MS = 180;
const MAX_PENDING_ROOTS_PER_BATCH = 80;

export class DomMonitor {
  private readonly scanner: PageScanner;
  private readonly callbacks: DomMonitorCallbacks;
  private observer: MutationObserver | null = null;
  private pendingRoots = new Set<Element>();
  private titleDirty = false;
  private debounceTimer: number | null = null;
  private rafId: number | null = null;
  private lastKnownUrl = window.location.href;
  private destroyed = false;

  constructor(scanner: PageScanner, callbacks: DomMonitorCallbacks) {
    this.scanner = scanner;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed || this.observer) {
      return;
    }

    window.addEventListener('popstate', this.handleNavigationSignal, true);
    window.addEventListener('hashchange', this.handleNavigationSignal, true);

    if (document.documentElement) {
      this.attachObserver();
    } else {
      document.addEventListener('DOMContentLoaded', this.handleDomReady, { once: true });
    }
  }

  destroy(): void {
    this.destroyed = true;

    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }

    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.pendingRoots.clear();
    window.removeEventListener('popstate', this.handleNavigationSignal, true);
    window.removeEventListener('hashchange', this.handleNavigationSignal, true);
    document.removeEventListener('DOMContentLoaded', this.handleDomReady);
  }

  private readonly handleDomReady = (): void => {
    if (this.destroyed) {
      return;
    }
    this.attachObserver();
    if (this.callbacks.shouldScan()) {
      const detection = this.scanner.scanDocument();
      if (detection) {
        this.callbacks.onDetection(detection);
      }
    }
  };

  private attachObserver(): void {
    if (this.observer || !document.documentElement) {
      return;
    }

    this.observer = new MutationObserver(this.handleMutations);
    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  private readonly handleNavigationSignal = (): void => {
    this.checkForSpaUrlChange();
  };

  private checkForSpaUrlChange(): boolean {
    const currentUrl = window.location.href;
    if (currentUrl !== this.lastKnownUrl) {
      this.lastKnownUrl = currentUrl;
      this.pendingRoots.clear();
      this.scanner.clearCache();
      this.callbacks.onUrlChanged(currentUrl);
      return true;
    }
    return false;
  }

  private readonly handleMutations = (records: MutationRecord[]): void => {
    if (this.destroyed || !isExtensionContextValid()) {
      this.destroy();
      return;
    }

    this.checkForSpaUrlChange();

    if (!this.callbacks.shouldScan()) {
      return;
    }

    for (const record of records) {
      if (record.type === 'characterData') {
        const parent = record.target.parentElement;
        if (!parent || isIgnoredElement(parent)) {
          continue;
        }
        if (parent.tagName === 'TITLE') {
          this.titleDirty = true;
          continue;
        }
        this.enqueueRoot(parent);
        continue;
      }

      if (record.type === 'childList') {
        const targetEl =
          record.target instanceof Element ? record.target : record.target.parentElement;
        if (targetEl && targetEl.tagName === 'TITLE') {
          this.titleDirty = true;
          continue;
        }

        for (const added of record.addedNodes) {
          if (added instanceof Element) {
            if (!isIgnoredElement(added)) {
              this.enqueueRoot(added);
            }
          } else if (added.nodeType === Node.TEXT_NODE && added.parentElement) {
            if (!isIgnoredElement(added.parentElement)) {
              this.enqueueRoot(added.parentElement);
            }
          }
        }
      }
    }

    if (this.titleDirty || this.pendingRoots.size > 0) {
      this.scheduleFlush();
    }
  };

  private enqueueRoot(element: Element): void {
    if (this.pendingRoots.size >= MAX_PENDING_ROOTS_PER_BATCH) {
      return;
    }

    // Avoid queueing a child if an ancestor is already queued in this batch.
    for (const existing of this.pendingRoots) {
      if (existing === element || existing.contains(element)) {
        return;
      }
      if (element.contains(existing)) {
        this.pendingRoots.delete(existing);
      }
    }

    this.pendingRoots.add(element);
  }

  private scheduleFlush(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (this.destroyed || !isExtensionContextValid()) {
        this.destroy();
        return;
      }

      if (document.visibilityState === 'visible' && typeof window.requestAnimationFrame === 'function') {
        if (this.rafId !== null) {
          window.cancelAnimationFrame(this.rafId);
        }
        this.rafId = window.requestAnimationFrame(() => {
          this.rafId = null;
          this.flush();
        });
      } else {
        this.flush();
      }
    }, MUTATION_DEBOUNCE_MS);
  }

  private flush(): void {
    if (this.destroyed || !this.callbacks.shouldScan()) {
      this.pendingRoots.clear();
      this.titleDirty = false;
      return;
    }

    if (this.titleDirty) {
      this.titleDirty = false;
      const titleMatch = this.scanner.scanTitle();
      if (titleMatch) {
        this.pendingRoots.clear();
        this.callbacks.onDetection(titleMatch);
        return;
      }
    }

    if (this.pendingRoots.size === 0) {
      return;
    }

    const batch = Array.from(this.pendingRoots);
    this.pendingRoots.clear();

    const detection = this.scanner.scanMutatedElements(batch);
    if (detection) {
      this.callbacks.onDetection(detection);
    }
  }
}
