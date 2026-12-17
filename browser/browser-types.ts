export type BrowserFamily = 'chromium' | 'firefox' | 'unknown';

export interface RuntimeCapabilities {
  browserFamily: BrowserFamily;
  hasStorageLocal: boolean;
  hasTabsGoBack: boolean;
  hasOpenOptionsPage: boolean;
  hasOffscreenApi: boolean;
  hasDeclarativeNetRequest: boolean;
  hasAlarmsApi: boolean;
  hasWindowsApi: boolean;
}

export interface NavigationResult {
  success: boolean;
  reason: string;
}

export interface ActiveTabInfo {
  id?: number;
  url?: string;
}

export interface NativeDnrRule {
  id: number;
  priority: number;
  action: {
    type: 'block' | 'allow' | 'redirect';
    redirect?: {
      extensionPath?: string;
    };
  };
  condition: {
    urlFilter: string;
    isUrlFilterCaseSensitive?: boolean;
    resourceTypes: string[];
  };
}

export interface DnrUpdateResult {
  ok: boolean;
  error?: string;
}
