import { LIMITS } from '../shared/constants';
import type {
  DetectionResult,
  DetectionSource,
  KeywordEntry,
  RecommendedAction,
  RuleSource,
} from '../shared/types';
import { isBuiltInRuleEligibleForSource } from './built-in-protection/built-in-detection-policy';
import { builtInRuleProvider } from './built-in-protection/built-in-rule-provider';
import type { BuiltInRuleDefinition } from './built-in-protection/built-in-rule-types';
import {
  compileKeywordRule,
  matchKeywordRule,
  type CompiledKeywordRule,
  type KeywordMatchHit,
} from './keyword-matcher';
import { matchMultiWordPhrase } from './phrase-matcher';
import {
  extractContextSnippet,
  normalizeText,
  tokenizeWords,
  type TextToken,
} from './text-normalizer';

interface CompiledEngineRule {
  source: RuleSource;
  compiled: CompiledKeywordRule;
  builtInDefinition?: BuiltInRuleDefinition;
}

export interface TextSafetyEngineOptions {
  builtInProtectionEnabled?: boolean;
}

export class TextSafetyEngine {
  private customRules: CompiledEngineRule[] = [];
  private builtInRules: CompiledEngineRule[] = [];
  private combinedRules: CompiledEngineRule[] = [];
  private builtInEnabled: boolean;
  private detectionCounter = 0;

  constructor(
    initialKeywords: KeywordEntry[] = [],
    options: TextSafetyEngineOptions = {}
  ) {
    this.builtInEnabled = options.builtInProtectionEnabled ?? true;
    this.compileBuiltInRules();
    this.updateKeywords(initialKeywords);
  }

  setBuiltInProtectionEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.builtInEnabled === next) {
      return;
    }
    this.builtInEnabled = next;
    this.rebuildCombinedRules();
  }

  isBuiltInProtectionEnabled(): boolean {
    return this.builtInEnabled;
  }

  /**
   * Recompiles user-defined custom keywords without altering the read-only built-in rule pack.
   */
  updateKeywords(keywords: KeywordEntry[]): void {
    const nextCustom: CompiledEngineRule[] = [];
    const seenNormalized = new Set<string>();

    for (const entry of keywords) {
      if (!entry.enabled) {
        continue;
      }

      const compiled = compileKeywordRule(entry);
      if (!compiled) {
        continue;
      }

      if (seenNormalized.has(compiled.normalizedPhrase)) {
        continue;
      }
      seenNormalized.add(compiled.normalizedPhrase);
      nextCustom.push({
        source: 'custom',
        compiled,
      });
    }

    this.customRules = nextCustom;
    this.rebuildCombinedRules();
  }

  getActiveRuleCount(): number {
    return this.combinedRules.length;
  }

  getActiveCustomRuleCount(): number {
    return this.customRules.length;
  }

  /**
   * Scans raw text and returns all matching detection results across active rule sources.
   */
  analyzeText(
    rawText: string,
    source: DetectionSource,
    recommendedAction: RecommendedAction = 'block_page'
  ): DetectionResult[] {
    if (this.combinedRules.length === 0 || !rawText) {
      return [];
    }

    const normalizedText = normalizeText(rawText);
    if (!normalizedText) {
      return [];
    }

    const tokens = tokenizeWords(normalizedText);
    const results: DetectionResult[] = [];

    for (const rule of this.combinedRules) {
      if (
        rule.source === 'built_in' &&
        rule.builtInDefinition &&
        !isBuiltInRuleEligibleForSource(rule.builtInDefinition, rule.compiled, source)
      ) {
        continue;
      }

      const hit = this.evaluateCompiledRule(rule.compiled, normalizedText, tokens);
      if (!hit) {
        continue;
      }

      results.push(
        this.createDetectionResult(rule, hit, normalizedText, source, recommendedAction)
      );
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
    if (this.combinedRules.length === 0 || !rawText) {
      return null;
    }

    const normalizedText = normalizeText(rawText);
    if (!normalizedText) {
      return null;
    }

    const tokens = tokenizeWords(normalizedText);

    for (const rule of this.combinedRules) {
      if (
        rule.source === 'built_in' &&
        rule.builtInDefinition &&
        !isBuiltInRuleEligibleForSource(rule.builtInDefinition, rule.compiled, source)
      ) {
        continue;
      }

      const hit = this.evaluateCompiledRule(rule.compiled, normalizedText, tokens);
      if (!hit) {
        continue;
      }

      return this.createDetectionResult(rule, hit, normalizedText, source, recommendedAction);
    }

    return null;
  }

  private compileBuiltInRules(): void {
    const nextBuiltIn: CompiledEngineRule[] = [];
    const seenNormalized = new Set<string>();

    for (const spec of builtInRuleProvider.getInternalRuleSpecs()) {
      const compiled = compileKeywordRule(spec.keywordEntry);
      if (!compiled || seenNormalized.has(compiled.normalizedPhrase)) {
        continue;
      }
      seenNormalized.add(compiled.normalizedPhrase);
      nextBuiltIn.push({
        source: 'built_in',
        compiled,
        builtInDefinition: spec.definition,
      });
    }

    this.builtInRules = nextBuiltIn;
  }

  private rebuildCombinedRules(): void {
    const merged: CompiledEngineRule[] = [...this.customRules];
    if (this.builtInEnabled) {
      merged.push(...this.builtInRules);
    }
    // Prioritize longer / multi-word rules first for specific match attribution.
    merged.sort(
      (a, b) =>
        b.compiled.normalizedPhrase.length - a.compiled.normalizedPhrase.length
    );
    this.combinedRules = merged;
  }

  private evaluateCompiledRule(
    compiled: CompiledKeywordRule,
    normalizedText: string,
    tokens: TextToken[]
  ): KeywordMatchHit | null {
    return compiled.mode === 'multi_word'
      ? matchMultiWordPhrase(compiled, normalizedText, tokens)
      : matchKeywordRule(compiled, normalizedText, tokens);
  }

  private createDetectionResult(
    rule: CompiledEngineRule,
    hit: KeywordMatchHit,
    normalizedText: string,
    source: DetectionSource,
    recommendedAction: RecommendedAction
  ): DetectionResult {
    this.detectionCounter += 1;
    const timestamp = Date.now();
    const isBuiltIn = rule.source === 'built_in';

    return {
      detectionId: `det_${timestamp}_${this.detectionCounter}`,
      matchedKeywordId: rule.compiled.entry.id,
      // Populate the single triggering phrase for transparent overlay attribution while
      // keeping full webpage context snippets empty for built-in protection detections.
      matchedKeyword: rule.compiled.entry.phrase,
      matchedPhrase: rule.compiled.normalizedPhrase,
      keywordCategory: rule.compiled.entry.category,
      matchedText: isBuiltIn
        ? ''
        : extractContextSnippet(
            normalizedText,
            hit.start,
            hit.end,
            LIMITS.MAX_MATCHED_SNIPPET_LENGTH
          ),
      detectionSource: source,
      matchRule: hit.matchRule,
      recommendedAction,
      ruleSource: rule.source,
      timestamp,
    };
  }
}
