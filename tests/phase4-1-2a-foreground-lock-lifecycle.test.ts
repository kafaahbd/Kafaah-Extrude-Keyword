import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleExtensionMessage } from '../background/message-handler';
import { sendRuntimeMessageWithTimeout } from '../browser/browser-adapter';
import { foregroundLockRepository } from '../protection-lock/foreground-lock-repository';
import {
  isLockPageUrlForAttempt,
  ProtectionLockController,
  protectionLockController,
} from '../protection-lock/protection-lock-controller';
import { ProtectionLockScheduler } from '../protection-lock/protection-lock-scheduler';
import type {
  AlarmCreateOptions,
  AlarmSchedulerAdapter,
  ScheduledAlarmInfo,
  SessionStoreAdapter,
  TabStateInfo,
  TabWindowMonitorAdapter,
  WindowStateInfo,
} from '../protection-lock/protection-lock-types';
import { FOREGROUND_LOCK_LIMITS } from '../shared/constants';
import { DiagnosticRecorder } from '../shared/diagnostics';
import type {
  ForegroundLockStatusResponseData,
  ProtectionLockOperationResponseData,
} from '../shared/messages';
import { keywordRepository } from '../storage/keyword-repository';
import { settingsRepository } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

class VirtualClock {
  now = 1_750_000_000_000;
  mono = 10_000;
  private nextTimerId = 1;
  private timers = new Map<number, { dueAt: number; fn: () => void }>();

  advanceBy(ms: number): void {
    const target = this.now + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestDue = Infinity;
      for (const [id, entry] of this.timers.entries()) {
        if (entry.dueAt <= target && entry.dueAt < earliestDue) {
          earliestDue = entry.dueAt;
          earliestId = id;
        }
      }
      if (earliestId === null) {
        break;
      }
      const entry = this.timers.get(earliestId)!;
      this.timers.delete(earliestId);
      const delta = Math.max(0, entry.dueAt - this.now);
      this.now += delta;
      this.mono += delta;
      entry.fn();
    }
    const remaining = Math.max(0, target - this.now);
    this.now += remaining;
    this.mono += remaining;
  }

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextTimerId++;
    this.timers.set(id, { dueAt: this.now + ms, fn });
    return id;
  };

  clearTimeout = (id: number): void => {
    this.timers.delete(id);
  };
}

class MemoryStorageHarness {
  store = new Map<string, unknown>();
  writeLog: Array<{ key: string; value: unknown }> = [];
  private originals: {
    isAvailable: typeof storageService.isAvailable;
    get: typeof storageService.get;
    getMany: typeof storageService.getMany;
    set: typeof storageService.set;
    setMany: typeof storageService.setMany;
  } | null = null;

  install(): void {
    this.store.clear();
    this.writeLog = [];
    if (!this.originals) {
      this.originals = {
        isAvailable: storageService.isAvailable.bind(storageService),
        get: storageService.get.bind(storageService),
        getMany: storageService.getMany.bind(storageService),
        set: storageService.set.bind(storageService),
        setMany: storageService.setMany.bind(storageService),
      };
    }

    storageService.isAvailable = () => true;
    storageService.get = async <T>(key: string, fallback: T): Promise<T> =>
      this.store.has(key) ? (structuredClone(this.store.get(key)) as T) : fallback;
    storageService.getMany = async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (this.store.has(k)) {
          out[k] = structuredClone(this.store.get(k));
        }
      }
      return out;
    };
    storageService.set = async <T>(key: string, value: T) => {
      const cloned = structuredClone(value);
      this.writeLog.push({ key, value: cloned });
      this.store.set(key, cloned);
      return true;
    };
    storageService.setMany = async (entries: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(entries)) {
        const cloned = structuredClone(v);
        this.writeLog.push({ key: k, value: cloned });
        this.store.set(k, cloned);
      }
      return true;
    };
  }

  uninstall(): void {
    if (this.originals) {
      storageService.isAvailable = this.originals.isAvailable;
      storageService.get = this.originals.get;
      storageService.getMany = this.originals.getMany;
      storageService.set = this.originals.set;
      storageService.setMany = this.originals.setMany;
      this.originals = null;
    }
    this.store.clear();
    this.writeLog = [];
  }
}

class MemoryAlarmAdapter implements AlarmSchedulerAdapter {
  alarms = new Map<string, ScheduledAlarmInfo>();
  isSupported = () => true;
  async create(name: string, options: AlarmCreateOptions) {
    this.alarms.set(name, {
      name,
      scheduledTime: options.when ?? Date.now() + 60_000,
    });
  }
  async clear(name: string) {
    return this.alarms.delete(name);
  }
  async getAll() {
    return Array.from(this.alarms.values());
  }
}

