import { LIMITS } from '../shared/constants';
import type {
  BlockDecision,
  DetectionResult,
  DetectionSource,
  ExtensionSettings,
  KeywordEntry,
} from '../shared/types';
import { builtInRuleProvider } from './built-in-protection/built-in-rule-provider';
import { compileKeywordRule } from './keyword-matcher';
import { normalizeText } from './text-normalizer';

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
  documentGeneration?: number;
  currentGeneration?: number;
}

const VALID_DETECTION_SOURCES = new Set<DetectionSource>([
  'search_input',
  'search_submit',
  'page_title',
  'page_content',
  'dynamic_mutation',
]);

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

function validateDetectionCandidate(
  detection: DetectionResult | null | undefined,
  settings: ExtensionSettings,
  keywordEntry: KeywordEntry | undefined,
  documentGeneration?: number,
  currentGeneration?: number
): { valid: true } | { valid: false; reason: string } {
  if (!detection || typeof detection !== 'object') {
    return { valid: false, reason: 'no_valid_current_match' };
  }

  if (
    typeof detection.detectionId !== 'string' ||
    detection.detectionId.trim().length === 0 ||
    !VALID_DETECTION_SOURCES.has(detection.detectionSource) ||
    typeof detection.matchedKeywordId !== 'string' ||
    detection.matchedKeywordId.trim().length === 0
  ) {
    return { valid: false, reason: 'no_valid_current_match' };
  }

  const normalizedPhrase = normalizeText(
    detection.matchedPhrase || detection.matchedKeyword || ''
  );
  if (!normalizedPhrase) {
    return { valid: false, reason: 'no_valid_current_match' };
  }

  if (detection.ruleSource !== 'custom' && detection.ruleSource !== 'built_in') {
    return { valid: false, reason: 'no_valid_current_match' };
  }

  if (currentGeneration !== undefined) {
    const candidateGeneration = documentGeneration ?? detection.documentGeneration;
    if (candidateGeneration === undefined || candidateGeneration !== currentGeneration) {
      return { valid: false, reason: 'stale_document_generation' };
    }
  }

  if (!settings.protectionEnabled) {
    return { valid: false, reason: 'global_protection_disabled' };
  }

  if (isSearchSource(detection.detectionSource) && !settings.searchProtectionEnabled) {
    return { valid: false, reason: 'search_protection_disabled' };
  }

  if (isPageSource(detection.detectionSource) && !settings.pageProtectionEnabled) {
    return { valid: false, reason: 'page_protection_disabled' };
  }

  if (detection.ruleSource === 'custom') {
    if (!keywordEntry || keywordEntry.id !== detection.matchedKeywordId) {
      return { valid: false, reason: 'keyword_missing_or_disabled' };
    }
    if (!keywordEntry.enabled) {
      return { valid: false, reason: 'keyword_disabled' };
    }
    const compiled = compileKeywordRule(keywordEntry);
    if (!compiled || compiled.normalizedPhrase !== normalizedPhrase) {
      return { valid: false, reason: 'no_valid_current_match' };
    }
  } else {
    if (!builtInRuleProvider.isValidBuiltInDetection(detection)) {
      return { valid: false, reason: 'no_valid_current_match' };
    }
  }

  return { valid: true };
}

/**
 * Independent BlockDecisionEngine responsible for resolving detection results
 * into deterministic, non-conflicting protection actions with loop prevention.
 */
export class BlockDecisionEngine {
  private readonly documentStates = new Map<string, DocumentProtectionState>();

  isDetectionStillValid(input: {
    detection: DetectionResult | null | undefined;
    settings: ExtensionSettings;
    keywordEntry: KeywordEntry | undefined;
    documentGeneration?: number;
    currentGeneration?: number;
  }): boolean {
    return validateDetectionCandidate(
      input.detection,
      input.settings,
      input.keywordEntry,
      input.documentGeneration,
      input.currentGeneration
    ).valid;
  }

  evaluate(input: EvaluateDecisionInput): BlockDecision {
    const {
      detection,
      settings,
      keywordEntry,
      documentKey,
      documentGeneration,
      currentGeneration,
    } = input;

    const validation = validateDetectionCandidate(
      detection,
      settings,
      keywordEntry,
      documentGeneration,
      currentGeneration
    );
    if (!validation.valid) {
      return {
        shouldBlock: false,
        action: 'allow',
        reason: validation.reason,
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
