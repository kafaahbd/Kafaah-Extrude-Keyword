import type {
  ExtensionSettings,
  ForegroundLockAttempt,
  ForegroundLockPublicState,
  KeywordEntry,
  PendingProtectionAction,
} from '../shared/types';

export interface AlarmCreateOptions {
  when?: number;
  delayInMinutes?: number;
}

export interface ScheduledAlarmInfo {
  name: string;
  scheduledTime: number;
}

export interface AlarmSchedulerAdapter {
  isSupported: () => boolean;
  getAll: () => Promise<ScheduledAlarmInfo[]>;
  create: (name: string, options: AlarmCreateOptions) => Promise<void>;
  clear: (name: string) => Promise<boolean>;
}

export interface TabStateInfo {
  id: number;
  windowId: number;
  active: boolean;
  url?: string;
  pendingUrl?: string;
}

export interface WindowStateInfo {
  id: number;
  focused: boolean;
}

export interface TabWindowMonitorAdapter {
  isSupported: () => boolean;
  getLockPageUrl: (attemptId: string) => string;
  createLockTab: (url: string) => Promise<TabStateInfo | null>;
  updateLockTab: (tabId: number, url: string) => Promise<TabStateInfo | null>;
  focusTabAndWindow: (tabId: number, windowId?: number) => Promise<boolean>;
  closeTab: (tabId: number) => Promise<void>;
  getTab: (tabId: number) => Promise<TabStateInfo | null>;
  getWindow: (windowId: number) => Promise<WindowStateInfo | null>;
}

export interface SessionStoreAdapter {
  isSupported: () => boolean;
  getSessionToken: () => Promise<string | null>;
  setSessionToken: (token: string) => Promise<void>;
}

export interface StoredForegroundLockState {
  activeAttempt: ForegroundLockAttempt | null;
  history: ForegroundLockAttempt[];
}

export interface ProtectionLockSnapshot {
  settings: ExtensionSettings;
  keywords: KeywordEntry[];
  pendingActions: PendingProtectionAction[];
  foregroundAttempt: ForegroundLockAttempt | null;
}

export interface ProtectionLockOperationResult extends ProtectionLockSnapshot {
  ok: boolean;
  appliedImmediately: boolean;
  pendingCreated: boolean;
  duplicate?: boolean;
  action?: PendingProtectionAction;
  message?: string;
  error?: string;
  completedNotifications: string[];
}

export interface ForegroundLockActionResult {
  ok: boolean;
  state: ForegroundLockPublicState;
  settings: ExtensionSettings;
  keywords: KeywordEntry[];
  completedNotifications: string[];
  message?: string;
  error?: string;
}
