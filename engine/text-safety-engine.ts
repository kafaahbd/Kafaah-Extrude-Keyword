import { LIMITS } from '../shared/constants';
import type {
  DetectionResult,
  DetectionSource,
  KeywordEntry,
  RecommendedAction,
} from '../shared/types';
import {
  compileKeywordRule,
  matchKeywordRule,
  type CompiledKeywordRule,
} from './keyword-matcher';
import { matchMultiWordPhrase } from './phrase-matcher';
import {
  extractContextSnippet,
  normalizeText,
  tokenizeWords,
} from './text-normalizer';

export class TextSafetyEngine {
  private compiledRules: CompiledKeywordRule[] = [];
  private detectionCounter = 0;

  constructor(initialKeywords: KeywordEntry[] = []) {
    this.updateKeywords(initialKeywords);
  }

  /**
   * Recompiles enabled keywords into optimized deterministic matching rules.
   */
  updateKeywords(keywords: KeywordEntry[]): void {
    const nextRules: CompiledKeywordRule[] = [];
    const seenNormalized = new Set<string>();

    for (const entry of keywords) {
      if (!entry.enabled) {
        continue;
      }

      const compiled = compileKeywordRule(entry);
      if (!compiled) {
        continue;
      }

      // Deduplicate identical normalized phrases while preserving first entry metadata.
      if (seenNormalized.has(compiled.normalizedPhrase)) {
        continue;
      }
      seenNormalized.add(compiled.normalizedPhrase);
      nextRules.push(compiled);
    }

    // Prioritize longer / multi-word rules first for more specific match attribution.
    nextRules.sort((a, b) => b.normalizedPhrase.length - a.normalizedPhrase.length);
    this.compiledRules = nextRules;
  }

  getActiveRuleCount(): number {
    return this.compiledRules.length;
  }

  /**
   * Scans raw text and returns all matching detection results.
   */
  analyzeText(
    rawText: string,
    source: DetectionSource,
    recommendedAction: RecommendedAction = 'block_page'
  ): DetectionResult[] {
    if (this.compiledRules.length === 0 || !rawText) {
      return [];
    }

    const normalizedText = normalizeText(rawText);
    if (!normalizedText) {
      return [];
    }

    const tokens = tokenizeWords(normalizedText);
    const results: DetectionResult[] = [];

    for (const rule of this.compiledRules) {
      const hit =
        rule.mode === 'multi_word'
          ? matchMultiWordPhrase(rule, normalizedText, tokens)
          : matchKeywordRule(rule, normalizedText, tokens);

      if (!hit) {
        continue;
      }

      this.detectionCounter += 1;
      const timestamp = Date.now();
      results.push({
        detectionId: `det_${timestamp}_${this.detectionCounter}`,
        matchedKeywordId: rule.entry.id,
        matchedKeyword: rule.entry.phrase,
        matchedPhrase: rule.normalizedPhrase,
        keywordCategory: rule.entry.category,
        matchedText: extractContextSnippet(
          normalizedText,
          hit.start,
          hit.end,
          LIMITS.MAX_MATCHED_SNIPPET_LENGTH
        ),
        detectionSource: source,
        matchRule: hit.matchRule,
        recommendedAction,
        timestamp,
      });
    }

    return results;
  }

  /**
   * Fast-path scan returning immediately on the first detected match.
   */
  detectFirst(
    rawText: string,
    source: DetectionSource,
    recommendedAction: RecommendedAction = 'block_page'
  ): DetectionResult | null {
    if (this.compiledRules.length === 0 || !rawText) {
      return null;
    }

    const normalizedText = normalizeText(rawText);
    if (!normalizedText) {
      return null;
    }

    const tokens = tokenizeWords(normalizedText);

    for (const rule of this.compiledRules) {
      const hit =
        rule.mode === 'multi_word'
          ? matchMultiWordPhrase(rule, normalizedText, tokens)
          : matchKeywordRule(rule, normalizedText, tokens);

      if (!hit) {
        continue;
      }

      this.detectionCounter += 1;
      const timestamp = Date.now();
      return {
        detectionId: `det_${timestamp}_${this.detectionCounter}`,
        matchedKeywordId: rule.entry.id,
        matchedKeyword: rule.entry.phrase,
        matchedPhrase: rule.normalizedPhrase,
        keywordCategory: rule.entry.category,
        matchedText: extractContextSnippet(
          normalizedText,
          hit.start,
          hit.end,
          LIMITS.MAX_MATCHED_SNIPPET_LENGTH
        ),
        detectionSource: source,
        matchRule: hit.matchRule,
        recommendedAction,
        timestamp,
      };
    }

    return null;
  }
}
