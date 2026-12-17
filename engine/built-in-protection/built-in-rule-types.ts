export type BuiltInRuleCategory =
  | 'explicit_adult_search'
  | 'explicit_sexual_content'
  | 'fetish_explicit'
  | 'high_confidence_adult';

export interface BuiltInRuleDefinition {
  id: string;
  phrase: string;
  category: BuiltInRuleCategory;
  searchEnabled: boolean;
  pageEnabled: boolean;
}

export interface BuiltInRulePackMetadata {
  version: string;
  readOnly: true;
  description: string;
  categoryLabels: Record<BuiltInRuleCategory, string>;
}
