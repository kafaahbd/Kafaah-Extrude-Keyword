import type {
  AudioPlaybackStatus,
  InterventionExecutionResult,
  VisualReminderPayload,
} from '../intervention/intervention-types';
import type {
  DetectionResult,
  ExtensionSettings,
  KeywordEntry,
  SoundAlertType,
  WebsiteDnrSyncStatus,
} from './types';

export type OptionsSectionId =
  | 'general'
  | 'keywords'
  | 'website'
  | 'intervention'
  | 'whitelist'
  | 'backup';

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
      type: 'EXECUTE_INTERVENTION';
      payload: {
        detection: DetectionResult;
        action: 'block_page' | 'go_back';
        url: string;
        documentKey: string;
        triggerAudio: boolean;
      };
    }
  | {
      type: 'GET_VISUAL_REMINDER';
    }
  | {
      type: 'REQUEST_PLAY_SOUND';
      payload?: {
        forceBypassCooldown?: boolean;
        overrideType?: SoundAlertType;
        overrideVolume?: number;
        overrideDuration?: number;
        overrideAudioId?: string;
      };
    }
  | {
      type: 'REQUEST_STOP_SOUND';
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
        section?: OptionsSectionId;
      };
    }
  | {
      type: 'STATE_UPDATED';
      payload: {
        settings: ExtensionSettings;
        keywords: KeywordEntry[];
      };
    }
  | {
      type: 'OFFSCREEN_PLAY_AUDIO';
      payload: {
        soundType: Exclude<SoundAlertType, 'none'>;
        volume: number;
        durationSeconds: number;
        audioId?: string;
      };
    }
  | {
      type: 'OFFSCREEN_STOP_AUDIO';
    }
  | {
      type: 'SYNC_WEBSITE_RULES';
    }
  | {
      type: 'GET_WEBSITE_DNR_STATUS';
    }
  | {
      type: 'CHECK_WEBSITE_ACCESS';
      payload: {
        url: string;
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

export type ExecuteInterventionResponseData = InterventionExecutionResult;
export type VisualReminderResponseData = VisualReminderPayload;
export type SoundStatusResponseData = AudioPlaybackStatus;
export type WebsiteDnrStatusResponseData = WebsiteDnrSyncStatus;
export interface WebsiteAccessCheckResponseData {
  blocked: boolean;
  hostname?: string;
  categoryName?: string;
}