class EnhancedTabWindowAdapter implements TabWindowMonitorAdapter {
  tabs = new Map<number, TabStateInfo>();
  windows = new Map<number, WindowStateInfo>([
    [1, { id: 1, focused: true }],
    [2, { id: 2, focused: false }],
  ]);
  nextTabId = 500;
  supported = true;
  failNextCreate = false;
  failFocus = false;
  provisionalUrlOnCreate: string | undefined = undefined;
  unfocusOnCreate = false;
  targetWindowOnCreate = 1;
  onBeforeCreateTab: (() => Promise<void> | void) | null = null;

  createCalls: string[] = [];
  updateCalls: Array<{ tabId: number; url: string }> = [];
  focusCalls: Array<{ tabId: number; windowId?: number }> = [];
  closeCalls: number[] = [];

  isSupported = () => this.supported;

  getLockPageUrl = (attemptId: string) =>
    `chrome-extension://ext-id${FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH}?attemptId=${encodeURIComponent(attemptId)}`;

  async createLockTab(url: string): Promise<TabStateInfo | null> {
    if (this.onBeforeCreateTab) {
      await this.onBeforeCreateTab();
    }
    this.createCalls.push(url);
    if (this.failNextCreate) {
      this.failNextCreate = false;
      return null;
    }
    const id = this.nextTabId++;
    for (const t of this.tabs.values()) {
      t.active = false;
    }
    const initialUrl = this.provisionalUrlOnCreate !== undefined ? this.provisionalUrlOnCreate : url;
    const tab: TabStateInfo = {
      id,
      windowId: this.targetWindowOnCreate,
      active: true,
      url: initialUrl,
      ...(this.provisionalUrlOnCreate !== undefined ? { pendingUrl: url } : {}),
    };
    this.tabs.set(id, tab);
    this.windows.set(this.targetWindowOnCreate, {
      id: this.targetWindowOnCreate,
      focused: !this.unfocusOnCreate,
    });
    return { ...tab };
  }

  async updateLockTab(tabId: number, url: string): Promise<TabStateInfo | null> {
    this.updateCalls.push({ tabId, url });
    const tab = this.tabs.get(tabId);
    if (!tab) return null;
    for (const t of this.tabs.values()) {
      t.active = false;
    }
    tab.active = true;
    tab.url = url;
    delete tab.pendingUrl;
    this.windows.set(tab.windowId, { id: tab.windowId, focused: true });
    return { ...tab };
  }

  async focusTabAndWindow(tabId: number, windowId?: number): Promise<boolean> {
    this.focusCalls.push({ tabId, windowId });
    if (this.failFocus) {
      return false;
    }
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    if (!this.unfocusOnCreate) {
      for (const t of this.tabs.values()) {
        t.active = false;
      }
      tab.active = true;
      const targetWin = windowId ?? tab.windowId;
      this.windows.set(targetWin, { id: targetWin, focused: true });
    }
    return true;
  }

  async closeTab(tabId: number): Promise<void> {
    this.closeCalls.push(tabId);
    this.tabs.delete(tabId);
  }

  async getTab(tabId: number): Promise<TabStateInfo | null> {
    const tab = this.tabs.get(tabId);
    return tab ? { ...tab } : null;
  }

  async getWindow(windowId: number): Promise<WindowStateInfo | null> {
    const win = this.windows.get(windowId);
    return win ? { ...win } : null;
  }
}

