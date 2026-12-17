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

export type VisualReminderType = 'none' | 'image' | 'quran' | 'image_and_quran';

export type SoundAlertType = 'none' | 'beep' | 'siren' | 'custom';

export interface InterventionSettings {
  visualReminderEnabled: boolean;
  visualReminderType: VisualReminderType;
  selectedImageId?: string;
  selectedAyahId?: string;
  soundEnabled: boolean;
  soundType: SoundAlertType;
  selectedAudioId?: string;
  soundVolume: number;
  soundDuration: number;
  cooldownSeconds: number;
}

export interface MediaAsset {
  id: string;
  type: 'image' | 'audio';
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

export interface QuranAyah {
  id: string;
  arabicText: string;
  bengaliTranslation: string;
  surahName: string;
  surahNumber: number;
  ayahNumber: number;
  reference?: string;
  createdAt: number;
  updatedAt: number;
}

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
  intervention: InterventionSettings;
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
