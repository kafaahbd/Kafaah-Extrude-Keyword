import type { DetectionResult, ExtensionSettings, KeywordEntry } from './types';

export type ExtensionMessage =
  | {
      type: 'GET_PROTECTION_STATE';
    }
  | {
      type: 'REPORT_DETECTION';
      payload: {
        detection: DetectionResult;
        url: string;
        documentKey: string;
      };
    }
  | {
      type: 'REQUEST_GO_BACK';
      payload: {
        detection: DetectionResult;
        url: string;
        documentKey: string;
      };
    }
  | {
      type: 'OPEN_OPTIONS_PAGE';
      payload?: {
        section?: 'general' | 'keywords' | 'whitelist' | 'backup';
      };
    }
  | {
      type: 'STATE_UPDATED';
      payload: {
        settings: ExtensionSettings;
        keywords: KeywordEntry[];
      };
    };

export interface MessageSuccessResponse<T = undefined> {
  ok: true;
  data: T;
}

export interface MessageErrorResponse {
  ok: false;
  error: string;
}

export type MessageResponse<T = undefined> =
  | MessageSuccessResponse<T>
  | MessageErrorResponse;

export interface GoBackResponseData {
  navigated: boolean;
  fallbackAction: 'block_page' | 'none';
  reason: string;
}

export interface ProtectionStateResponseData {
  settings: ExtensionSettings;
  keywords: KeywordEntry[];
}