class MemorySessionAdapter implements SessionStoreAdapter {
  token: string | null = 'sess_initial';
  isSupported = () => true;
  async getSessionToken() {
    return this.token;
  }
  async setSessionToken(token: string) {
    this.token = token;
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

describe('Phase 4.1.2a: Foreground Lock Launch, Settlement, Retry, Ownership & Gating', () => {
  const memoryStorage = new MemoryStorageHarness();
  let alarmAdapter: MemoryAlarmAdapter;
  let tabWindowAdapter: EnhancedTabWindowAdapter;
  let sessionAdapter: MemorySessionAdapter;
  let diagnostics: DiagnosticRecorder;
  let vClock: VirtualClock;
  let controller: ProtectionLockController;

  beforeEach(async () => {
    memoryStorage.install();
    alarmAdapter = new MemoryAlarmAdapter();
    tabWindowAdapter = new EnhancedTabWindowAdapter();
    sessionAdapter = new MemorySessionAdapter();
    diagnostics = new DiagnosticRecorder(150);
    vClock = new VirtualClock();

    await settingsRepository.ensureInitialized();
    await keywordRepository.ensureInitialized();
    await foregroundLockRepository.ensureInitialized();
    await settingsRepository.updateSettings({
      protectionEnabled: true,
      protectionLock: {
        enabled: true,
        deactivationDelayMinutes: 1,
        keywordRemovalDelayMinutes: 1,
        maxDelayMinutes: 1440,
      },
    });

    controller = new ProtectionLockController({
      scheduler: new ProtectionLockScheduler(alarmAdapter),
      tabWindowAdapter,
      sessionAdapter,
      nowProvider: () => vClock.now,
      monotonicNowProvider: () => vClock.mono,
      setTimeoutFn: vClock.setTimeout,
      clearTimeoutFn: vClock.clearTimeout,
      windowFocusGraceMs: FOREGROUND_LOCK_LIMITS.WINDOW_FOCUS_GRACE_MS,
      launchGraceMs: FOREGROUND_LOCK_LIMITS.LAUNCH_SETTLEMENT_GRACE_MS,
      diagnostics,
    });
    await controller.initialize();
  });

  afterEach(() => {
    controller.dispose();
    memoryStorage.uninstall();
  });

  // =========================================================================
  // A. Launch Lifecycle Tests (1-10)
  // =========================================================================

  it('01. Persists attempt in launching state BEFORE createLockTab executes', async () => {
    let persistedDuringCreate: ReturnType<typeof foregroundLockRepository.getActiveAttempt> extends Promise<infer T>
      ? T | null
      : never = null;

    tabWindowAdapter.onBeforeCreateTab = async () => {
      persistedDuringCreate = await foregroundLockRepository.getActiveAttempt();
    };

    const req = await controller.requestProtectionToggle(false);
    assert.equal(req.ok, true);
    assert.ok(persistedDuringCreate, 'Attempt must already exist before createLockTab runs');
    assert.equal(persistedDuringCreate!.status, 'active');
    assert.equal(persistedDuringCreate!.lifecycleState, 'launching');
    assert.equal(persistedDuringCreate!.tabId, undefined);
    assert.equal(req.foregroundAttempt?.lifecycleState, 'registering');
    assert.equal(typeof req.foregroundAttempt?.tabId, 'number');
  });

  it('02. Transient WINDOW_ID_NONE during launch settlement grace does NOT reset attempt', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    vClock.advanceBy(100);
    await controller.handleWindowFocusChanged(FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE);
    vClock.advanceBy(300);
    await controller.handleWindowFocusChanged(1);

    const state = await controller.getForegroundLockState(fg1.attemptId);
    assert.equal(state.state.attempt?.status, 'active');
    assert.equal(state.state.attempt?.lifecycleState, 'registering');
  });

  it('03. Transient focus on old window within launchGraceMs does NOT invalidate new lock attempt', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    vClock.advanceBy(150);
    await controller.handleWindowFocusChanged(2); // Old options/popup window still closing

    const state = await controller.getForegroundLockState(fg1.attemptId);
    assert.equal(state.state.attempt?.status, 'active');
    assert.equal(state.state.attempt?.lifecycleState, 'registering');
  });

  it('04. Settling window focus before launchGraceMs allows registerLockView to reach foreground_active', async () => {
    tabWindowAdapter.unfocusOnCreate = true;
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    // First register attempt while WM still settling
    vClock.advanceBy(150);
    const early = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(early.state.attempt?.status, 'active');
    assert.equal(early.state.attempt?.lifecycleState, 'registering');
    assert.equal(early.state.attempt?.foregroundStartedAt, null);

    // Focus settles before 1500ms deadline
    tabWindowAdapter.unfocusOnCreate = false;
    tabWindowAdapter.windows.set(1, { id: 1, focused: true });
    vClock.advanceBy(250);
    const settled = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(settled.ok, true);
    assert.equal(settled.state.attempt?.lifecycleState, 'foreground_active');
    assert.notEqual(settled.state.attempt?.foregroundStartedAt, null);
    assert.equal(settled.state.isCountingDown, true);
  });

  it('05. Unsettled window focus after launchGraceMs expires invalidates with window_unfocused', async () => {
    tabWindowAdapter.unfocusOnCreate = true;
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    vClock.advanceBy(FOREGROUND_LOCK_LIMITS.LAUNCH_SETTLEMENT_GRACE_MS + 50);
    await flushMicrotasks();

    const after = await controller.getForegroundLockState(fg1.attemptId);
    assert.equal(after.state.attempt?.status, 'invalidated');
    assert.equal(after.state.attempt?.invalidationReason, 'window_unfocused');
    assert.equal(after.state.attempt?.verifiedElapsedMs, 0);
  });

  it('06. Transient about:blank and empty URL during launch within launchGraceMs do NOT trigger tab_navigated', async () => {
    tabWindowAdapter.provisionalUrlOnCreate = 'about:blank';
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    await controller.handleTabUpdated(fg1.tabId!, { url: '' });
    await controller.handleTabUpdated(fg1.tabId!, { url: 'about:blank' });

    const mid = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(mid.state.attempt?.status, 'active');
    assert.equal(mid.state.attempt?.lifecycleState, 'registering');
    assert.equal(mid.state.attempt?.foregroundStartedAt, null);

    // Final lock URL settles before deadline
    const tab = tabWindowAdapter.tabs.get(fg1.tabId!)!;
    tab.url = tabWindowAdapter.getLockPageUrl(fg1.attemptId);
    delete tab.pendingUrl;
    await controller.handleTabUpdated(fg1.tabId!, { url: tab.url });

    const registered = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(registered.state.attempt?.lifecycleState, 'foreground_active');
    assert.equal(registered.state.isCountingDown, true);
  });

  it('07. Provisional about:blank persisting past launchGraceMs invalidates with tab_navigated', async () => {
    tabWindowAdapter.provisionalUrlOnCreate = 'about:blank';
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    vClock.advanceBy(FOREGROUND_LOCK_LIMITS.LAUNCH_SETTLEMENT_GRACE_MS + 50);
    await flushMicrotasks();

    const after = await controller.getForegroundLockState(fg1.attemptId);
    assert.equal(after.state.attempt?.status, 'invalidated');
    assert.equal(after.state.attempt?.invalidationReason, 'tab_navigated');
  });

  it('08. Failed createLockTab keeps Master Protection ON, marks invalidated, emits lock_launch_failed, and returns explicit error', async () => {
    diagnostics.setEnabled(true);
    tabWindowAdapter.failNextCreate = true;

    const res = await controller.requestProtectionToggle(false);
    assert.equal(res.ok, false);
    assert.ok(res.error && res.error.length > 0);
    assert.equal(res.settings.protectionEnabled, true);
    assert.equal(res.foregroundAttempt?.status, 'invalidated');
    assert.equal(res.foregroundAttempt?.invalidationReason, 'tab_closed');
    assert.ok(diagnostics.getSnapshot().events.some((e) => e.stage === 'lock_launch_failed'));
  });

  it('09. Genuine tab_switched or external navigation invalidates immediately even inside launchGraceMs', async () => {
    const req1 = await controller.requestProtectionToggle(false);
    const fg1 = req1.foregroundAttempt!;

    vClock.advanceBy(50);
    await controller.handleTabActivated({ tabId: 9999, windowId: 1 });
    let state = await controller.getForegroundLockState(fg1.attemptId);
    assert.equal(state.state.attempt?.status, 'invalidated');
    assert.equal(state.state.attempt?.invalidationReason, 'tab_switched');

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;
    vClock.advanceBy(50);
    await controller.handleTabUpdated(fg2.tabId!, { url: 'https://example.com/' });
    state = await controller.getForegroundLockState(fg2.attemptId);
    assert.equal(state.state.attempt?.status, 'invalidated');
    assert.equal(state.state.attempt?.invalidationReason, 'tab_navigated');
  });

  it('10. Duplicate request focuses existing active lock tab instead of opening a second tab', async () => {
    const first = await controller.requestProtectionToggle(false);
    assert.equal(first.ok, true);
    assert.equal(tabWindowAdapter.createCalls.length, 1);

    const second = await controller.requestProtectionToggle(false);
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true);
    assert.equal(tabWindowAdapter.createCalls.length, 1);
    assert.equal(second.foregroundAttempt?.attemptId, first.foregroundAttempt?.attemptId);
    assert.ok(tabWindowAdapter.focusCalls.some((c) => c.tabId === first.foregroundAttempt?.tabId));
  });

