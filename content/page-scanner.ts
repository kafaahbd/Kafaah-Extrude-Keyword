import type { TextSafetyEngine } from '../engine/text-safety-engine';
import type { DetectionResult, DetectionSource } from '../shared/types';
import {
  createTextScanSession,
  extractPageTitle,
  getPrioritizedContentRoots,
  stepTextScanSession,
  type ScanRoot,
  type TextScanSession,
} from './text-extractor';

export interface IncrementalScanSession {
  source: DetectionSource;
  pendingRoots: ScanRoot[];
  queuedRoots: WeakSet<ScanRoot>;
  activeTextSession: TextScanSession | null;
  discoveredShadowRoots: ShadowRoot[];
  chunksEvaluated: number;
  done: boolean;
}

export interface IncrementalScanStepResult {
  detection: DetectionResult | null;
  done: boolean;
  chunksEvaluated: number;
  discoveredShadowRoots: ShadowRoot[];
}

const DEFAULT_BATCH_CHUNK_BUDGET = 250;
const DEFAULT_BATCH_TIME_BUDGET_MS = 12;

export class PageScanner {
  private readonly engine: TextSafetyEngine;
  private scannedElementText = new WeakMap<Element, string>();
  private lastScannedTitle = '';

  constructor(engine: TextSafetyEngine) {
    this.engine = engine;
  }

  clearCache(): void {
    this.scannedElementText = new WeakMap<Element, string>();
    this.lastScannedTitle = '';
  }

  invalidateElement(element: Element | null | undefined): void {
    if (!element) {
      return;
    }
    this.scannedElementText.delete(element);
  }

  invalidateTitle(): void {
    this.lastScannedTitle = '';
  }

  scanTitle(): DetectionResult | null {
    if (this.engine.getActiveRuleCount() === 0) {
      return null;
    }

    const title = extractPageTitle();
    if (!title || title === this.lastScannedTitle) {
      return null;
    }

    this.lastScannedTitle = title;
    return this.engine.detectFirst(title, 'page_title');
  }

  /**
   * Creates a resumable document scan session covering prioritized semantic regions
   * followed by full document.body traversal and any discovered open ShadowRoots.
   */
  createDocumentScanSession(): IncrementalScanSession | null {
    if (this.engine.getActiveRuleCount() === 0 || !document.body) {
      return null;
    }

    const roots: ScanRoot[] = [...getPrioritizedContentRoots(document), document.body];
    return this.createElementsScanSession(roots, 'page_content');
  }

  createElementsScanSession(
    elements: Iterable<ScanRoot>,
    source: DetectionSource = 'dynamic_mutation'
  ): IncrementalScanSession | null {
    if (this.engine.getActiveRuleCount() === 0) {
      return null;
    }

    const pendingRoots: ScanRoot[] = [];
    const queuedRoots = new WeakSet<ScanRoot>();

    for (const root of elements) {
      if (!root || queuedRoots.has(root)) {
        continue;
      }
      queuedRoots.add(root);
      pendingRoots.push(root);
    }

    if (pendingRoots.length === 0) {
      return null;
    }

    return {
      source,
      pendingRoots,
      queuedRoots,
      activeTextSession: null,
      discoveredShadowRoots: [],
      chunksEvaluated: 0,
      done: false,
    };
  }

  /**
   * Advances an incremental scan session up to `maxChunks` / `maxDurationMs`.
   * Evaluates chunks deterministically without skipping content beyond 500 blocks.
   */
  stepScanSession(
    session: IncrementalScanSession,
    options: { maxChunks?: number; maxDurationMs?: number } = {}
  ): IncrementalScanStepResult {
    if (session.done || this.engine.getActiveRuleCount() === 0) {
      session.done = true;
      return {
        detection: null,
        done: true,
        chunksEvaluated: 0,
        discoveredShadowRoots: session.discoveredShadowRoots.splice(0),
      };
    }

    let remainingChunks = options.maxChunks ?? DEFAULT_BATCH_CHUNK_BUDGET;
    const maxDurationMs = options.maxDurationMs ?? DEFAULT_BATCH_TIME_BUDGET_MS;
    const startedAt =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    let stepChunksEvaluated = 0;

    while (remainingChunks > 0) {
      if (!session.activeTextSession) {
        const nextRoot = session.pendingRoots.shift();
        if (!nextRoot) {
          session.done = true;
          break;
        }
        session.activeTextSession = createTextScanSession(nextRoot);
        if (!session.activeTextSession) {
          continue;
        }
      }

      const elapsed =
        (typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now()) - startedAt;
      const remainingDuration = Math.max(1, maxDurationMs - elapsed);

      const step = stepTextScanSession(session.activeTextSession, {
        maxChunks: remainingChunks,
        maxDurationMs: remainingDuration,
      });

      for (const shadowRoot of step.discoveredShadowRoots) {
        session.discoveredShadowRoots.push(shadowRoot);
        if (!session.queuedRoots.has(shadowRoot)) {
          session.queuedRoots.add(shadowRoot);
          session.pendingRoots.push(shadowRoot);
        }
      }

      for (const chunk of step.chunks) {
        stepChunksEvaluated += 1;
        session.chunksEvaluated += 1;
        remainingChunks = Math.max(0, remainingChunks - 1);

        const previous = this.scannedElementText.get(chunk.element);
        if (previous === chunk.text) {
          continue;
        }

        const detection = this.engine.detectFirst(chunk.text, session.source);
        this.scannedElementText.set(chunk.element, chunk.text);
        if (detection) {
          session.done = true;
          session.activeTextSession = null;
          session.pendingRoots.length = 0;
          return {
            detection,
            done: true,
            chunksEvaluated: stepChunksEvaluated,
            discoveredShadowRoots: session.discoveredShadowRoots.splice(0),
          };
        }
      }

      if (step.done) {
        session.activeTextSession = null;
      }

      const currentElapsed =
        (typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now()) - startedAt;
      if (currentElapsed >= maxDurationMs && (session.activeTextSession || session.pendingRoots.length > 0)) {
        break;
      }
    }

    if (!session.activeTextSession && session.pendingRoots.length === 0) {
      session.done = true;
    }

    return {
      detection: null,
      done: session.done,
      chunksEvaluated: stepChunksEvaluated,
      discoveredShadowRoots: session.discoveredShadowRoots.splice(0),
    };
  }

  /**
   * Synchronous full-document scan helper (drains all chunks without truncation).
   */
  scanDocument(): DetectionResult | null {
    if (this.engine.getActiveRuleCount() === 0) {
      return null;
    }

    const titleMatch = this.scanTitle();
    if (titleMatch) {
      return titleMatch;
    }

    const session = this.createDocumentScanSession();
    if (!session) {
      return null;
    }

    while (!session.done) {
      const step = this.stepScanSession(session, {
        maxChunks: 500,
        maxDurationMs: Number.POSITIVE_INFINITY,
      });
      if (step.detection) {
        return step.detection;
      }
    }

    return null;
  }

  /**
   * Scans mutated elements and open shadow roots incrementally until all chunks are examined.
   */
  scanMutatedElements(elements: Iterable<ScanRoot>): DetectionResult | null {
    const session = this.createElementsScanSession(elements, 'dynamic_mutation');
    if (!session) {
      return null;
    }

    while (!session.done) {
      const step = this.stepScanSession(session, {
        maxChunks: 500,
        maxDurationMs: Number.POSITIVE_INFINITY,
      });
      if (step.detection) {
        return step.detection;
      }
    }

    return null;
  }
}
