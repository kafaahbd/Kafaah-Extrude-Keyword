import { LIMITS } from '../shared/constants';
import type {
  BlockDecision,
  DetectionResult,
  DetectionSource,
  ExtensionSettings,
  KeywordEntry,
} from '../shared/types';

interface DocumentProtectionState {
  blocked: boolean;
  goBackAttemptedAt: number | null;
  fallbackToBlock: boolean;
  lastDetectionId: string | null;
}

export interface EvaluateDecisionInput {
  detection: DetectionResult;
  settings: ExtensionSettings;
  keywordEntry: KeywordEntry | undefined;
  documentKey: string;
}

function isSearchSource(source: DetectionSource): boolean {
  return source === 'search_input' || source === 'search_submit';
}

function isPageSource(source: DetectionSource): boolean {
  return (
    source === 'page_title' ||
    source === 'page_content' ||
    source === 'dynamic_mutation'
  );
}

/**
 * Independent BlockDecisionEngine responsible for resolving detection results
 * into deterministic, non-conflicting protection actions with loop prevention.
 */
export class BlockDecisionEngine {
  private readonly documentStates = new Map<string, DocumentProtectionState>();

  evaluate(input: EvaluateDecisionInput): BlockDecision {
    const { detection, settings, keywordEntry, documentKey } = input;

    if (!settings.protectionEnabled) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: 'global_protection_disabled',
        detection: null,
        documentKey,
      };
    }

    if (keywordEntry && !keywordEntry.enabled) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: 'keyword_disabled',
        detection: null,
        documentKey,
      };
    }

    if (isSearchSource(detection.detectionSource) && !settings.searchProtectionEnabled) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: 'search_protection_disabled',
        detection: null,
        documentKey,
      };
    }

    if (isPageSource(detection.detectionSource) && !settings.pageProtectionEnabled) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: 'page_protection_disabled',
        detection: null,
        documentKey,
      };
    }

    const state = this.getOrCreateState(documentKey);

    if (state.blocked) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: 'duplicate_document_already_blocked',
        detection,
        documentKey,
      };
    }

    if (state.lastDetectionId === detection.detectionId) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: 'duplicate_detection_event',
        detection,
        documentKey,
      };
    }

    state.lastDetectionId = detection.detectionId;

    if (settings.defaultBlockingMode === 'go_back' && !state.fallbackToBlock) {
      const now = Date.now();
      const withinCooldown =
        state.goBackAttemptedAt !== null &&
        now - state.goBackAttemptedAt < LIMITS.GO_BACK_COOLDOWN_MS;

      if (!withinCooldown && state.goBackAttemptedAt === null) {
        state.goBackAttemptedAt = now;
        return {
          shouldBlock: true,
          action: 'go_back',
          reason: 'mode_go_back_requested',
          detection: {
            ...detection,
            recommendedAction: 'go_back',
          },
          documentKey,
        };
      }

      // Loop prevention: if go_back was already attempted for this document, fall back safely.
      state.fallbackToBlock = true;
      state.blocked = true;
      return {
        shouldBlock: true,
        action: 'block_page',
        reason: 'go_back_loop_prevented_fallback_block',
        detection: {
          ...detection,
          recommendedAction: 'block_page',
        },
        documentKey,
      };
    }

    state.blocked = true;
    return {
      shouldBlock: true,
      action: 'block_page',
      reason:
        state.fallbackToBlock
          ? 'go_back_failed_fallback_block'
          : 'mode_block_current_page',
      detection: {
        ...detection,
        recommendedAction: 'block_page',
      },
      documentKey,
    };
  }

  /**
   * Marks a document as requiring fallback to Block Current Page when Go Back fails.
   */
  markGoBackFailed(documentKey: string): void {
    const state = this.getOrCreateState(documentKey);
    state.fallbackToBlock = true;
    state.blocked = true;
  }

  /**
   * Marks a document as actively blocked by the protection overlay.
   */
  markBlocked(documentKey: string): void {
    const state = this.getOrCreateState(documentKey);
    state.blocked = true;
  }

  /**
   * Clears blocked state when overlay mounting failed so subsequent detections can retry.
   */
  markMountFailed(documentKey: string): void {
    const state = this.documentStates.get(documentKey);
    if (!state) {
      return;
    }
    state.blocked = false;
    state.lastDetectionId = null;
  }

  /**
   * Allows re-establishment of protection when an active overlay host is removed unexpectedly,
   * while preserving Go Back loop-prevention history.
   */
  markOverlayDetached(documentKey: string): void {
    const state = this.documentStates.get(documentKey);
    if (!state) {
      return;
    }
    state.blocked = false;
    state.lastDetectionId = null;
  }

  /**
   * Checks whether a document is already in a blocked state.
   */
  isDocumentBlocked(documentKey: string): boolean {
    return this.documentStates.get(documentKey)?.blocked ?? false;
  }

  /**
   * Resets protection state for a document (e.g. when protection is disabled or SPA URL changes).
   */
  resetDocument(documentKey: string): void {
    this.documentStates.delete(documentKey);
  }

  clearAll(): void {
    this.documentStates.clear();
  }

  private getOrCreateState(documentKey: string): DocumentProtectionState {
    const existing = this.documentStates.get(documentKey);
    if (existing) {
      return existing;
    }

    // Evict oldest entry when cache reaches its bound.
    if (this.documentStates.size >= LIMITS.MAX_PROTECTED_DOCUMENTS_CACHE) {
      const oldestKey = this.documentStates.keys().next().value;
      if (oldestKey !== undefined) {
        this.documentStates.delete(oldestKey);
      }
    }

    const created: DocumentProtectionState = {
      blocked: false,
      goBackAttemptedAt: null,
      fallbackToBlock: false,
      lastDetectionId: null,
    };
    this.documentStates.set(documentKey, created);
    return created;
  }
}