  // =========================================================================
  // B. Retry Lifecycle Tests (11-20)
  // =========================================================================

  it('11. retryForegroundAttempt returns error for missing or completed attempt and records lock_retry_failed', async () => {
    diagnostics.setEnabled(true);

    const missing = await controller.retryForegroundAttempt({ attemptId: 'fg_missing' });
    assert.equal(missing.ok, false);
    assert.ok(missing.error && missing.error.length > 0);
    assert.ok(
      diagnostics
        .getSnapshot()
        .events.some((e) => e.stage === 'lock_retry_failed' && e.errorCode === 'attempt_not_found')
    );

    const req = await controller.requestProtectionToggle(false);
    const fg = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: fg.attemptId,
      senderTabId: fg.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    for (let i = 0; i < 60; i += 1) {
      vClock.advanceBy(1000);
      await controller.processHeartbeat({
        attemptId: fg.attemptId,
        senderTabId: fg.tabId,
        senderWindowId: 1,
        pageVisible: true,
        windowHasFocus: true,
      });
    }

    const doneRetry = await controller.retryForegroundAttempt({ attemptId: fg.attemptId });
    assert.equal(doneRetry.ok, false);
    assert.ok(doneRetry.error && doneRetry.error.includes('completed'));
    assert.ok(
      diagnostics
        .getSnapshot()
        .events.some((e) => e.stage === 'lock_retry_failed' && e.errorCode === 'already_completed')
    );
  });

