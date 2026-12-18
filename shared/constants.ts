import type {
  ExtensionSettings,
  InterventionSettings,
  ProtectionLockSettings,
} from './types';

export const APP_NAME = 'Kafaah Web Parenting';
export const APP_VERSION = '0.3.0';

export const STORAGE_KEYS = {
  SETTINGS: 'kafaah_settings_v1',
  KEYWORDS: 'kafaah_keywords_v1',
  AYAHS: 'kafaah_ayahs_v1',
  WEBSITE_RULES: 'kafaah_website_rules_v1',
  WEBSITE_CATEGORIES: 'kafaah_website_categories_v1',
  WEBSITE_WHITELIST: 'kafaah_website_whitelist_v1',
  PENDING_PROTECTION_ACTIONS: 'kafaah_pending_actions_v1',
  FOREGROUND_LOCK_ATTEMPT: 'kafaah_foreground_lock_v1',
  SESSION_LOCK_TOKEN_KEY: 'kafaah_foreground_session_token_v1',
  MIGRATIONS: 'kafaah_migrations_v1',
} as const;

export const LIMITS = {
  MAX_PHRASE_LENGTH: 200,
  MAX_CATEGORY_LENGTH: 60,
  MAX_KEYWORDS: 5000,
  MAX_WHITELIST_ENTRIES: 1000,
  MAX_MATCHED_SNIPPET_LENGTH: 120,
  MAX_OVERLAY_PHRASE_LENGTH: 120,
  MAX_PROTECTED_DOCUMENTS_CACHE: 50,
  GO_BACK_COOLDOWN_MS: 3000,
} as const;

export const PROTECTION_LOCK_LIMITS = {
  MIN_DELAY_MINUTES: 1,
  MAX_DELAY_MINUTES: 1440,
  DEFAULT_DEACTIVATION_DELAY_MINUTES: 1,
  DEFAULT_KEYWORD_REMOVAL_DELAY_MINUTES: 1,
  PRESET_DELAY_MINUTES: [1, 5, 15, 30, 60, 180, 360, 1440] as const,
  ALARM_PREFIX: 'kafaah_protection_lock:',
  RECONCILE_ALARM_NAME: 'kafaah_protection_lock:reconcile',
  MAX_PENDING_ACTIONS: 200,
  MIN_ALARM_LEAD_MS: 1000,
} as const;

export const FOREGROUND_LOCK_LIMITS = {
  LOCK_PAGE_PATH: '/protection-lock.html',
  HEARTBEAT_INTERVAL_MS: 1000,
  MAX_HEARTBEAT_GAP_MS: 7500,
  WINDOW_FOCUS_GRACE_MS: 400,
  LAUNCH_SETTLEMENT_GRACE_MS: 1500,
  REGISTRATION_POLL_MS: 200,
  MIN_CLOCK_BACKWARD_TOLERANCE_MS: -250,
  WINDOW_ID_NONE: -1,
  MAX_HISTORY_ATTEMPTS: 30,
} as const;

export const DEFAULT_PROTECTION_LOCK_SETTINGS: ProtectionLockSettings = {
  enabled: false,
  deactivationDelayMinutes: PROTECTION_LOCK_LIMITS.DEFAULT_DEACTIVATION_DELAY_MINUTES,
  keywordRemovalDelayMinutes: PROTECTION_LOCK_LIMITS.DEFAULT_KEYWORD_REMOVAL_DELAY_MINUTES,
  maxDelayMinutes: PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES,
};

export const MEDIA_LIMITS = {
  MAX_IMAGE_BYTES: 5 * 1024 * 1024, // 5 MB
  MAX_AUDIO_BYTES: 5 * 1024 * 1024, // 5 MB
  MAX_IMAGE_ASSETS: 25,
  MAX_AUDIO_ASSETS: 15,
  ALLOWED_IMAGE_MIME_TYPES: ['image/png', 'image/jpeg', 'image/webp'] as const,
  ALLOWED_AUDIO_MIME_TYPES: [
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/mpeg',
    'audio/mp3',
    'audio/ogg',
  ] as const,
} as const;

export const INTERVENTION_LIMITS = {
  MIN_VOLUME: 0,
  MAX_VOLUME: 1,
  DEFAULT_VOLUME: 0.5,
  MIN_DURATION_SECONDS: 1,
  MAX_DURATION_SECONDS: 15,
  DEFAULT_DURATION_SECONDS: 3,
  MIN_COOLDOWN_SECONDS: 0,
  MAX_COOLDOWN_SECONDS: 300,
  DEFAULT_COOLDOWN_SECONDS: 10,
  MAX_AYAHS: 500,
  MAX_AYAH_TEXT_LENGTH: 4000,
  MAX_SURAH_NAME_LENGTH: 120,
  MAX_REFERENCE_LENGTH: 240,
} as const;

export const DEFAULT_INTERVENTION_SETTINGS: InterventionSettings = {
  visualReminderEnabled: false,
  visualReminderType: 'none',
  selectedImageId: undefined,
  selectedAyahId: undefined,
  soundEnabled: false,
  soundType: 'none',
  selectedAudioId: undefined,
  soundVolume: INTERVENTION_LIMITS.DEFAULT_VOLUME,
  soundDuration: INTERVENTION_LIMITS.DEFAULT_DURATION_SECONDS,
  cooldownSeconds: INTERVENTION_LIMITS.DEFAULT_COOLDOWN_SECONDS,
};

export const DEFAULT_CATEGORIES: readonly string[] = [
  'General',
  'Harmful Content',
  'Adult',
  'Violence',
  'Harassment',
  'Distraction',
  'Custom',
];

export const SUGGESTED_WEBSITE_CATEGORIES: readonly string[] = [
  'Restricted Websites',
  'Adult Content',
  'Custom Category',
];

export const WEBSITE_LIMITS = {
  MAX_DOMAIN_RULES: 1500,
  MAX_WHITELIST_RULES: 500,
  MAX_CATEGORIES: 100,
  MAX_CATEGORY_NAME_LENGTH: 60,
  MIN_DYNAMIC_RULE_ID: 100_000,
  MAX_DYNAMIC_RULE_ID: 999_999,
  BLOCK_RULE_ID_OFFSET: 100_000,
  ALLOW_RULE_ID_OFFSET: 500_000,
  ALLOW_RULE_PRIORITY: 100,
  EXACT_BLOCK_RULE_PRIORITY: 20,
  SUBDOMAIN_BLOCK_RULE_PRIORITY: 10,
} as const;

export const TEST_PHRASE_SAMPLE = {
  phrase: 'kafaah test phrase',
  category: 'Custom',
} as const;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  protectionEnabled: true,
  searchProtectionEnabled: true,
  pageProtectionEnabled: true,
  websiteProtectionEnabled: true,
  defaultBlockingMode: 'block_page',
  diagnosticsEnabled: false,
  whitelist: [],
  intervention: { ...DEFAULT_INTERVENTION_SETTINGS },
  protectionLock: { ...DEFAULT_PROTECTION_LOCK_SETTINGS },
};

export const OVERLAY_HOST_ID = 'kafaah-extrude-keyword-overlay-host';
export const EXTENSION_UI_ATTR = 'data-kafaah-extension-ui';
