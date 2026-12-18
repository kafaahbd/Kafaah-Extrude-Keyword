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

export type RuleSource = 'custom' | 'built_in';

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

export interface ProtectionLockSettings {
  enabled: boolean;
  deactivationDelayMinutes: number;
  keywordRemovalDelayMinutes: number;
  maxDelayMinutes: number;
}

export type PendingProtectionActionType =
  | 'disable_protection'
  | 'remove_custom_keyword'
  | 'disable_custom_keyword'
  | 'weaken_custom_keyword'
  | 'change_delay_policy';

export type PendingProtectionActionStatus =
  | 'pending'
  | 'completed'
  | 'cancelled';

export interface PendingKeywordPatch {
  nextPhrase: string;
  nextCategory?: string;
}

export interface PendingDelayPolicyPatch {
  enabled: boolean;
  deactivationDelayMinutes: number;
  keywordRemovalDelayMinutes: number;
  maxDelayMinutes: number;
}

export interface PendingProtectionAction {
  id: string;
  type: PendingProtectionActionType;
  targetId?: string;
  targetLabel?: string;
  keywordPatch?: PendingKeywordPatch;
  delayPolicyPatch?: PendingDelayPolicyPatch;
  createdAt: number;
  dueAt: number;
  status: PendingProtectionActionStatus;
  completedAt?: number;
  cancelledAt?: number;
}

export type ForegroundLockAttemptStatus =
  | 'active'
  | 'completed'
  | 'invalidated'
  | 'cancelled'
  | 'superseded';

export type ForegroundLockLifecycleState =
  | 'launching'
  | 'registering'
  | 'foreground_active'
  | 'completed'
  | 'invalidated'
  | 'cancelled'
  | 'superseded';

export type ForegroundLockInvalidationReason =
  | 'tab_switched'
  | 'window_unfocused'
  | 'page_hidden'
  | 'window_blurred'
  | 'tab_closed'
  | 'tab_navigated'
  | 'heartbeat_stale'
  | 'browser_startup'
  | 'session_invalidated'
  | 'page_unloaded'
  | 'clock_anomaly';

export interface ForegroundLockAttempt {
  attemptId: string;
  actionType: PendingProtectionActionType;
  targetId?: string;
  targetLabel?: string;
  keywordPatch?: PendingKeywordPatch;
  delayPolicyPatch?: PendingDelayPolicyPatch;
  requiredDurationMs: number;
  verifiedElapsedMs: number;
  status: ForegroundLockAttemptStatus;
  lifecycleState?: ForegroundLockLifecycleState;
  launchDeadlineAt?: number | null;
  invalidationReason?: ForegroundLockInvalidationReason;
  tabId?: number;
  windowId?: number;
  lockUrl?: string;
  browserSessionToken?: string;
  runtimeBootId?: string;
  createdAt: number;
  createdPerfMs?: number | null;
  foregroundStartedAt: number | null;
  lastHeartbeatAt: number | null;
  lastHeartbeatPerfMs: number | null;
  completedAt?: number;
  invalidatedAt?: number;
  cancelledAt?: number;
}

export interface ForegroundLockPublicState {
  attempt: ForegroundLockAttempt | null;
  protectionEnabled: boolean;
  remainingMs: number;
  isCountingDown: boolean;
  lifecycleState?: ForegroundLockLifecycleState;
}

export interface BuiltInProtectionStatus {
  active: boolean;
  packEnabled: boolean;
  readOnly: true;
  version: string;
  categoryLabels: string[];
  description: string;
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
  websiteProtectionEnabled: boolean;
  defaultBlockingMode: BlockingMode;
  diagnosticsEnabled: boolean;
  whitelist: string[];
  intervention: InterventionSettings;
  protectionLock: ProtectionLockSettings;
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
  ruleSource?: RuleSource;
  documentGeneration?: number;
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

export interface WebsiteCategory {
  id: string;
  name: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WebsiteRuleEntry {
  id: string;
  ruleId: number;
  hostname: string;
  includeSubdomains: boolean;
  categoryId: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WebsiteWhitelistEntry {
  id: string;
  ruleId: number;
  hostname: string;
  includeSubdomains: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WebsiteRuleExport {
  schemaVersion: 1;
  exportedAt: string;
  categories: WebsiteCategory[];
  domains: WebsiteRuleEntry[];
  whitelist: WebsiteWhitelistEntry[];
}

export interface WebsiteDnrSyncStatus {
  supported: boolean;
  redirectSupported: boolean;
  mode: 'dnr_redirect' | 'dnr_block_fallback' | 'unsupported';
  activeBlockRules: number;
  activeAllowRules: number;
  lastSyncedAt: number;
  error?: string;
}
