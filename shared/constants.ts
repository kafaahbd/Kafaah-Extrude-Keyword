import type { ExtensionSettings } from './types';

export const APP_NAME = 'Kafaah Extrude Keyword';
export const APP_VERSION = '0.1.0';

export const STORAGE_KEYS = {
  SETTINGS: 'kafaah_settings_v1',
  KEYWORDS: 'kafaah_keywords_v1',
} as const;

export const LIMITS = {
  MAX_PHRASE_LENGTH: 200,
  MAX_CATEGORY_LENGTH: 60,
  MAX_KEYWORDS: 5000,
  MAX_WHITELIST_ENTRIES: 1000,
  MAX_MATCHED_SNIPPET_LENGTH: 120,
  MAX_PROTECTED_DOCUMENTS_CACHE: 50,
  GO_BACK_COOLDOWN_MS: 3000,
} as const;

export const DEFAULT_CATEGORIES: readonly string[] = [
  'General',
  'Harmful Content',
  'Adult',
  'Violence',
  'Harassment',
  'Distraction',
  'Custom',
];

export const TEST_PHRASE_SAMPLE = {
  phrase: 'kafaah test phrase',
  category: 'Custom',
} as const;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  protectionEnabled: true,
  searchProtectionEnabled: true,
  pageProtectionEnabled: true,
  defaultBlockingMode: 'block_page',
  whitelist: [],
};

export const OVERLAY_HOST_ID = 'kafaah-extrude-keyword-overlay-host';
export const EXTENSION_UI_ATTR = 'data-kafaah-extension-ui';
