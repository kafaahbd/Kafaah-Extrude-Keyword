import type {
  AudioPlaybackStatus,
  InterventionExecutionResult,
  VisualReminderPayload,
} from '../intervention/intervention-types';
import type { DiagnosticSnapshot, DiagnosticStage } from './diagnostics';
import type {
  BuiltInProtectionStatus,
  DetectionResult,
  ExtensionSettings,
  ForegroundLockAttempt,
  ForegroundLockInvalidationReason,
  ForegroundLockPublicState,
  KeywordEntry,
  PendingDelayPolicyPatch,
  PendingProtectionAction,
  SoundAlertType,
  WebsiteDnrSyncStatus,
} from './types';

export type OptionsSectionId =
  | 'general'
  | 'built_in'
  | 'keywords'
  | 'protection_lock'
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
      type: 'TRIGGER_INTERVENTION_AUDIO';
      payload: {
        detection: DetectionResult;
        action: 'block_page' | 'go_back';
        documentKey: string;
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
        navigationGeneration?: number;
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
    }
  | {
      type: 'TAB_URL_CHANGED';
      payload: {
        url: string;
      };
    }
  | {
      type: 'GET_CONTENT_DIAGNOSTICS';
    }
  | {
      type: 'GET_LOCK_DIAGNOSTICS';
    }
  | {
      type: 'RECORD_LOCK_DIAGNOSTIC';
      payload: {
        stage: DiagnosticStage;
        attemptId?: string;
        action?: string;
        reason?: string;
        errorCode?: string;
        ok?: boolean;
        pageVisible?: boolean;
        windowHasFocus?: boolean;
      };
    }
  | {
      type: 'GET_BUILT_IN_PROTECTION_STATUS';
    }
  | {
      type: 'GET_PROTECTION_LOCK_STATE';
    }
  | {
      type: 'REQUEST_PROTECTION_TOGGLE';
      payload: {
        enabled: boolean;
      };
    }
  | {
      type: 'REQUEST_REMOVE_CUSTOM_KEYWORD';
      payload: {
        keywordId: string;
      };
    }
  | {
      type: 'REQUEST_UPDATE_CUSTOM_KEYWORD';
      payload: {
        keywordId: string;
        patch: {
          phrase?: string;
          category?: string;
          enabled?: boolean;
        };
      };
    }
  | {
      type: 'REQUEST_UPDATE_DELAY_POLICY';
      payload: PendingDelayPolicyPatch;
    }
  | {
      type: 'CANCEL_PENDING_ACTION';
      payload: {
        actionId: string;
      };
    }
  | {
      type: 'RECONCILE_PENDING_ACTIONS';
    }
  | {
      type: 'GET_FOREGROUND_LOCK_STATE';
      payload?: {
        attemptId?: string;
      };
    }
  | {
      type: 'FOCUS_FOREGROUND_LOCK_TAB';
      payload?: {
        attemptId?: string;
      };
    }
  | {
      type: 'REGISTER_FOREGROUND_LOCK_VIEW';
      payload: {
        attemptId: string;
        pageVisible: boolean;
        windowHasFocus: boolean;
      };
    }
  | {
      type: 'FOREGROUND_LOCK_HEARTBEAT';
      payload: {
        attemptId: string;
        pageVisible: boolean;
        windowHasFocus: boolean;
      };
    }
  | {
      type: 'FOREGROUND_LOCK_INTERRUPTED';
      payload: {
        attemptId: string;
        reason: ForegroundLockInvalidationReason;
      };
    }
  | {
      type: 'RETRY_FOREGROUND_LOCK_ATTEMPT';
      payload: {
        attemptId: string;
        pageVisible?: boolean;
        windowHasFocus?: boolean;
      };
    }
  | {
      type: 'CANCEL_FOREGROUND_LOCK_ATTEMPT';
      payload: {
        attemptId: string;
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

export interface ProtectionLockOperationResponseData {
  appliedImmediately: boolean;
  pendingCreated: boolean;
  message?: string;
  action?: PendingProtectionAction;
  foregroundAttempt?: ForegroundLockAttempt | null;
  settings: ExtensionSettings;
  keywords: KeywordEntry[];
  pendingActions: PendingProtectionAction[];
  completedNotifications?: string[];
}

export interface ForegroundLockStatusResponseData {
  state: ForegroundLockPublicState;
  settings: ExtensionSettings;
  keywords: KeywordEntry[];
  message?: string;
  completedNotifications?: string[];
}

export type ExecuteInterventionResponseData = InterventionExecutionResult;
export type VisualReminderResponseData = VisualReminderPayload;
export type SoundStatusResponseData = AudioPlaybackStatus;
export type WebsiteDnrStatusResponseData = WebsiteDnrSyncStatus;
export type ContentDiagnosticsResponseData = DiagnosticSnapshot;
export type LockDiagnosticsResponseData = DiagnosticSnapshot;
export type BuiltInProtectionStatusResponseData = BuiltInProtectionStatus;
export interface WebsiteAccessCheckResponseData {
  blocked: boolean;
  hostname?: string;
  categoryName?: string;
}
