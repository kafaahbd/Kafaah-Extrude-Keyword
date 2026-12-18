import { compileKeywordRule, type CompiledKeywordRule } from '../keyword-matcher';
import { normalizeText } from '../text-normalizer';
import { isBuiltInRuleEligibleForSource } from './built-in-detection-policy';
import type { BuiltInProtectionStatus, DetectionResult, KeywordEntry } from '../../shared/types';
import {
  BUILT_IN_ADULT_RULES,
  BUILT_IN_CATEGORY_LABELS,
  BUILT_IN_RULE_PACK_METADATA,
} from './built-in-rules';
import type { BuiltInRuleDefinition } from './built-in-rule-types';

export interface InternalBuiltInRuleSpec {
  definition: BuiltInRuleDefinition;
  keywordEntry: KeywordEntry;
}

interface IndexedBuiltInRule {
  spec: InternalBuiltInRuleSpec;
  compiled: CompiledKeywordRule;
}

/**
 * Provides read-only access to the application-managed built-in adult rule pack.
 * Never mixes built-in entries into the user custom keyword repository and never exposes
 * the full internal rule list to UI surfaces.
 */
export class BuiltInRuleProvider {
  private indexedRules: Map<string, IndexedBuiltInRule> | null = null;
  private cachedSpecs: InternalBuiltInRuleSpec[] | null = null;

  private ensureIndex(): {
    specs: InternalBuiltInRuleSpec[];
    index: Map<string, IndexedBuiltInRule>;
  } {
    if (this.cachedSpecs && this.indexedRules) {
      return { specs: this.cachedSpecs, index: this.indexedRules };
    }

    const specs: InternalBuiltInRuleSpec[] = [];
    const index = new Map<string, IndexedBuiltInRule>();

    for (const definition of BUILT_IN_ADULT_RULES) {
      const keywordEntry: KeywordEntry = {
        id: `builtin:${definition.id}`,
        phrase: definition.phrase,
        category: BUILT_IN_CATEGORY_LABELS[definition.category],
        enabled: true,
        createdAt: 0,
        updatedAt: 0,
      };
      const spec: InternalBuiltInRuleSpec = {
        definition,
        keywordEntry,
      };
      specs.push(spec);

      const compiled = compileKeywordRule(keywordEntry);
      if (compiled) {
        index.set(keywordEntry.id, { spec, compiled });
      }
    }

    this.cachedSpecs = specs;
    this.indexedRules = index;
    return { specs, index };
  }

  getInternalRuleSpecs(): readonly InternalBuiltInRuleSpec[] {
    return this.ensureIndex().specs;
  }

  getRuleById(keywordId: string): InternalBuiltInRuleSpec | null {
    if (typeof keywordId !== 'string' || !keywordId.startsWith('builtin:')) {
      return null;
    }
    return this.ensureIndex().index.get(keywordId)?.spec ?? null;
  }

  isValidBuiltInDetection(detection: DetectionResult): boolean {
    if (!detection || detection.ruleSource !== 'built_in') {
      return false;
    }
    if (
      typeof detection.matchedKeywordId !== 'string' ||
      !detection.matchedKeywordId.startsWith('builtin:')
    ) {
      return false;
    }

    const indexed = this.ensureIndex().index.get(detection.matchedKeywordId);
    if (!indexed) {
      return false;
    }

    const normalizedCandidate = normalizeText(
      detection.matchedPhrase || detection.matchedKeyword || ''
    );
    if (!normalizedCandidate || normalizedCandidate !== indexed.compiled.normalizedPhrase) {
      return false;
    }

    return isBuiltInRuleEligibleForSource(
      indexed.spec.definition,
      indexed.compiled,
      detection.detectionSource
    );
  }

  getPackVersion(): string {
    return BUILT_IN_RULE_PACK_METADATA.version;
  }

  getPublicStatus(protectionEnabled: boolean): BuiltInProtectionStatus {
    return {
      active: Boolean(protectionEnabled),
      packEnabled: true,
      readOnly: true,
      version: BUILT_IN_RULE_PACK_METADATA.version,
      categoryLabels: Object.values(BUILT_IN_RULE_PACK_METADATA.categoryLabels),
      description: BUILT_IN_RULE_PACK_METADATA.description,
    };
  }
}

export const builtInRuleProvider = new BuiltInRuleProvider();
