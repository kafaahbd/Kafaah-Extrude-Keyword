export type BrowserFamily = 'chromium' | 'firefox' | 'unknown';

export interface RuntimeCapabilities {
  browserFamily: BrowserFamily;
  hasStorageLocal: boolean;
  hasTabsGoBack: boolean;
  hasOpenOptionsPage: boolean;
}

export interface NavigationResult {
  success: boolean;
  reason: string;
}

export interface ActiveTabInfo {
  id?: number;
  url?: string;
}