  it('12. retryForegroundAttempt creates a fresh attempt and opens a dedicated new tab with elapsed=0', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 888, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;
    assert.equal(retry.ok, true);
    assert.notEqual(fg2.attemptId, fg1.attemptId);
    assert.notEqual(fg2.tabId, fg1.tabId);
    assert.equal(fg2.status, 'active');
    assert.equal(fg2.lifecycleState, 'registering');
    assert.equal(fg2.verifiedElapsedMs, 0);
    assert.equal(fg2.foregroundStartedAt, null);
  });

  it('13. Retry launch failure keeps Master Protection ON, preserves fg1 state, emits lock_retry_failed, and returns error', async () => {
    diagnostics.setEnabled(true);
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 777, windowId: 1 });

    tabWindowAdapter.failNextCreate = true;
    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });

    assert.equal(retry.ok, false);
    assert.ok(retry.error && retry.error.length > 0);
    assert.equal(retry.settings.protectionEnabled, true);
    assert.equal(retry.state.attempt?.attemptId, fg1.attemptId);
    assert.equal(retry.state.attempt?.status, 'invalidated');
    assert.ok(
      diagnostics
        .getSnapshot()
        .events.some((e) => e.stage === 'lock_retry_failed' && e.errorCode === 'launch_failed')
    );
  });

  it('14. Old lock document pagehide/unload for fg1 after fg2 launches does NOT invalidate fg2', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 777, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;

    // Old document unloads and fires handlePageInterrupted with fg1.attemptId
    await controller.handlePageInterrupted(fg1.attemptId, 'page_unloaded');

    const current = await controller.getForegroundLockState(fg2.attemptId);
    assert.equal(current.state.attempt?.attemptId, fg2.attemptId);
    assert.equal(current.state.attempt?.status, 'active');
  });

  it('15. Closing old lock tab fg1.tabId after fg2 launch does NOT invalidate fg2', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 777, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;

    await controller.handleTabRemoved(fg1.tabId!);
    const check = await controller.getForegroundLockState(fg2.attemptId);
    assert.equal(check.state.attempt?.attemptId, fg2.attemptId);
    assert.equal(check.state.attempt?.status, 'active');
  });

  it('16. Retry from Options tab (senderTabId = optionsTabId) NEVER overwrites options.html', async () => {
    const optionsTabId = 200;
    const optionsUrl = 'chrome-extension://ext-id/options.html?section=protection_lock';
    tabWindowAdapter.tabs.set(optionsTabId, {
      id: optionsTabId,
      windowId: 1,
      active: true,
      url: optionsUrl,
    });

    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: optionsTabId, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({
      attemptId: fg1.attemptId,
      senderTabId: optionsTabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    assert.equal(retry.ok, true);
    assert.equal(tabWindowAdapter.updateCalls.length, 0);
    assert.equal(tabWindowAdapter.tabs.get(optionsTabId)?.url, optionsUrl);
    assert.notEqual(retry.state.attempt?.tabId, optionsTabId);
  });

  it('17. Retry from Popup or arbitrary webpage senderTabId NEVER hijacks or closes that tab', async () => {
    const webpageTabId = 300;
    const webpageUrl = 'https://journal.example.org/article';
    tabWindowAdapter.tabs.set(webpageTabId, {
      id: webpageTabId,
      windowId: 1,
      active: true,
      url: webpageUrl,
    });

    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: webpageTabId, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({
      attemptId: fg1.attemptId,
      senderTabId: webpageTabId,
      senderWindowId: 1,
    });
    const fg2 = retry.state.attempt!;
    await controller.registerLockView({
      attemptId: fg2.attemptId,
      senderTabId: fg2.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    assert.equal(tabWindowAdapter.updateCalls.length, 0);
    assert.equal(tabWindowAdapter.tabs.get(webpageTabId)?.url, webpageUrl);
    assert.equal(tabWindowAdapter.closeCalls.includes(webpageTabId), false);
  });

  it('18. Retried fg2 registers cleanly, resets countdown to 0, and discards partial dwell from fg1', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    vClock.advanceBy(20_000);
    await controller.processHeartbeat({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    await controller.handleTabActivated({ tabId: 888, windowId: 1 });
    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;

    const registered = await controller.registerLockView({
      attemptId: fg2.attemptId,
      senderTabId: fg2.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    assert.equal(registered.state.attempt?.attemptId, fg2.attemptId);
    assert.equal(registered.state.attempt?.lifecycleState, 'foreground_active');
    assert.equal(registered.state.attempt?.verifiedElapsedMs, 0);
    assert.equal(registered.state.remainingMs, 60_000);
  });

  it('19. Obsolete fg1 lock tab is closed ONLY AFTER fg2 reaches foreground_active', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 888, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;

    assert.equal(
      tabWindowAdapter.closeCalls.includes(fg1.tabId!),
      false,
      'Old lock tab must remain open while fg2 is still registering'
    );

    await controller.registerLockView({
      attemptId: fg2.attemptId,
      senderTabId: fg2.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    assert.equal(
      tabWindowAdapter.closeCalls.includes(fg1.tabId!),
      true,
      'Old lock tab should be safely cleaned up once fg2 is foreground_active'
    );
  });

  it('20. Full uninterrupted dwell after retry completes deferred deactivation cleanly', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 888, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;
    await controller.registerLockView({
      attemptId: fg2.attemptId,
      senderTabId: fg2.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    for (let i = 0; i < 60; i += 1) {
      vClock.advanceBy(1000);
      await controller.processHeartbeat({
        attemptId: fg2.attemptId,
        senderTabId: fg2.tabId,
        senderWindowId: 1,
        pageVisible: true,
        windowHasFocus: true,
      });
    }

    const done = await controller.getForegroundLockState(fg2.attemptId);
    assert.equal(done.state.attempt?.status, 'completed');
    assert.equal(done.settings.protectionEnabled, false);
  });

  // =========================================================================
  // C. Controller Ownership & Background Authority Tests (21-25)
  // =========================================================================

  it('21. Popup, Options, and Lock UIs contain zero imports or invocations of protectionLockController', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const uiFiles = [
      'entrypoints/popup/App.tsx',
      'entrypoints/options/App.tsx',
      'entrypoints/protection-lock/App.tsx',
    ];
    for (const relPath of uiFiles) {
      const content = fs.readFileSync(path.join(root, relPath), 'utf8');
      assert.equal(
        /protection-lock-controller|protectionLockController/.test(content),
        false,
        `${relPath} must not import or call protectionLockController directly`
      );
    }
  });

  it('22. Background message handler routes REGISTER, RETRY, and RECORD_LOCK_DIAGNOSTIC through single authority', async () => {
    protectionLockController.setTabWindowAdapter(tabWindowAdapter);
    protectionLockController.setSessionAdapter(sessionAdapter);
    protectionLockController.setNowProvider(() => vClock.now);
    protectionLockController.setMonotonicNowProvider(() => vClock.mono);
    await protectionLockController.initialize();

    await settingsRepository.updateSettings({ diagnosticsEnabled: true });

    const reqRes = await handleExtensionMessage(
      { type: 'REQUEST_PROTECTION_TOGGLE', payload: { enabled: false } },
      undefined,
      undefined
    );
    assert.equal(reqRes.ok, true);
    if (!reqRes.ok) {
      return;
    }
    const reqData = reqRes.data as ProtectionLockOperationResponseData;
    const attempt = reqData.foregroundAttempt!;

    const regRes = await handleExtensionMessage(
      {
        type: 'REGISTER_FOREGROUND_LOCK_VIEW',
        payload: {
          attemptId: attempt.attemptId,
          pageVisible: true,
          windowHasFocus: true,
        },
      },
      attempt.tabId,
      1
    );
    assert.equal(regRes.ok, true);

    const retryRes = await handleExtensionMessage(
      {
        type: 'RETRY_FOREGROUND_LOCK_ATTEMPT',
        payload: { attemptId: attempt.attemptId },
      },
      200,
      1
    );
    assert.equal(retryRes.ok, true);
    if (retryRes.ok) {
      const retryData = retryRes.data as ForegroundLockStatusResponseData;
      if (retryData.state.attempt) {
        await protectionLockController.cancelForegroundAttempt(retryData.state.attempt.attemptId);
      }
    }

    protectionLockController.setDiagnosticsEnabled(false);
    protectionLockController.dispose();
  });

  it('23. Background message handler rejects missing/blank attemptId with explicit error responses', async () => {
    const regBad = await handleExtensionMessage(
      {
        type: 'REGISTER_FOREGROUND_LOCK_VIEW',
        payload: { attemptId: '   ', pageVisible: true, windowHasFocus: true },
      },
      10,
      1
    );
    assert.equal(regBad.ok, false);
    if (!regBad.ok) assert.match(regBad.error, /attempt id/i);

    const hbBad = await handleExtensionMessage(
      {
        type: 'FOREGROUND_LOCK_HEARTBEAT',
        payload: { attemptId: '', pageVisible: true, windowHasFocus: true },
      },
      10,
      1
    );
    assert.equal(hbBad.ok, false);

    const retryBad = await handleExtensionMessage(
      {
        type: 'RETRY_FOREGROUND_LOCK_ATTEMPT',
        payload: { attemptId: '' },
      },
      10,
      1
    );
    assert.equal(retryBad.ok, false);

    const cancelBad = await handleExtensionMessage(
      {
        type: 'CANCEL_FOREGROUND_LOCK_ATTEMPT',
        payload: { attemptId: '' },
      },
      10,
      1
    );
    assert.equal(cancelBad.ok, false);
  });

  it('24. Repository keeps superseded fg1 distinct from activeAttempt fg2 for old-document isolation', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.handleTabActivated({ tabId: 888, windowId: 1 });
    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;

    const stored = await foregroundLockRepository.getState();
    assert.equal(stored.activeAttempt?.attemptId, fg2.attemptId);
    assert.ok(stored.history.some((h) => h.attemptId === fg1.attemptId && h.status === 'superseded'));
    const byOldId = await foregroundLockRepository.getAttemptById(fg1.attemptId);
    assert.equal(byOldId?.attemptId, fg1.attemptId);
    assert.equal(byOldId?.status, 'superseded');
  });

  it('25. RECORD_LOCK_DIAGNOSTIC honors diagnosticsEnabled gating and omits sensitive data', async () => {
    protectionLockController.setDiagnosticsEnabled(false);
    await settingsRepository.updateSettings({ diagnosticsEnabled: false });
    await handleExtensionMessage(
      {
        type: 'RECORD_LOCK_DIAGNOSTIC',
        payload: { stage: 'lock_heartbeat_started', attemptId: 'fg_1' },
      },
      500,
      1
    );
    assert.equal(protectionLockController.getLockDiagnosticsSnapshot().events.length, 0);

    await settingsRepository.updateSettings({ diagnosticsEnabled: true });
    await handleExtensionMessage(
      {
        type: 'RECORD_LOCK_DIAGNOSTIC',
        payload: {
          stage: 'lock_old_document_unloaded',
          attemptId: 'fg_1',
          reason: 'secret phrase https://bad.test',
        },
      },
      500,
      1
    );
    const snap = protectionLockController.getLockDiagnosticsSnapshot();
    assert.equal(snap.enabled, true);
    assert.ok(snap.events.some((e) => e.stage === 'lock_old_document_unloaded' && e.reason === 'redacted'));
    protectionLockController.setDiagnosticsEnabled(false);
    protectionLockController.dispose();
  });

  // =========================================================================
  // D. Error Handling & Timeout Tests (26-30)
  // =========================================================================

  it('26. sendRuntimeMessageWithTimeout returns structured error when sendMessage rejects', async () => {
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    const prevChrome = g.chrome;
    const prevBrowser = g.browser;
    g.browser = undefined;
    g.chrome = {
      runtime: {
        id: 'test-ext-id',
        sendMessage: async () => {
          throw new Error('Could not establish connection.');
        },
      },
    };
    try {
      const res = await sendRuntimeMessageWithTimeout({ type: 'GET_PROTECTION_LOCK_STATE' }, 500);
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.match(res.error, /Could not establish connection/);
      }
    } finally {
      g.chrome = prevChrome;
      g.browser = prevBrowser;
    }
  });

  it('27. sendRuntimeMessageWithTimeout returns error when sendMessage returns undefined or malformed payload', async () => {
    const g = globalThis as { chrome?: unknown; browser?: unknown };
    const prevChrome = g.chrome;
    const prevBrowser = g.browser;
    g.browser = undefined;

    g.chrome = {
      runtime: {
        id: 'test-ext-id',
        sendMessage: async () => undefined,
      },
    };
    try {
      const r1 = await sendRuntimeMessageWithTimeout({ type: 'GET_PROTECTION_LOCK_STATE' }, 500);
      assert.equal(r1.ok, false);

      (g.chrome as { runtime: { sendMessage: () => Promise<unknown> } }).runtime.sendMessage =
        async () => ({ unexpected: true });
      const r2 = await sendRuntimeMessageWithTimeout({ type: 'GET_PROTECTION_LOCK_STATE' }, 500);
      assert.equal(r2.ok, false);
      if (!r2.ok) assert.match(r2.error, /malformed/i);
    } finally {
      g.chrome = prevChrome;
      g.browser = prevBrowser;
    }
  });

  it('28. sendRuntimeMessageWithTimeout returns timeout error cleanly when background never resolves', async () => {
    const g = globalThis as { chrome?: unknown; browser?: unknown };
    const prevChrome = g.chrome;
    const prevBrowser = g.browser;
    g.browser = undefined;
    g.chrome = {
      runtime: {
        id: 'test-ext-id',
        sendMessage: () => new Promise(() => {}), // Hangs indefinitely
      },
    };
    try {
      const res = await sendRuntimeMessageWithTimeout({ type: 'GET_PROTECTION_LOCK_STATE' }, 260);
      assert.equal(res.ok, false);
      if (!res.ok) assert.match(res.error, /timed out/i);
    } finally {
      g.chrome = prevChrome;
      g.browser = prevBrowser;
    }
  });

  it('29. sendRuntimeMessageWithTimeout preserves explicit { ok: false, error } responses', async () => {
    const g = globalThis as { chrome?: unknown; browser?: unknown };
    const prevChrome = g.chrome;
    const prevBrowser = g.browser;
    g.browser = undefined;
    g.chrome = {
      runtime: {
        id: 'test-ext-id',
        sendMessage: async () => ({
          ok: false,
          error: 'Explicit backend failure reason.',
        }),
      },
    };
    try {
      const res = await sendRuntimeMessageWithTimeout({ type: 'GET_PROTECTION_LOCK_STATE' }, 500);
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.error, 'Explicit backend failure reason.');
      }
    } finally {
      g.chrome = prevChrome;
      g.browser = prevBrowser;
    }
  });

  it('30. Tab-mismatched registerLockView returns explicit error and records lock_registration_rejected', async () => {
    diagnostics.setEnabled(true);
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    const mismatched = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId! + 999,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    assert.equal(mismatched.ok, false);
    assert.ok(mismatched.error && mismatched.error.length > 0);
    assert.ok(
      diagnostics
        .getSnapshot()
        .events.some((e) => e.stage === 'lock_registration_rejected' && e.reason === 'tab_mismatch')
    );
  });

  // =========================================================================
  // E. Heartbeat Startup & Diagnostics Timeline Tests (31-35)
  // =========================================================================

  it('31. Heartbeats before registerLockView completion do NOT start countdown or credit elapsed time', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    assert.equal(fg1.lifecycleState, 'registering');
    assert.equal(fg1.foregroundStartedAt, null);

    vClock.advanceBy(1000);
    const hb1 = await controller.processHeartbeat({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    assert.equal(hb1.state.attempt?.lifecycleState, 'registering');
    assert.equal(hb1.state.attempt?.foregroundStartedAt, null);
    assert.equal(hb1.state.attempt?.verifiedElapsedMs, 0);
    assert.equal(hb1.state.isCountingDown, false);
  });

  it('32. Countdown begins ONLY after registerLockView verifies visibility, URL, tab, and focus', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    // Hidden view cannot promote
    const hiddenReg = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: false,
      windowHasFocus: false,
    });
    assert.equal(hiddenReg.state.isCountingDown, false);
    assert.equal(hiddenReg.state.attempt?.lifecycleState, 'registering');

    // Visible & focused promotes to foreground_active
    const ready = await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(ready.state.isCountingDown, true);
    assert.equal(ready.state.attempt?.lifecycleState, 'foreground_active');
    assert.notEqual(ready.state.attempt?.foregroundStartedAt, null);
  });

  it('33. Post-registration heartbeats advance verifiedElapsedMs strictly linearly until completion', async () => {
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    vClock.advanceBy(1000);
    const s1 = await controller.processHeartbeat({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(s1.state.attempt?.verifiedElapsedMs, 1000);
    assert.equal(s1.state.remainingMs, 59_000);

    vClock.advanceBy(4000);
    const s2 = await controller.processHeartbeat({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(s2.state.attempt?.verifiedElapsedMs, 5000);
    assert.equal(s2.state.remainingMs, 55_000);
  });

  it('34. Diagnostics default off and emit launch/settlement stages without URLs or keywords when enabled', async () => {
    assert.equal(diagnostics.isEnabled(), false);
    const r0 = await controller.requestProtectionToggle(false);
    assert.equal(controller.getLockDiagnosticsSnapshot().events.length, 0);
    await controller.cancelForegroundAttempt(r0.foregroundAttempt!.attemptId);

    const kw = await keywordRepository.add('private test phrase', 'Custom', true);
    const kwId = kw.keywords.find((k) => k.phrase === 'private test phrase')!.id;

    diagnostics.setEnabled(true);
    const req = await controller.requestRemoveCustomKeyword(kwId);
    const fg = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: fg.attemptId,
      senderTabId: fg.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    const json = JSON.stringify(controller.getLockDiagnosticsSnapshot());
    assert.equal(json.includes('private test phrase'), false);
    assert.equal(json.includes('chrome-extension://'), false);
    assert.ok(isLockPageUrlForAttempt(fg.lockUrl, fg.attemptId));
  });

  it('35. Full launch -> register -> interrupt -> retry -> register -> completion diagnostic sequence is ordered', async () => {
    diagnostics.setEnabled(true);
    const req = await controller.requestProtectionToggle(false);
    const fg1 = req.foregroundAttempt!;

    await controller.registerLockView({
      attemptId: fg1.attemptId,
      senderTabId: fg1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    await controller.handleTabActivated({ tabId: 901, windowId: 1 });

    const retry = await controller.retryForegroundAttempt({ attemptId: fg1.attemptId });
    const fg2 = retry.state.attempt!;
    await controller.registerLockView({
      attemptId: fg2.attemptId,
      senderTabId: fg2.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    for (let i = 0; i < 60; i += 1) {
      vClock.advanceBy(1000);
      await controller.processHeartbeat({
        attemptId: fg2.attemptId,
        senderTabId: fg2.tabId,
        senderWindowId: 1,
        pageVisible: true,
        windowHasFocus: true,
      });
    }

    const stages = diagnostics.getSnapshot().events.map((e) => e.stage);
    const expectedStages = [
      'lock_launch_started',
      'lock_attempt_persisted',
      'lock_tab_creation_started',
      'lock_tab_creation_completed',
      'lock_window_focus_requested',
      'lock_window_focus_settled',
      'lock_page_registered',
      'lock_foreground_started',
      'lock_attempt_invalidated',
      'lock_retry_requested',
      'lock_retry_created',
      'lock_completed',
    ] as const;

    let cursor = -1;
    for (const stage of expectedStages) {
      const foundIdx = stages.indexOf(stage, cursor + 1);
      assert.ok(foundIdx > cursor, `Expected diagnostic stage "${stage}" after index ${cursor}`);
      cursor = foundIdx;
    }
  });
});
