import type { BuiltInProtectionStatus, KeywordEntry } from '../../shared/types';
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

/**
 * Provides read-only access to the application-managed built-in adult rule pack.
 * Never mixes built-in entries into the user custom keyword repository and never exposes
 * individual rule phrases to UI surfaces.
 */
export class BuiltInRuleProvider {
  getInternalRuleSpecs(): readonly InternalBuiltInRuleSpec[] {
    return BUILT_IN_ADULT_RULES.map((definition) => ({
      definition,
      keywordEntry: {
        id: `builtin:${definition.id}`,
        phrase: definition.phrase,
        category: BUILT_IN_CATEGORY_LABELS[definition.category],
        enabled: true,
        createdAt: 0,
        updatedAt: 0,
      },
    }));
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
