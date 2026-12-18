import { browser } from 'wxt/browser';
import { isExtensionContextValid } from '../browser/browser-adapter';
import { FOREGROUND_LOCK_LIMITS, STORAGE_KEYS } from '../shared/constants';
import {
  DiagnosticRecorder,
  type DiagnosticSnapshot,
} from '../shared/diagnostics';
import type {
  ExtensionSettings,
  ForegroundLockAttempt,
  ForegroundLockInvalidationReason,
  ForegroundLockPublicState,
  KeywordEntry,
  PendingDelayPolicyPatch,
  PendingKeywordPatch,
  PendingProtectionActionType,
  ProtectionLockSettings,
} from '../shared/types';
import { keywordRepository } from '../storage/keyword-repository';
import { settingsRepository } from '../storage/settings-repository';
import { foregroundLockRepository } from './foreground-lock-repository';
import { pendingActionRepository } from './pending-action-repository';
import {
  isProtectionLockAlarm,
  protectionLockScheduler,
  ProtectionLockScheduler,
} from './protection-lock-scheduler';
import type {
  ForegroundLockActionResult,
  ProtectionLockOperationResult,
  SessionStoreAdapter,
  StoredForegroundLockState,
  TabStateInfo,
  TabWindowMonitorAdapter,
  WindowStateInfo,
} from './protection-lock-types';
import {
  classifyKeywordPatch,
  isDelayPolicyWeakening,
  validateProposedDelayPolicy,
} from './protection-lock-validator';

function generateAttemptId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `fg_${crypto.randomUUID()}`;
  }
  return `fg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function generateSessionToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sess_${crypto.randomUUID()}`;
  }
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isLockPageUrlForAttempt(url: string | undefined, attemptId?: string): boolean {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith(FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH)) {
      return false;
    }
    if (!attemptId) {
      return true;
    }
    const paramId = parsed.searchParams.get('attemptId');
    return paramId === attemptId;
  } catch {
    if (!url.includes(FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH)) {
      return false;
    }
    return !attemptId || url.includes(`attemptId=${attemptId}`);
  }
}

const DEFAULT_TAB_WINDOW_ADAPTER: TabWindowMonitorAdapter = {
  isSupported(): boolean {
    return (
      isExtensionContextValid() &&
      typeof browser?.tabs?.create === 'function' &&
      typeof browser?.tabs?.get === 'function'
    );
  },
  getLockPageUrl(attemptId: string): string {
    const base = browser.runtime.getURL(FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH);
    return `${base}?attemptId=${encodeURIComponent(attemptId)}`;
  },
  async createLockTab(url: string): Promise<TabStateInfo | null> {
    if (!browser.tabs?.create) {
      return null;
    }
    try {
      const created = await browser.tabs.create({ url, active: true });
      if (typeof created?.id !== 'number') {
        return null;
      }
      if (
        typeof created.windowId === 'number' &&
        created.windowId !== FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE &&
        typeof browser.windows?.update === 'function'
      ) {
        await browser.windows.update(created.windowId, { focused: true }).catch(() => {});
      }
      return {
        id: created.id,
        windowId: created.windowId ?? FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE,
        active: Boolean(created.active),
        url: created.url ?? url,
      };
    } catch {
      return null;
    }
  },
  async updateLockTab(tabId: number, url: string): Promise<TabStateInfo | null> {
    if (!browser.tabs?.update) {
      return null;
    }
    try {
      const updated = await browser.tabs.update(tabId, { url, active: true });
      if (typeof updated?.id !== 'number') {
        return null;
      }
      if (
        typeof updated.windowId === 'number' &&
        updated.windowId !== FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE &&
        typeof browser.windows?.update === 'function'
      ) {
        await browser.windows.update(updated.windowId, { focused: true }).catch(() => {});
      }
      return {
        id: updated.id,
        windowId: updated.windowId ?? FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE,
        active: Boolean(updated.active),
        url: updated.url ?? url,
      };
    } catch {
      return null;
    }
  },
  async focusTabAndWindow(tabId: number, windowId?: number): Promise<boolean> {
    try {
      if (
        typeof windowId === 'number' &&
        windowId !== FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE &&
        typeof browser.windows?.update === 'function'
      ) {
        await browser.windows.update(windowId, { focused: true });
      }
      if (typeof browser.tabs?.update === 'function') {
        await browser.tabs.update(tabId, { active: true });
      }
      return true;
    } catch {
      return false;
    }
  },
  async closeTab(tabId: number): Promise<void> {
    try {
      if (typeof browser.tabs?.remove === 'function') {
        await browser.tabs.remove(tabId);
      }
    } catch {
      // Tab may already be closed.
    }
  },
  async getTab(tabId: number): Promise<TabStateInfo | null> {
    if (!browser.tabs?.get) {
      return null;
    }
    try {
      const tab = await browser.tabs.get(tabId);
      if (typeof tab?.id !== 'number') {
        return null;
      }
      return {
        id: tab.id,
        windowId: tab.windowId ?? FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE,
        active: Boolean(tab.active),
        url: tab.url,
      };
    } catch {
      return null;
    }
  },
  async getWindow(windowId: number): Promise<WindowStateInfo | null> {
    if (windowId === FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE) {
      return { id: windowId, focused: false };
    }
    const windowsApi = (
      browser as unknown as {
        windows?: {
          get?: (id: number) => Promise<{ id?: number; focused?: boolean; state?: string }>;
        };
      }
    )?.windows;

    if (!windowsApi || typeof windowsApi.get !== 'function') {
      return { id: windowId, focused: true };
    }

    try {
      const win = await windowsApi.get(windowId);
      return {
        id: win.id ?? windowId,
        focused: Boolean(win.focused) && win.state !== 'minimized',
      };
    } catch {
      return null;
    }
  },
};

const DEFAULT_SESSION_ADAPTER: SessionStoreAdapter = {
  isSupported(): boolean {
    const sessionApi = (
      browser?.storage as unknown as {
        session?: {
          get?: (key: string) => Promise<Record<string, unknown>>;
          set?: (items: Record<string, unknown>) => Promise<void>;
        };
      }
    )?.session;
    return Boolean(sessionApi && typeof sessionApi.get === 'function' && typeof sessionApi.set === 'function');
  },
  async getSessionToken(): Promise<string | null> {
    const sessionApi = (
      browser?.storage as unknown as {
        session?: {
          get?: (key: string) => Promise<Record<string, unknown>>;
        };
      }
    )?.session;
    if (!sessionApi?.get) {
      return null;
    }
    try {
      const data = await sessionApi.get(STORAGE_KEYS.SESSION_LOCK_TOKEN_KEY);
      const val = data?.[STORAGE_KEYS.SESSION_LOCK_TOKEN_KEY];
      return typeof val === 'string' && val.trim() ? val : null;
    } catch {
      return null;
    }
  },
  async setSessionToken(token: string): Promise<void> {
    const sessionApi = (
      browser?.storage as unknown as {
        session?: {
          set?: (items: Record<string, unknown>) => Promise<void>;
        };
      }
    )?.session;
    if (!sessionApi?.set) {
      return;
    }
    try {
      await sessionApi.set({ [STORAGE_KEYS.SESSION_LOCK_TOKEN_KEY]: token });
    } catch {
      // Ignore storage session failure.
    }
  },
};

export interface ProtectionLockControllerDependencies {
  scheduler?: ProtectionLockScheduler;
  tabWindowAdapter?: TabWindowMonitorAdapter;
  sessionAdapter?: SessionStoreAdapter;
  nowProvider?: () => number;
  monotonicNowProvider?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
  windowFocusGraceMs?: number;
  diagnostics?: DiagnosticRecorder;
}

