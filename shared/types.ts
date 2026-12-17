export type BlockingMode = 'block_page' | 'go_back';

export type DetectionSource =
  | 'search_input'
  | 'search_submit'
  | 'page_title'
  | 'page_content'
  | 'dynamic_mutation';

export type MatchRule =
  | 'exact_keyword'
  | 'word_boundary_phrase'
  | 'exact_normalized_phrase';

export type RecommendedAction = 'block_page' | 'go_back' | 'allow';

export interface KeywordEntry {
  id: string;
  phrase: string;
  category: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ExtensionSettings {
  protectionEnabled: boolean;
  searchProtectionEnabled: boolean;
  pageProtectionEnabled: boolean;
  defaultBlockingMode: BlockingMode;
  whitelist: string[];
}

export interface DetectionResult {
  detectionId: string;
  matchedKeywordId: string;
  matchedKeyword: string;
  matchedPhrase: string;
  keywordCategory: string;
  matchedText: string;
  detectionSource: DetectionSource;
  matchRule: MatchRule;
  recommendedAction: RecommendedAction;
  timestamp: number;
}

export interface BlockDecision {
  shouldBlock: boolean;
  action: RecommendedAction;
  reason: string;
  detection: DetectionResult | null;
  documentKey: string;
}

export interface KeywordDatabaseExport {
  schemaVersion: 1;
  exportedAt: string;
  keywords: KeywordEntry[];
}

export interface ProtectionStateSnapshot {
  settings: ExtensionSettings;
  keywords: KeywordEntry[];
}
