import type { TextSafetyEngine } from '../engine/text-safety-engine';
import type { DetectionResult, DetectionSource } from '../shared/types';
import {
  extractPageTitle,
  extractVisibleTextChunks,
  getPrioritizedContentRoots,
  isElementVisible,
  isIgnoredElement,
} from './text-extractor';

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
   * Scans prioritized semantic regions first, then falls back to remaining visible body content.
   */
  scanDocument(): DetectionResult | null {
    if (this.engine.getActiveRuleCount() === 0) {
      return null;
    }

    const titleMatch = this.scanTitle();
    if (titleMatch) {
      return titleMatch;
    }

    if (!document.body) {
      return null;
    }

    const prioritizedRoots = getPrioritizedContentRoots(document);
    for (const root of prioritizedRoots) {
      const match = this.scanSubtree(root, 'page_content');
      if (match) {
        return match;
      }
    }

    return this.scanSubtree(document.body, 'page_content');
  }

  /**
   * Scans only newly added or mutated subtrees to avoid full-DOM rescans.
   */
  scanMutatedElements(elements: Iterable<Element>): DetectionResult | null {
    if (this.engine.getActiveRuleCount() === 0) {
      return null;
    }

    for (const el of elements) {
      if (!el.isConnected || isIgnoredElement(el) || !isElementVisible(el)) {
        continue;
      }

      const match = this.scanSubtree(el, 'dynamic_mutation');
      if (match) {
        return match;
      }
    }

    return null;
  }

  private scanSubtree(root: Element, source: DetectionSource): DetectionResult | null {
    const chunks = extractVisibleTextChunks(root);

    for (const chunk of chunks) {
      const previous = this.scannedElementText.get(chunk.element);
      if (previous === chunk.text) {
        continue;
      }

      this.scannedElementText.set(chunk.element, chunk.text);
      const detection = this.engine.detectFirst(chunk.text, source);
      if (detection) {
        return detection;
      }
    }

    return null;
  }
}