export class ProtectionLockController {
  private readonly scheduler: ProtectionLockScheduler;
  private tabWindowAdapter: TabWindowMonitorAdapter;
  private sessionAdapter: SessionStoreAdapter;
  private nowProvider: () => number;
  private monotonicNowProvider: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => number;
  private readonly clearTimeoutFn: (id: number) => void;
  private readonly windowFocusGraceMs: number;
  private readonly diagnostics: DiagnosticRecorder;
  private readonly hasCustomDiagnostics: boolean;
  private readonly runtimeBootId: string;
  private currentSessionToken: string | null = null;
  private executionChain: Promise<void> = Promise.resolve();
  private lastNotifications: string[] = [];
  private windowFocusGraceTimer: number | null = null;
  private windowFocusGraceAttemptId: string | null = null;

  constructor(deps: ProtectionLockControllerDependencies = {}) {
    this.scheduler = deps.scheduler ?? protectionLockScheduler;
    this.tabWindowAdapter = deps.tabWindowAdapter ?? DEFAULT_TAB_WINDOW_ADAPTER;
    this.sessionAdapter = deps.sessionAdapter ?? DEFAULT_SESSION_ADAPTER;
    this.nowProvider = deps.nowProvider ?? (() => Date.now());
    this.monotonicNowProvider =
      deps.monotonicNowProvider ??
      (() =>
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : this.nowProvider());
    this.setTimeoutFn =
      deps.setTimeoutFn ??
      ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
    this.clearTimeoutFn =
      deps.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));
    this.windowFocusGraceMs = Math.max(
      0,
      deps.windowFocusGraceMs ?? FOREGROUND_LOCK_LIMITS.WINDOW_FOCUS_GRACE_MS
    );
    this.hasCustomDiagnostics = Boolean(deps.diagnostics);
    this.diagnostics = deps.diagnostics ?? new DiagnosticRecorder(100);
    this.runtimeBootId = `boot_${Math.random().toString(36).slice(2, 10)}`;
  }

  setNowProvider(provider: () => number): void {
    this.nowProvider = provider;
  }

  setMonotonicNowProvider(provider: () => number): void {
    this.monotonicNowProvider = provider;
  }

  setTabWindowAdapter(adapter: TabWindowMonitorAdapter): void {
    this.tabWindowAdapter = adapter;
  }

  setSessionAdapter(adapter: SessionStoreAdapter): void {
    this.sessionAdapter = adapter;
  }

  setDiagnosticsEnabled(enabled: boolean): void {
    this.diagnostics.setEnabled(enabled);
  }

  getLockDiagnosticsSnapshot(): DiagnosticSnapshot {
    return this.diagnostics.getSnapshot();
  }

  dispose(): void {
    this.clearWindowFocusGrace();
  }

  getScheduler(): ProtectionLockScheduler {
    return this.scheduler;
  }

  consumeNotifications(): string[] {
    const copy = [...this.lastNotifications];
    this.lastNotifications = [];
    return copy;
  }

  private clearWindowFocusGrace(restoredAttemptId?: string): void {
    const wasPendingForAttempt =
      Boolean(restoredAttemptId) &&
      this.windowFocusGraceAttemptId === restoredAttemptId &&
      this.windowFocusGraceTimer !== null;

    if (this.windowFocusGraceTimer !== null) {
      this.clearTimeoutFn(this.windowFocusGraceTimer);
      this.windowFocusGraceTimer = null;
    }
    this.windowFocusGraceAttemptId = null;

    if (wasPendingForAttempt && restoredAttemptId) {
      this.diagnostics.record('lock_focus_restored', {
        traceId: restoredAttemptId,
        reason: 'owning_window_focused',
      });
    }
  }

  private withExecutionLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.executionChain.then(task, task);
    this.executionChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async ensureSessionToken(): Promise<{
    token: string;
    isFreshBrowserSession: boolean;
  }> {
    if (this.sessionAdapter.isSupported()) {
      const existing = await this.sessionAdapter.getSessionToken();
      if (existing) {
        this.currentSessionToken = existing;
        return { token: existing, isFreshBrowserSession: false };
      }
      const next = generateSessionToken();
      await this.sessionAdapter.setSessionToken(next);
      this.currentSessionToken = next;
      return { token: next, isFreshBrowserSession: true };
    }

    // Firefox MV2 (no browser.storage.session): persistent background runs once per browser session.
    if (this.currentSessionToken) {
      return { token: this.currentSessionToken, isFreshBrowserSession: false };
    }
    const next = generateSessionToken();
    this.currentSessionToken = next;
    return { token: next, isFreshBrowserSession: true };
  }

  private toPublicState(
    attempt: ForegroundLockAttempt | null,
    protectionEnabled: boolean
  ): ForegroundLockPublicState {
    if (!attempt) {
      return {
        attempt: null,
        protectionEnabled,
        remainingMs: 0,
        isCountingDown: false,
      };
    }

    const remainingMs =
      attempt.status === 'active'
        ? Math.max(0, attempt.requiredDurationMs - attempt.verifiedElapsedMs)
        : attempt.status === 'completed'
          ? 0
          : attempt.requiredDurationMs;

    return {
      attempt,
      protectionEnabled,
      remainingMs,
      isCountingDown: attempt.status === 'active' && attempt.foregroundStartedAt !== null,
    };
  }

  private async buildOperationResult(
    overrides: Partial<ProtectionLockOperationResult> & {
      ok: boolean;
      appliedImmediately: boolean;
      pendingCreated: boolean;
    }
  ): Promise<ProtectionLockOperationResult> {
    const [settings, keywords, pendingActions, fgState] = await Promise.all([
      settingsRepository.getSettings(),
      keywordRepository.getAll(),
      pendingActionRepository.getAll(),
      foregroundLockRepository.getState(),
    ]);

    return {
      settings,
      keywords,
      pendingActions,
      foregroundAttempt: fgState.activeAttempt,
      completedNotifications: [],
      ...overrides,
    };
  }

  private async buildForegroundActionResult(
    overrides: {
      ok: boolean;
      attempt: ForegroundLockAttempt | null;
      message?: string;
      error?: string;
      completedNotifications?: string[];
    }
  ): Promise<ForegroundLockActionResult> {
    const [settings, keywords] = await Promise.all([
      settingsRepository.getSettings(),
      keywordRepository.getAll(),
    ]);

    return {
      ok: overrides.ok,
      state: this.toPublicState(overrides.attempt, settings.protectionEnabled),
      settings,
      keywords,
      completedNotifications: overrides.completedNotifications ?? [],
      ...(overrides.message ? { message: overrides.message } : {}),
      ...(overrides.error ? { error: overrides.error } : {}),
    };
  }

  /**
   * Transitions an active attempt to invalidated, resetting all partial dwell progress to 0.
   */
  private async invalidateAttemptInternal(
    state: StoredForegroundLockState,
    reason: ForegroundLockInvalidationReason,
    now: number
  ): Promise<{
    state: StoredForegroundLockState;
    invalidated: ForegroundLockAttempt;
  }> {
    const current = state.activeAttempt;
    if (!current || current.status !== 'active') {
      throw new Error('No active foreground lock attempt to invalidate.');
    }

    this.clearWindowFocusGrace();

    const invalidated: ForegroundLockAttempt = {
      ...current,
      status: 'invalidated',
      invalidationReason: reason,
      verifiedElapsedMs: 0,
      foregroundStartedAt: null,
      lastHeartbeatAt: null,
      lastHeartbeatPerfMs: null,
      invalidatedAt: now,
    };

    this.diagnostics.record('lock_invalidated', {
      traceId: current.attemptId,
      action: current.actionType,
      reason,
      ok: false,
    });

    const nextState: StoredForegroundLockState = {
      activeAttempt: invalidated,
      history: [invalidated, ...state.history.filter((h) => h.attemptId !== invalidated.attemptId)],
    };
    const saved = await foregroundLockRepository.setState(nextState);
    return { state: saved, invalidated };
  }

  private async checkTabAndWindowStatus(
    tabId: number,
    attemptId: string
  ): Promise<
    | {
        ok: true;
        tab: TabStateInfo;
        win: WindowStateInfo | null;
        windowFocusedVerified: boolean;
      }
    | { ok: false; reason: ForegroundLockInvalidationReason }
  > {
    const tab = await this.tabWindowAdapter.getTab(tabId);
    if (!tab) {
      return { ok: false, reason: 'tab_closed' };
    }
    if (tab.url && !isLockPageUrlForAttempt(tab.url, attemptId)) {
      return { ok: false, reason: 'tab_navigated' };
    }
    if (!tab.active) {
      return { ok: false, reason: 'tab_switched' };
    }
    const win = await this.tabWindowAdapter.getWindow(tab.windowId);
    if (!win || win.id === FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE || !win.focused) {
      return { ok: false, reason: 'window_unfocused' };
    }
    return {
      ok: true,
      tab,
      win,
      windowFocusedVerified: true,
    };
  }

  private async invalidateIfStaleOnCheck(
    state: StoredForegroundLockState,
    now: number
  ): Promise<StoredForegroundLockState> {
    const active = state.activeAttempt;
    if (!active || active.status !== 'active') {
      return state;
    }

    if (
      active.foregroundStartedAt !== null &&
      active.lastHeartbeatAt !== null &&
      now - active.lastHeartbeatAt > FOREGROUND_LOCK_LIMITS.MAX_HEARTBEAT_GAP_MS
    ) {
      const res = await this.invalidateAttemptInternal(state, 'heartbeat_stale', now);
      return res.state;
    }

    if (typeof active.tabId === 'number' && this.tabWindowAdapter.isSupported()) {
      const check = await this.checkTabAndWindowStatus(active.tabId, active.attemptId);
      if (!check.ok) {
        const res = await this.invalidateAttemptInternal(state, check.reason, now);
        return res.state;
      }
    }

    return state;
  }

  /**
   * Startup reconciliation:
   * - Never completes any protection-weakening action on wall-clock expiration.
   * - Invalidates prior unfinished foreground attempts when a new browser session starts
   *   or when heartbeats became stale across worker sleep.
   * - Keeps unrelated alarms untouched while syncing Kafaah alarm namespace cleanly.
   */
  async initialize(): Promise<ProtectionLockOperationResult> {
    return this.withExecutionLock(async () => {
      const [settings] = await Promise.all([
        settingsRepository.getSettings(),
        pendingActionRepository.ensureInitialized(),
        foregroundLockRepository.ensureInitialized(),
      ]);

      if (!this.hasCustomDiagnostics) {
        this.diagnostics.setEnabled(settings.diagnosticsEnabled);
      }

      const now = this.nowProvider();
      const { token, isFreshBrowserSession } = await this.ensureSessionToken();
      let fgState = await foregroundLockRepository.getState();

      if (fgState.activeAttempt && fgState.activeAttempt.status === 'active') {
        if (
          isFreshBrowserSession ||
          fgState.activeAttempt.browserSessionToken !== token
        ) {
          const reason: ForegroundLockInvalidationReason = isFreshBrowserSession
            ? 'browser_startup'
            : 'session_invalidated';
          const invalidated = await this.invalidateAttemptInternal(fgState, reason, now);
          fgState = invalidated.state;
        } else {
          fgState = await this.invalidateIfStaleOnCheck(fgState, now);
        }
      }

      // Sync only Kafaah alarms cleanly (never execute foreground locks from alarms).
      const pendingActions = await pendingActionRepository.getAll();
      await this.scheduler.syncAlarms(pendingActions, now);

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: false,
      });
    });
  }

  async handleBrowserStartup(): Promise<ProtectionLockOperationResult> {
    return this.withExecutionLock(async () => {
      await foregroundLockRepository.ensureInitialized();
      const now = this.nowProvider();
      const nextToken = generateSessionToken();
      this.currentSessionToken = nextToken;
      if (this.sessionAdapter.isSupported()) {
        await this.sessionAdapter.setSessionToken(nextToken);
      }

      const fgState = await foregroundLockRepository.getState();
      if (fgState.activeAttempt && fgState.activeAttempt.status === 'active') {
        await this.invalidateAttemptInternal(fgState, 'browser_startup', now);
      }

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: false,
      });
    });
  }

  async getSnapshot(): Promise<ProtectionLockOperationResult> {
    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const fgState = await foregroundLockRepository.getState();
      await this.invalidateIfStaleOnCheck(fgState, now);
      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: false,
      });
    });
  }

  /**
   * Alarms are strictly forbidden from completing foreground-verified actions.
   * Keep alarm isolation intact and only verify/clean up stale state.
   */
  async handleAlarmFired(
    alarmName: string
  ): Promise<ProtectionLockOperationResult | null> {
    if (!isProtectionLockAlarm(alarmName)) {
      return null;
    }

    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const fgState = await foregroundLockRepository.getState();
      await this.invalidateIfStaleOnCheck(fgState, now);
      await this.scheduler.syncAlarms([], now);

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: false,
        message:
          'Foreground dwell verification requires staying continuously active on the lock tab.',
      });
    });
  }

  async reconcileDueActions(): Promise<ProtectionLockOperationResult> {
    return this.getSnapshot();
  }

  private async startOrFocusForegroundAttempt(params: {
    actionType: PendingProtectionActionType;
    targetId?: string;
    targetLabel?: string;
    keywordPatch?: PendingKeywordPatch;
    delayPolicyPatch?: PendingDelayPolicyPatch;
    requiredDurationMinutes: number;
    reuseTabId?: number;
  }): Promise<{
    duplicate: boolean;
    attempt: ForegroundLockAttempt;
  }> {
    const now = this.nowProvider();
    const { token } = await this.ensureSessionToken();
    const currentState = await foregroundLockRepository.getState();
    let existingActive = currentState.activeAttempt;

    if (existingActive && existingActive.status === 'active') {
      const checked = await this.invalidateIfStaleOnCheck(currentState, now);
      existingActive = checked.activeAttempt;
    }

    // If an active attempt for the exact same action & target is already running cleanly, focus it.
    if (
      existingActive &&
      existingActive.status === 'active' &&
      existingActive.actionType === params.actionType &&
      (existingActive.targetId ?? '') === (params.targetId ?? '') &&
      typeof existingActive.tabId === 'number'
    ) {
      await this.tabWindowAdapter.focusTabAndWindow(
        existingActive.tabId,
        existingActive.windowId
      );
      return { duplicate: true, attempt: existingActive };
    }

    let tabIdToReuse = params.reuseTabId;
    const nextHistory = [...currentState.history];

    if (existingActive) {
      if (existingActive.status === 'active') {
        const superseded: ForegroundLockAttempt = {
          ...existingActive,
          status: 'superseded',
          verifiedElapsedMs: 0,
          foregroundStartedAt: null,
          lastHeartbeatAt: null,
          lastHeartbeatPerfMs: null,
          invalidatedAt: now,
        };
        nextHistory.unshift(superseded);
        if (tabIdToReuse === undefined && typeof existingActive.tabId === 'number') {
          tabIdToReuse = existingActive.tabId;
        }
      }
    }

    const attemptId = generateAttemptId();
    const lockUrl = this.tabWindowAdapter.getLockPageUrl(attemptId);
    const requiredDurationMs = Math.max(1, params.requiredDurationMinutes) * 60_000;

    let openedTab: TabStateInfo | null = null;
    if (this.tabWindowAdapter.isSupported()) {
      if (typeof tabIdToReuse === 'number') {
        openedTab = await this.tabWindowAdapter.updateLockTab(tabIdToReuse, lockUrl);
      }
      if (!openedTab) {
        openedTab = await this.tabWindowAdapter.createLockTab(lockUrl);
      }
    }

    const attempt: ForegroundLockAttempt = {
      attemptId,
      actionType: params.actionType,
      ...(params.targetId ? { targetId: params.targetId } : {}),
      ...(params.targetLabel ? { targetLabel: params.targetLabel } : {}),
      ...(params.keywordPatch ? { keywordPatch: params.keywordPatch } : {}),
      ...(params.delayPolicyPatch ? { delayPolicyPatch: params.delayPolicyPatch } : {}),
      requiredDurationMs,
      verifiedElapsedMs: 0,
      status: 'active',
      ...(openedTab ? { tabId: openedTab.id, windowId: openedTab.windowId } : {}),
      lockUrl,
      browserSessionToken: token,
      runtimeBootId: this.runtimeBootId,
      createdAt: now,
      foregroundStartedAt: null,
      lastHeartbeatAt: null,
      lastHeartbeatPerfMs: null,
    };

    this.clearWindowFocusGrace();
    await foregroundLockRepository.setState({
      activeAttempt: attempt,
      history: nextHistory.filter((h) => h.attemptId !== attempt.attemptId),
    });

    this.diagnostics.record('lock_attempt_started', {
      traceId: attempt.attemptId,
      action: attempt.actionType,
      count: Math.round(attempt.requiredDurationMs / 1000),
      ok: true,
    });

    return { duplicate: false, attempt };
  }

  async focusForegroundLockTab(
    attemptId?: string
  ): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const state = await foregroundLockRepository.getState();
      const target =
        attemptId && state.activeAttempt?.attemptId !== attemptId
          ? state.history.find((h) => h.attemptId === attemptId) ?? state.activeAttempt
          : state.activeAttempt;

      if (!target) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: null,
          error: 'No protection lock attempt found.',
        });
      }

      if (typeof target.tabId === 'number' && this.tabWindowAdapter.isSupported()) {
        const existingTab = await this.tabWindowAdapter.getTab(target.tabId);
        if (existingTab) {
          await this.tabWindowAdapter.focusTabAndWindow(
            existingTab.id,
            existingTab.windowId
          );
          return this.buildForegroundActionResult({
            ok: true,
            attempt: target,
            message: 'Focused protection lock tab.',
          });
        }
      }

      if (target.status === 'active') {
        const now = this.nowProvider();
        const invalidated = await this.invalidateAttemptInternal(
          state,
          'tab_closed',
          now
        );
        return this.buildForegroundActionResult({
          ok: true,
          attempt: invalidated.invalidated,
          message:
            'Previous protection lock tab was closed and reset. Start a fresh uninterrupted attempt.',
        });
      }

      if (this.tabWindowAdapter.isSupported()) {
        const url = this.tabWindowAdapter.getLockPageUrl(target.attemptId);
        const created = await this.tabWindowAdapter.createLockTab(url);
        if (created) {
          const updatedTarget: ForegroundLockAttempt = {
            ...target,
            tabId: created.id,
            windowId: created.windowId,
          };
          await foregroundLockRepository.setState({
            activeAttempt:
              state.activeAttempt?.attemptId === target.attemptId
                ? updatedTarget
                : state.activeAttempt,
            history: state.history.map((h) =>
              h.attemptId === target.attemptId ? updatedTarget : h
            ),
          });
          return this.buildForegroundActionResult({
            ok: true,
            attempt: updatedTarget,
          });
        }
      }

      return this.buildForegroundActionResult({
        ok: true,
        attempt: target,
      });
    });
  }

  async getForegroundLockState(
    attemptId?: string
  ): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      let state = await foregroundLockRepository.getState();
      state = await this.invalidateIfStaleOnCheck(state, now);

      const attempt = attemptId
        ? state.activeAttempt?.attemptId === attemptId
          ? state.activeAttempt
          : state.history.find((item) => item.attemptId === attemptId) ??
            state.activeAttempt
        : state.activeAttempt;

      return this.buildForegroundActionResult({
        ok: true,
        attempt: attempt ?? null,
      });
    });
  }

  async registerLockView(params: {
    attemptId: string;
    senderTabId?: number;
    senderWindowId?: number;
    pageVisible: boolean;
    windowHasFocus: boolean;
  }): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const monoNow = this.monotonicNowProvider();
      let state = await foregroundLockRepository.getState();
      const target =
        state.activeAttempt?.attemptId === params.attemptId
          ? state.activeAttempt
          : state.history.find((item) => item.attemptId === params.attemptId) ?? null;

      if (!target) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: null,
          error: 'Protection lock attempt not found.',
        });
      }

      if (target.status !== 'active' || state.activeAttempt?.attemptId !== target.attemptId) {
        return this.buildForegroundActionResult({
          ok: true,
          attempt: target,
        });
      }

      const { token } = await this.ensureSessionToken();
      if (target.browserSessionToken !== token) {
        const res = await this.invalidateAttemptInternal(
          state,
          'session_invalidated',
          now
        );
        return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
      }

      if (
        typeof target.tabId === 'number' &&
        typeof params.senderTabId === 'number' &&
        target.tabId !== params.senderTabId
      ) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: target,
          error: 'Lock page tab does not match the active protection lock tab.',
        });
      }

      const boundTabId = target.tabId ?? params.senderTabId;
      const boundWindowId = target.windowId ?? params.senderWindowId;
      let authoritativeWindowFocused = false;

      if (typeof boundTabId === 'number' && this.tabWindowAdapter.isSupported()) {
        const check = await this.checkTabAndWindowStatus(boundTabId, target.attemptId);
        if (!check.ok) {
          const res = await this.invalidateAttemptInternal(state, check.reason, now);
          return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
        }
        authoritativeWindowFocused = check.windowFocusedVerified && check.tab.active;
      }

      if (!params.pageVisible) {
        if (target.foregroundStartedAt !== null) {
          const res = await this.invalidateAttemptInternal(state, 'page_hidden', now);
          return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
        }
        return this.buildForegroundActionResult({ ok: true, attempt: target });
      }

      if (!params.windowHasFocus) {
        if (authoritativeWindowFocused) {
          this.diagnostics.record('lock_blur_ignored_same_window', {
            traceId: target.attemptId,
            action: target.actionType,
            reason: 'register_same_window_focused',
            ok: true,
          });
        } else {
          if (target.foregroundStartedAt !== null) {
            const res = await this.invalidateAttemptInternal(state, 'window_blurred', now);
            return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
          }
          return this.buildForegroundActionResult({ ok: true, attempt: target });
        }
      }

      this.clearWindowFocusGrace(target.attemptId);

      const updated: ForegroundLockAttempt = {
        ...target,
        ...(typeof boundTabId === 'number' ? { tabId: boundTabId } : {}),
        ...(typeof boundWindowId === 'number' ? { windowId: boundWindowId } : {}),
        foregroundStartedAt: target.foregroundStartedAt ?? now,
        lastHeartbeatAt: target.lastHeartbeatAt ?? now,
        lastHeartbeatPerfMs: target.lastHeartbeatPerfMs ?? monoNow,
        runtimeBootId: this.runtimeBootId,
      };

      state = await foregroundLockRepository.setState({
        activeAttempt: updated,
        history: state.history,
      });

      this.diagnostics.record('lock_view_registered', {
        traceId: updated.attemptId,
        action: updated.actionType,
        ok: true,
      });

      return this.buildForegroundActionResult({
        ok: true,
        attempt: state.activeAttempt,
      });
    });
  }

  async processHeartbeat(params: {
    attemptId: string;
    senderTabId?: number;
    senderWindowId?: number;
    pageVisible: boolean;
    windowHasFocus: boolean;
  }): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const monoNow = this.monotonicNowProvider();
      const state = await foregroundLockRepository.getState();

      const target =
        state.activeAttempt?.attemptId === params.attemptId
          ? state.activeAttempt
          : state.history.find((item) => item.attemptId === params.attemptId) ?? null;

      if (!target) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: null,
          error: 'Protection lock attempt not found.',
        });
      }

      if (target.status !== 'active' || state.activeAttempt?.attemptId !== target.attemptId) {
        return this.buildForegroundActionResult({
          ok: true,
          attempt: target,
        });
      }

      const { token } = await this.ensureSessionToken();
      if (target.browserSessionToken !== token) {
        const res = await this.invalidateAttemptInternal(
          state,
          'session_invalidated',
          now
        );
        return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
      }

      if (
        typeof target.tabId === 'number' &&
        typeof params.senderTabId === 'number' &&
        target.tabId !== params.senderTabId
      ) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: target,
          error: 'Unauthorized lock tab heartbeat ignored.',
        });
      }

      const boundTabId = target.tabId ?? params.senderTabId;
      const boundWindowId = target.windowId ?? params.senderWindowId;
      let authoritativeWindowFocused = false;

      if (typeof boundTabId === 'number' && this.tabWindowAdapter.isSupported()) {
        const check = await this.checkTabAndWindowStatus(boundTabId, target.attemptId);
        if (!check.ok) {
          const res = await this.invalidateAttemptInternal(state, check.reason, now);
          return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
        }
        authoritativeWindowFocused = check.windowFocusedVerified && check.tab.active;
      }

      if (!params.pageVisible) {
        const res = await this.invalidateAttemptInternal(state, 'page_hidden', now);
        return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
      }

      if (!params.windowHasFocus) {
        if (authoritativeWindowFocused) {
          this.diagnostics.record('lock_blur_ignored_same_window', {
            traceId: target.attemptId,
            action: target.actionType,
            reason: 'same_window_focused',
            ok: true,
          });
        } else {
          const res = await this.invalidateAttemptInternal(state, 'window_blurred', now);
          return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
        }
      }

      this.clearWindowFocusGrace(target.attemptId);

      // First verified foreground heartbeat initializes timestamps without crediting prior idle time.
      if (target.foregroundStartedAt === null || target.lastHeartbeatAt === null) {
        const started: ForegroundLockAttempt = {
          ...target,
          ...(typeof boundTabId === 'number' ? { tabId: boundTabId } : {}),
          ...(typeof boundWindowId === 'number' ? { windowId: boundWindowId } : {}),
          foregroundStartedAt: now,
          lastHeartbeatAt: now,
          lastHeartbeatPerfMs: monoNow,
          runtimeBootId: this.runtimeBootId,
          verifiedElapsedMs: 0,
        };
        await foregroundLockRepository.setState({
          activeAttempt: started,
          history: state.history,
        });
        this.diagnostics.record('lock_heartbeat_received', {
          traceId: started.attemptId,
          action: started.actionType,
          durationMs: 0,
          count: 0,
          ok: true,
        });
        return this.buildForegroundActionResult({
          ok: true,
          attempt: started,
        });
      }

      const wallDelta = now - target.lastHeartbeatAt;
      if (wallDelta < FOREGROUND_LOCK_LIMITS.MIN_CLOCK_BACKWARD_TOLERANCE_MS) {
        const res = await this.invalidateAttemptInternal(state, 'clock_anomaly', now);
        return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
      }

      if (wallDelta > FOREGROUND_LOCK_LIMITS.MAX_HEARTBEAT_GAP_MS) {
        const res = await this.invalidateAttemptInternal(state, 'heartbeat_stale', now);
        return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
      }

      let effectiveDelta = Math.max(0, wallDelta);
      if (
        target.runtimeBootId === this.runtimeBootId &&
        target.lastHeartbeatPerfMs !== null
      ) {
        const monoDelta = monoNow - target.lastHeartbeatPerfMs;
        if (monoDelta < FOREGROUND_LOCK_LIMITS.MIN_CLOCK_BACKWARD_TOLERANCE_MS) {
          const res = await this.invalidateAttemptInternal(state, 'clock_anomaly', now);
          return this.buildForegroundActionResult({
            ok: true,
            attempt: res.invalidated,
          });
        }
        if (monoDelta > FOREGROUND_LOCK_LIMITS.MAX_HEARTBEAT_GAP_MS) {
          const res = await this.invalidateAttemptInternal(
            state,
            'heartbeat_stale',
            now
          );
          return this.buildForegroundActionResult({
            ok: true,
            attempt: res.invalidated,
          });
        }
        if (Math.abs(wallDelta - monoDelta) > FOREGROUND_LOCK_LIMITS.MAX_HEARTBEAT_GAP_MS) {
          const res = await this.invalidateAttemptInternal(state, 'clock_anomaly', now);
          return this.buildForegroundActionResult({
            ok: true,
            attempt: res.invalidated,
          });
        }
        effectiveDelta = Math.max(0, Math.min(wallDelta, monoDelta));
      }

      const nextElapsed = Math.min(
        target.requiredDurationMs,
        target.verifiedElapsedMs + effectiveDelta
      );

      this.diagnostics.record('lock_heartbeat_received', {
        traceId: target.attemptId,
        action: target.actionType,
        durationMs: effectiveDelta,
        count: Math.round(nextElapsed / 1000),
        ok: true,
      });

      if (nextElapsed >= target.requiredDurationMs) {
        this.clearWindowFocusGrace();
        const completed: ForegroundLockAttempt = {
          ...target,
          ...(typeof boundTabId === 'number' ? { tabId: boundTabId } : {}),
          ...(typeof boundWindowId === 'number' ? { windowId: boundWindowId } : {}),
          verifiedElapsedMs: target.requiredDurationMs,
          status: 'completed',
          lastHeartbeatAt: now,
          lastHeartbeatPerfMs: monoNow,
          runtimeBootId: this.runtimeBootId,
          completedAt: now,
        };

        await foregroundLockRepository.setState({
          activeAttempt: completed,
          history: [
            completed,
            ...state.history.filter((h) => h.attemptId !== completed.attemptId),
          ],
        });

        this.diagnostics.record('lock_completed', {
          traceId: completed.attemptId,
          action: completed.actionType,
          count: Math.round(completed.requiredDurationMs / 1000),
          ok: true,
        });

        const note = await this.applyCompletedAttemptAction(completed);
        const notifications: string[] = [];
        if (note) {
          notifications.push(note);
          this.lastNotifications.push(note);
        }

        return this.buildForegroundActionResult({
          ok: true,
          attempt: completed,
          completedNotifications: notifications,
          ...(note ? { message: note } : {}),
        });
      }

      const progressed: ForegroundLockAttempt = {
        ...target,
        ...(typeof boundTabId === 'number' ? { tabId: boundTabId } : {}),
        ...(typeof boundWindowId === 'number' ? { windowId: boundWindowId } : {}),
        verifiedElapsedMs: nextElapsed,
        lastHeartbeatAt: now,
        lastHeartbeatPerfMs: monoNow,
        runtimeBootId: this.runtimeBootId,
      };

      await foregroundLockRepository.setState({
        activeAttempt: progressed,
        history: state.history,
      });

      return this.buildForegroundActionResult({
        ok: true,
        attempt: progressed,
      });
    });
  }

  async handlePageInterrupted(
    attemptId: string,
    reason: ForegroundLockInvalidationReason
  ): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const state = await foregroundLockRepository.getState();
      if (
        !state.activeAttempt ||
        state.activeAttempt.attemptId !== attemptId ||
        state.activeAttempt.status !== 'active'
      ) {
        const existing =
          state.activeAttempt?.attemptId === attemptId
            ? state.activeAttempt
            : state.history.find((h) => h.attemptId === attemptId) ?? state.activeAttempt;
        return this.buildForegroundActionResult({ ok: true, attempt: existing ?? null });
      }

      const res = await this.invalidateAttemptInternal(state, reason, now);
      return this.buildForegroundActionResult({ ok: true, attempt: res.invalidated });
    });
  }

  async handleTabActivated(activeInfo: {
    tabId: number;
    windowId: number;
  }): Promise<void> {
    await this.withExecutionLock(async () => {
      const state = await foregroundLockRepository.getState();
      const active = state.activeAttempt;
      if (!active || active.status !== 'active' || typeof active.tabId !== 'number') {
        return;
      }

      if (active.tabId !== activeInfo.tabId) {
        const now = this.nowProvider();
        await this.invalidateAttemptInternal(state, 'tab_switched', now);
      }
    });
  }

  async handleTabRemoved(tabId: number): Promise<void> {
    await this.withExecutionLock(async () => {
      const state = await foregroundLockRepository.getState();
      const active = state.activeAttempt;
      if (!active || active.status !== 'active' || active.tabId !== tabId) {
        return;
      }
      const now = this.nowProvider();
      await this.invalidateAttemptInternal(state, 'tab_closed', now);
    });
  }

  async handleTabUpdated(
    tabId: number,
    changeInfo: { url?: string }
  ): Promise<void> {
    if (typeof changeInfo.url !== 'string') {
      return;
    }
    const nextUrl = changeInfo.url;
    await this.withExecutionLock(async () => {
      const state = await foregroundLockRepository.getState();
      const active = state.activeAttempt;
      if (!active || active.status !== 'active' || active.tabId !== tabId) {
        return;
      }
      if (!isLockPageUrlForAttempt(nextUrl, active.attemptId)) {
        const now = this.nowProvider();
        await this.invalidateAttemptInternal(state, 'tab_navigated', now);
      }
    });
  }

  private async verifyWindowFocusAfterGrace(attemptId: string): Promise<void> {
    await this.withExecutionLock(async () => {
      this.windowFocusGraceTimer = null;
      if (this.windowFocusGraceAttemptId !== attemptId) {
        return;
      }
      this.windowFocusGraceAttemptId = null;

      const now = this.nowProvider();
      const state = await foregroundLockRepository.getState();
      const active = state.activeAttempt;
      if (!active || active.status !== 'active' || active.attemptId !== attemptId) {
        return;
      }

      if (typeof active.tabId === 'number' && this.tabWindowAdapter.isSupported()) {
        const check = await this.checkTabAndWindowStatus(active.tabId, active.attemptId);
        if (check.ok) {
          this.diagnostics.record('lock_focus_restored', {
            traceId: active.attemptId,
            action: active.actionType,
            reason: 'grace_verified_focused',
            ok: true,
          });
          return;
        }
        await this.invalidateAttemptInternal(state, check.reason, now);
        return;
      }

      await this.invalidateAttemptInternal(state, 'window_unfocused', now);
    });
  }

  async handleWindowFocusChanged(windowId: number): Promise<void> {
    await this.withExecutionLock(async () => {
      const state = await foregroundLockRepository.getState();
      const active = state.activeAttempt;
      if (!active || active.status !== 'active') {
        this.clearWindowFocusGrace();
        return;
      }

      if (typeof active.windowId === 'number' && windowId === active.windowId) {
        this.clearWindowFocusGrace(active.attemptId);
        return;
      }

      if (windowId === FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE) {
        this.clearWindowFocusGrace();
        const attemptId = active.attemptId;
        this.windowFocusGraceAttemptId = attemptId;
        this.diagnostics.record('lock_focus_verification_started', {
          traceId: attemptId,
          action: active.actionType,
          reason: 'window_id_none',
        });
        this.windowFocusGraceTimer = this.setTimeoutFn(() => {
          void this.verifyWindowFocusAfterGrace(attemptId);
        }, this.windowFocusGraceMs);
        return;
      }

      if (typeof active.windowId === 'number' && windowId !== active.windowId) {
        const now = this.nowProvider();
        await this.invalidateAttemptInternal(state, 'window_unfocused', now);
      }
    });
  }

  async retryForegroundAttempt(params: {
    attemptId: string;
    senderTabId?: number;
    senderWindowId?: number;
    pageVisible?: boolean;
    windowHasFocus?: boolean;
  }): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const state = await foregroundLockRepository.getState();
      const source =
        state.activeAttempt?.attemptId === params.attemptId
          ? state.activeAttempt
          : state.history.find((h) => h.attemptId === params.attemptId) ?? state.activeAttempt;

      if (!source) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: null,
          error: 'No previous protection lock request found to restart.',
        });
      }

      if (source.status === 'completed') {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: source,
          error: 'This protection lock request already completed.',
        });
      }

      const settings = await settingsRepository.getSettings();
      const requiredDurationMinutes =
        source.actionType === 'disable_protection' ||
        source.actionType === 'change_delay_policy'
          ? settings.protectionLock.deactivationDelayMinutes
          : settings.protectionLock.keywordRemovalDelayMinutes;

      const created = await this.startOrFocusForegroundAttempt({
        actionType: source.actionType,
        targetId: source.targetId,
        targetLabel: source.targetLabel,
        keywordPatch: source.keywordPatch,
        delayPolicyPatch: source.delayPolicyPatch,
        requiredDurationMinutes,
        reuseTabId: params.senderTabId ?? source.tabId,
      });

      const now = this.nowProvider();
      const monoNow = this.monotonicNowProvider();
      if (params.pageVisible && params.windowHasFocus) {
        const started: ForegroundLockAttempt = {
          ...created.attempt,
          ...(typeof params.senderTabId === 'number'
            ? { tabId: params.senderTabId }
            : {}),
          ...(typeof params.senderWindowId === 'number'
            ? { windowId: params.senderWindowId }
            : {}),
          foregroundStartedAt: now,
          lastHeartbeatAt: now,
          lastHeartbeatPerfMs: monoNow,
          runtimeBootId: this.runtimeBootId,
          verifiedElapsedMs: 0,
        };
        const latestState = await foregroundLockRepository.getState();
        await foregroundLockRepository.setState({
          activeAttempt: started,
          history: latestState.history,
        });
        return this.buildForegroundActionResult({
          ok: true,
          attempt: started,
          message: 'Started a fresh uninterrupted foreground countdown.',
        });
      }

      return this.buildForegroundActionResult({
        ok: true,
        attempt: created.attempt,
        message: 'Started a fresh uninterrupted foreground countdown.',
      });
    });
  }

  async cancelForegroundAttempt(
    attemptId: string
  ): Promise<ForegroundLockActionResult> {
    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const state = await foregroundLockRepository.getState();
      const target =
        state.activeAttempt?.attemptId === attemptId
          ? state.activeAttempt
          : state.history.find((h) => h.attemptId === attemptId) ?? null;

      if (!target) {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: state.activeAttempt,
          error: 'Protection lock request was not found.',
        });
      }

      if (target.status === 'completed') {
        return this.buildForegroundActionResult({
          ok: false,
          attempt: target,
          error: 'This request has already completed.',
        });
      }

      this.clearWindowFocusGrace();
      const cancelled: ForegroundLockAttempt = {
        ...target,
        status: 'cancelled',
        verifiedElapsedMs: 0,
        foregroundStartedAt: null,
        lastHeartbeatAt: null,
        lastHeartbeatPerfMs: null,
        cancelledAt: now,
      };

      const nextState = await foregroundLockRepository.setState({
        activeAttempt:
          state.activeAttempt?.attemptId === target.attemptId
            ? cancelled
            : state.activeAttempt,
        history: [
          cancelled,
          ...state.history.filter((h) => h.attemptId !== cancelled.attemptId),
        ],
      });

      return this.buildForegroundActionResult({
        ok: true,
        attempt:
          nextState.activeAttempt?.attemptId === cancelled.attemptId
            ? nextState.activeAttempt
            : cancelled,
        message: 'Protection lock request cancelled. Existing protection remains active.',
      });
    });
  }

  private async applyCompletedAttemptAction(
    attempt: ForegroundLockAttempt
  ): Promise<string | null> {
    switch (attempt.actionType) {
      case 'disable_protection': {
        await settingsRepository.updateSettings({ protectionEnabled: false });
        return 'Foreground verification completed: master protection has been paused.';
      }

      case 'remove_custom_keyword': {
        if (!attempt.targetId || attempt.targetId.startsWith('builtin:')) {
          return null;
        }
        const res = await keywordRepository.remove(attempt.targetId);
        if (res.ok) {
          return `Foreground verification completed: custom keyword "${attempt.targetLabel ?? 'entry'}" was removed.`;
        }
        return `Custom keyword removal finished (entry "${attempt.targetLabel ?? 'entry'}" was no longer present).`;
      }

      case 'disable_custom_keyword': {
        if (!attempt.targetId || attempt.targetId.startsWith('builtin:')) {
          return null;
        }
        const patch: Partial<Pick<KeywordEntry, 'phrase' | 'category' | 'enabled'>> = {
          enabled: false,
          ...(attempt.keywordPatch?.nextPhrase
            ? { phrase: attempt.keywordPatch.nextPhrase }
            : {}),
          ...(attempt.keywordPatch?.nextCategory
            ? { category: attempt.keywordPatch.nextCategory }
            : {}),
        };
        const res = await keywordRepository.update(attempt.targetId, patch);
        if (res.ok) {
          return `Foreground verification completed: custom keyword "${attempt.targetLabel ?? 'entry'}" is now paused.`;
        }
        return null;
      }

      case 'weaken_custom_keyword': {
        if (
          !attempt.targetId ||
          attempt.targetId.startsWith('builtin:') ||
          !attempt.keywordPatch
        ) {
          return null;
        }
        const res = await keywordRepository.update(attempt.targetId, {
          phrase: attempt.keywordPatch.nextPhrase,
          ...(attempt.keywordPatch.nextCategory
            ? { category: attempt.keywordPatch.nextCategory }
            : {}),
        });
        if (res.ok) {
          return `Foreground verification completed: custom keyword "${attempt.targetLabel ?? 'entry'}" has been updated.`;
        }
        return null;
      }

      case 'change_delay_policy': {
        if (!attempt.delayPolicyPatch) {
          return null;
        }
        await settingsRepository.updateSettings({
          protectionLock: { ...attempt.delayPolicyPatch },
        });
        return 'Foreground verification completed: updated protection lock delay policy is now active.';
      }

      default:
        return null;
    }
  }

  async requestProtectionToggle(
    targetEnabled: boolean
  ): Promise<ProtectionLockOperationResult> {
    return this.withExecutionLock(async () => {
      const settings = await settingsRepository.getSettings();
      if (targetEnabled) {
        await settingsRepository.updateSettings({ protectionEnabled: true });
        return this.buildOperationResult({
          ok: true,
          appliedImmediately: true,
          pendingCreated: false,
          message: 'Master protection enabled.',
        });
      }

      if (!settings.protectionEnabled) {
        return this.buildOperationResult({
          ok: true,
          appliedImmediately: false,
          pendingCreated: false,
          message: 'Master protection is already paused.',
        });
      }

      if (!settings.protectionLock.enabled) {
        await settingsRepository.updateSettings({ protectionEnabled: false });
        return this.buildOperationResult({
          ok: true,
          appliedImmediately: true,
          pendingCreated: false,
          message: 'Master protection disabled.',
        });
      }

      const delayMinutes = Math.max(1, settings.protectionLock.deactivationDelayMinutes);
      const started = await this.startOrFocusForegroundAttempt({
        actionType: 'disable_protection',
        targetId: 'master_protection',
        targetLabel: 'Master Protection',
        requiredDurationMinutes: delayMinutes,
      });

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: !started.duplicate,
        duplicate: started.duplicate,
        foregroundAttempt: started.attempt,
        message: started.duplicate
          ? 'Focused the active protection lock tab. Stay on that page until the countdown finishes.'
          : `Protection remains active. Stay continuously on the protection lock tab for ${delayMinutes} minute${delayMinutes === 1 ? '' : 's'} to pause protection.`,
      });
    });
  }

  async requestRemoveCustomKeyword(
    keywordId: string
  ): Promise<ProtectionLockOperationResult> {
    if (keywordId.startsWith('builtin:')) {
      return this.buildOperationResult({
        ok: false,
        appliedImmediately: false,
        pendingCreated: false,
        error: 'Built-in adult protection rules are read-only and cannot be removed.',
      });
    }

    return this.withExecutionLock(async () => {
      const [settings, keywords] = await Promise.all([
        settingsRepository.getSettings(),
        keywordRepository.getAll(),
      ]);

      const entry = keywords.find((k) => k.id === keywordId);
      if (!entry) {
        return this.buildOperationResult({
          ok: false,
          appliedImmediately: false,
          pendingCreated: false,
          error: 'Custom keyword not found.',
        });
      }

      if (!settings.protectionLock.enabled || !settings.protectionEnabled) {
        const res = await keywordRepository.remove(keywordId);
        return this.buildOperationResult({
          ok: res.ok,
          appliedImmediately: res.ok,
          pendingCreated: false,
          ...(res.error ? { error: res.error } : {}),
        });
      }

      const delayMinutes = Math.max(
        1,
        settings.protectionLock.keywordRemovalDelayMinutes
      );
      const started = await this.startOrFocusForegroundAttempt({
        actionType: 'remove_custom_keyword',
        targetId: entry.id,
        targetLabel: entry.phrase,
        requiredDurationMinutes: delayMinutes,
      });

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: !started.duplicate,
        duplicate: started.duplicate,
        foregroundAttempt: started.attempt,
        message: started.duplicate
          ? `Focused the active protection lock tab for removing "${entry.phrase}".`
          : `"${entry.phrase}" remains active. Stay continuously on the protection lock tab for ${delayMinutes} minute${delayMinutes === 1 ? '' : 's'} to remove it.`,
      });
    });
  }

  async requestUpdateCustomKeyword(
    keywordId: string,
    patch: Partial<Pick<KeywordEntry, 'phrase' | 'category' | 'enabled'>>
  ): Promise<ProtectionLockOperationResult> {
    if (keywordId.startsWith('builtin:')) {
      return this.buildOperationResult({
        ok: false,
        appliedImmediately: false,
        pendingCreated: false,
        error: 'Built-in adult protection rules are read-only and cannot be modified.',
      });
    }

    return this.withExecutionLock(async () => {
      const [settings, keywords, fgState] = await Promise.all([
        settingsRepository.getSettings(),
        keywordRepository.getAll(),
        foregroundLockRepository.getState(),
      ]);

      const existing = keywords.find((k) => k.id === keywordId);
      if (!existing) {
        return this.buildOperationResult({
          ok: false,
          appliedImmediately: false,
          pendingCreated: false,
          error: 'Custom keyword not found.',
        });
      }

      if (
        fgState.activeAttempt &&
        fgState.activeAttempt.status === 'active' &&
        fgState.activeAttempt.targetId === keywordId &&
        fgState.activeAttempt.actionType === 'remove_custom_keyword'
      ) {
        return this.buildOperationResult({
          ok: false,
          appliedImmediately: false,
          pendingCreated: false,
          foregroundAttempt: fgState.activeAttempt,
          error:
            'This keyword has an active removal lock attempt. Cancel the removal request before modifying it.',
        });
      }

      if (!settings.protectionLock.enabled || !settings.protectionEnabled) {
        const res = await keywordRepository.update(keywordId, patch);
        return this.buildOperationResult({
          ok: res.ok,
          appliedImmediately: res.ok,
          pendingCreated: false,
          ...(res.error ? { error: res.error } : {}),
        });
      }

      const classification = classifyKeywordPatch(existing, patch);
      if (classification.kind === 'immediate') {
        const res = await keywordRepository.update(keywordId, patch);
        return this.buildOperationResult({
          ok: res.ok,
          appliedImmediately: res.ok,
          pendingCreated: false,
          ...(res.error ? { error: res.error } : {}),
        });
      }

      const delayMinutes = Math.max(
        1,
        settings.protectionLock.keywordRemovalDelayMinutes
      );

      if (classification.kind === 'disable') {
        const started = await this.startOrFocusForegroundAttempt({
          actionType: 'disable_custom_keyword',
          targetId: existing.id,
          targetLabel: existing.phrase,
          ...(classification.includesPhraseWeaken && patch.phrase
            ? {
                keywordPatch: {
                  nextPhrase: patch.phrase,
                  ...(patch.category ? { nextCategory: patch.category } : {}),
                },
              }
            : {}),
          requiredDurationMinutes: delayMinutes,
        });

        return this.buildOperationResult({
          ok: true,
          appliedImmediately: false,
          pendingCreated: !started.duplicate,
          duplicate: started.duplicate,
          foregroundAttempt: started.attempt,
          message: started.duplicate
            ? `Focused the active protection lock tab for pausing "${existing.phrase}".`
            : `"${existing.phrase}" remains active. Stay continuously on the protection lock tab for ${delayMinutes} minute${delayMinutes === 1 ? '' : 's'} to pause it.`,
        });
      }

      const nextPhrase = (patch.phrase ?? existing.phrase).trim();
      const started = await this.startOrFocusForegroundAttempt({
        actionType: 'weaken_custom_keyword',
        targetId: existing.id,
        targetLabel: existing.phrase,
        keywordPatch: {
          nextPhrase,
          ...(patch.category ? { nextCategory: patch.category } : {}),
        },
        requiredDurationMinutes: delayMinutes,
      });

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: !started.duplicate,
        duplicate: started.duplicate,
        foregroundAttempt: started.attempt,
        message: started.duplicate
          ? `Focused the active protection lock tab for updating "${existing.phrase}".`
          : `Original rule "${existing.phrase}" remains active. Stay continuously on the protection lock tab for ${delayMinutes} minute${delayMinutes === 1 ? '' : 's'} to apply the narrower phrase.`,
      });
    });
  }

  async requestUpdateDelayPolicy(
    proposed: Partial<ProtectionLockSettings>
  ): Promise<ProtectionLockOperationResult> {
    return this.withExecutionLock(async () => {
      const settings = await settingsRepository.getSettings();
      const validation = validateProposedDelayPolicy(
        proposed,
        settings.protectionLock,
        settings.protectionEnabled
      );
      if (!validation.ok || !validation.value) {
        return this.buildOperationResult({
          ok: false,
          appliedImmediately: false,
          pendingCreated: false,
          error: validation.error ?? 'Invalid delay policy values.',
        });
      }

      const nextPolicy = validation.value;
      const currentPolicy = settings.protectionLock;

      const mustDelay =
        settings.protectionEnabled &&
        currentPolicy.enabled &&
        isDelayPolicyWeakening(currentPolicy, nextPolicy);

      if (!mustDelay) {
        await settingsRepository.updateSettings({
          protectionLock: { ...nextPolicy },
        });
        return this.buildOperationResult({
          ok: true,
          appliedImmediately: true,
          pendingCreated: false,
          message: 'Protection lock delay settings updated.',
        });
      }

      const authoritativeDelayMinutes = Math.max(
        1,
        currentPolicy.deactivationDelayMinutes
      );
      const started = await this.startOrFocusForegroundAttempt({
        actionType: 'change_delay_policy',
        targetId: 'delay_policy',
        targetLabel: !nextPolicy.enabled
          ? 'Disable Protection Lock'
          : `Reduce delays (${nextPolicy.deactivationDelayMinutes}m / ${nextPolicy.keywordRemovalDelayMinutes}m)`,
        delayPolicyPatch: nextPolicy,
        requiredDurationMinutes: authoritativeDelayMinutes,
      });

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: false,
        pendingCreated: !started.duplicate,
        duplicate: started.duplicate,
        foregroundAttempt: started.attempt,
        message: started.duplicate
          ? 'Focused the active protection lock tab for your delay-policy reduction.'
          : `Current delay policy remains active. Stay continuously on the protection lock tab for ${authoritativeDelayMinutes} minute${authoritativeDelayMinutes === 1 ? '' : 's'} to apply the reduction.`,
      });
    });
  }

  async cancelPendingAction(
    actionId: string
  ): Promise<ProtectionLockOperationResult> {
    const fgState = await foregroundLockRepository.getState();
    if (
      fgState.activeAttempt?.attemptId === actionId ||
      fgState.history.some((h) => h.attemptId === actionId)
    ) {
      const cancelled = await this.cancelForegroundAttempt(actionId);
      return this.buildOperationResult({
        ok: cancelled.ok,
        appliedImmediately: cancelled.ok,
        pendingCreated: false,
        foregroundAttempt: cancelled.state.attempt,
        ...(cancelled.message ? { message: cancelled.message } : {}),
        ...(cancelled.error ? { error: cancelled.error } : {}),
      });
    }

    return this.withExecutionLock(async () => {
      const now = this.nowProvider();
      const cancelled = await pendingActionRepository.markCancelled(actionId, now);
      if (!cancelled.ok) {
        return this.buildOperationResult({
          ok: false,
          appliedImmediately: false,
          pendingCreated: false,
          error:
            cancelled.reason === 'already_completed'
              ? 'This action has already completed.'
              : 'Protection lock request was not found or already cancelled.',
        });
      }

      await this.scheduler.clearActionAlarm(actionId);

      return this.buildOperationResult({
        ok: true,
        appliedImmediately: true,
        pendingCreated: false,
        action: cancelled.action,
        message: 'Protection lock request cancelled. Existing protection remains active.',
      });
    });
  }

  async getSettingsSnapshot(): Promise<ExtensionSettings> {
    return settingsRepository.getSettings();
  }
}

export const protectionLockController = new ProtectionLockController();
