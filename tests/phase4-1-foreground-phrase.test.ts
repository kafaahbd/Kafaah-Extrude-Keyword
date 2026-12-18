import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import { foregroundLockRepository } from '../protection-lock/foreground-lock-repository';
import { ProtectionLockController } from '../protection-lock/protection-lock-controller';
import {
  getAlarmNameForAction,
  ProtectionLockScheduler,
} from '../protection-lock/protection-lock-scheduler';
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
import type { KeywordEntry } from '../shared/types';
import {
  findShorterPrefixOverlapWarnings,
  keywordRepository,
} from '../storage/keyword-repository';
import { settingsRepository } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

// ---------------------------------------------------------------------------
// Deterministic Memory Harnesses for Phase 4.1 Verification
// ---------------------------------------------------------------------------

class MemoryStorageHarness {
  private store = new Map<string, unknown>();
  private originals: {
    isAvailable: typeof storageService.isAvailable;
    get: typeof storageService.get;
    getMany: typeof storageService.getMany;
    set: typeof storageService.set;
    setMany: typeof storageService.setMany;
  } | null = null;

  install(): void {
    this.store.clear();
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
    storageService.get = async <T>(key: string, fallback: T): Promise<T> => {
      if (!this.store.has(key)) {
        return fallback;
      }
      return structuredClone(this.store.get(key)) as T;
    };
    storageService.getMany = async (
      keys: string[]
    ): Promise<Record<string, unknown>> => {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (this.store.has(k)) {
          out[k] = structuredClone(this.store.get(k));
        }
      }
      return out;
    };
    storageService.set = async <T>(key: string, value: T): Promise<boolean> => {
      this.store.set(key, structuredClone(value));
      return true;
    };
    storageService.setMany = async (
      entries: Record<string, unknown>
    ): Promise<boolean> => {
      for (const [k, v] of Object.entries(entries)) {
        this.store.set(k, structuredClone(v));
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
  }
}

class MemoryAlarmAdapter implements AlarmSchedulerAdapter {
  alarms = new Map<string, ScheduledAlarmInfo>();

  isSupported(): boolean {
    return true;
  }

  async create(name: string, options: AlarmCreateOptions): Promise<void> {
    this.alarms.set(name, {
      name,
      scheduledTime: options.when ?? Date.now() + 60_000,
    });
  }

  async clear(name: string): Promise<boolean> {
    return this.alarms.delete(name);
  }

  async getAll(): Promise<ScheduledAlarmInfo[]> {
    return Array.from(this.alarms.values());
  }
}

class MemoryTabWindowAdapter implements TabWindowMonitorAdapter {
  tabs = new Map<number, TabStateInfo>();
  windows = new Map<number, WindowStateInfo>([
    [1, { id: 1, focused: true }],
    [2, { id: 2, focused: false }],
  ]);
  nextTabId = 200;

  isSupported(): boolean {
    return true;
  }

  getLockPageUrl(attemptId: string): string {
    return `chrome-extension://ext-id${FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH}?attemptId=${encodeURIComponent(attemptId)}`;
  }

  async createLockTab(url: string): Promise<TabStateInfo | null> {
    const id = this.nextTabId++;
    for (const existing of this.tabs.values()) {
      existing.active = false;
    }
    const tab: TabStateInfo = { id, windowId: 1, active: true, url };
    this.tabs.set(id, tab);
    this.windows.set(1, { id: 1, focused: true });
    return { ...tab };
  }

  async updateLockTab(tabId: number, url: string): Promise<TabStateInfo | null> {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return null;
    }
    for (const existing of this.tabs.values()) {
      existing.active = false;
    }
    tab.active = true;
    tab.url = url;
    this.windows.set(tab.windowId, { id: tab.windowId, focused: true });
    return { ...tab };
  }

  async focusTabAndWindow(tabId: number, windowId = 1): Promise<boolean> {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return false;
    }
    for (const existing of this.tabs.values()) {
      existing.active = false;
    }
    tab.active = true;
    this.windows.set(windowId, { id: windowId, focused: true });
    return true;
  }

  async closeTab(tabId: number): Promise<void> {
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
  token: string | null = null;
  supported = true;

  isSupported(): boolean {
    return this.supported;
  }

  async getSessionToken(): Promise<string | null> {
    return this.token;
  }

  async setSessionToken(token: string): Promise<void> {
    this.token = token;
  }
}

function makeCustomKeyword(phrase: string, id = 'kw_test_1', enabled = true): KeywordEntry {
  return {
    id,
    phrase,
    category: 'General',
    enabled,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

// ===========================================================================
// PART 1 — FOREGROUND-VERIFIED SELF-CONTROL TESTS (Tests 1–14)
// ===========================================================================

describe('Phase 4.1 Part A: Foreground-Verified Protection Lock', () => {
  const memoryStorage = new MemoryStorageHarness();
  let alarmAdapter: MemoryAlarmAdapter;
  let tabWindowAdapter: MemoryTabWindowAdapter;
  let sessionAdapter: MemorySessionAdapter;
  let nowMs: number;
  let monoMs: number;
  let controller: ProtectionLockController;

  const createController = () =>
    new ProtectionLockController({
      scheduler: new ProtectionLockScheduler(alarmAdapter),
      tabWindowAdapter,
      sessionAdapter,
      nowProvider: () => nowMs,
      monotonicNowProvider: () => monoMs,
    });

  const advanceClock = (ms: number) => {
    nowMs += ms;
    monoMs += ms;
  };

  const stepDwell = async (attemptId: string, tabId: number | undefined, durationMs: number) => {
    await controller.registerLockView({
      attemptId,
      senderTabId: tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    const steps = Math.ceil(durationMs / 1000);
    let last = await controller.getForegroundLockState(attemptId);
    for (let i = 0; i < steps; i += 1) {
      const inc = Math.min(1000, durationMs - i * 1000);
      advanceClock(inc);
      last = await controller.processHeartbeat({
        attemptId,
        senderTabId: tabId,
        senderWindowId: 1,
        pageVisible: true,
        windowHasFocus: true,
      });
    }
    return last;
  };

  beforeEach(async () => {
    memoryStorage.install();
    alarmAdapter = new MemoryAlarmAdapter();
    tabWindowAdapter = new MemoryTabWindowAdapter();
    sessionAdapter = new MemorySessionAdapter();
    nowMs = 1_700_000_000_000;
    monoMs = 10_000;

    await settingsRepository.ensureInitialized();
    await keywordRepository.ensureInitialized();
    await foregroundLockRepository.ensureInitialized();

    await settingsRepository.updateSettings({
      protectionEnabled: true,
      protectionLock: {
        enabled: true,
        deactivationDelayMinutes: 2, // 120,000 ms for fast step iteration
        keywordRemovalDelayMinutes: 2,
        maxDelayMinutes: 1440,
      },
    });

    controller = createController();
    await controller.initialize();
  });

  afterEach(() => {
    memoryStorage.uninstall();
  });

  it('1. Deactivation request keeps protection active and creates an active lock attempt at 0 elapsed', async () => {
    const res = await controller.requestProtectionToggle(false);
    assert.equal(res.ok, true);
    assert.equal(res.appliedImmediately, false);
    assert.equal(res.settings.protectionEnabled, true);
    assert.ok(res.foregroundAttempt);
    assert.equal(res.foregroundAttempt.status, 'active');
    assert.equal(res.foregroundAttempt.verifiedElapsedMs, 0);
    assert.equal(res.foregroundAttempt.requiredDurationMs, 120_000);
  });

  it('2. Idle elapsed wall-clock time without foreground dwell never disables protection', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);

    // Wait 60 minutes without ever sending foreground dwell heartbeats.
    advanceClock(60 * 60_000);
    const state = await controller.getForegroundLockState(req.foregroundAttempt.attemptId);
    assert.equal(state.settings.protectionEnabled, true);
    assert.equal(state.state.attempt?.verifiedElapsedMs, 0);
  });

  it('3. Switching tabs immediately invalidates the attempt and resets progress to 0', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const attempt = req.foregroundAttempt;

    const mid = await stepDwell(attempt.attemptId, attempt.tabId, 15_000);
    assert.equal(mid.state.attempt?.verifiedElapsedMs, 15_000);

    // Simulate user switching to tab 999 in same window.
    await controller.handleTabActivated({ tabId: 999, windowId: 1 });
    const after = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(after.state.attempt?.status, 'invalidated');
    assert.equal(after.state.attempt?.invalidationReason, 'tab_switched');
    assert.equal(after.state.attempt?.verifiedElapsedMs, 0);
    assert.equal(after.settings.protectionEnabled, true);
  });

  it('4. Window unfocus or switching windows immediately invalidates and resets progress to 0', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const attempt = req.foregroundAttempt;

    await stepDwell(attempt.attemptId, attempt.tabId, 10_000);

    tabWindowAdapter.windows.set(1, { id: 1, focused: false });
    tabWindowAdapter.windows.set(2, { id: 2, focused: true });
    await controller.handleWindowFocusChanged(2);
    const after = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(after.state.attempt?.status, 'invalidated');
    assert.equal(after.state.attempt?.invalidationReason, 'window_unfocused');
    assert.equal(after.state.attempt?.verifiedElapsedMs, 0);
    assert.equal(after.settings.protectionEnabled, true);
  });

  it('5. Page hidden or window blurred signals immediately invalidate the attempt', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const attempt = req.foregroundAttempt;

    await stepDwell(attempt.attemptId, attempt.tabId, 8_000);

    const hiddenRes = await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: false,
      windowHasFocus: true,
    });
    assert.equal(hiddenRes.state.attempt?.status, 'invalidated');
    assert.equal(hiddenRes.state.attempt?.invalidationReason, 'page_hidden');
    assert.equal(hiddenRes.state.attempt?.verifiedElapsedMs, 0);
    assert.equal(hiddenRes.settings.protectionEnabled, true);
  });

  it('6. Closing the lock tab or navigating away invalidates the attempt', async () => {
    const req1 = await controller.requestProtectionToggle(false);
    assert.ok(req1.foregroundAttempt);
    await stepDwell(req1.foregroundAttempt.attemptId, req1.foregroundAttempt.tabId, 5_000);

    await controller.handleTabUpdated(req1.foregroundAttempt.tabId!, {
      url: 'https://example.com/',
    });
    let check = await controller.getForegroundLockState(req1.foregroundAttempt.attemptId);
    assert.equal(check.state.attempt?.status, 'invalidated');
    assert.equal(check.state.attempt?.invalidationReason, 'tab_navigated');
    assert.equal(check.state.attempt?.verifiedElapsedMs, 0);

    const retry = await controller.retryForegroundAttempt({
      attemptId: req1.foregroundAttempt.attemptId,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.ok(retry.state.attempt);
    await controller.handleTabRemoved(retry.state.attempt.tabId!);
    check = await controller.getForegroundLockState(retry.state.attempt.attemptId);
    assert.equal(check.state.attempt?.status, 'invalidated');
    assert.equal(check.state.attempt?.invalidationReason, 'tab_closed');
    assert.equal(check.state.attempt?.verifiedElapsedMs, 0);
  });

  it('7. Browser startup or session reset invalidates active attempts and refuses deactivation', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    await stepDwell(req.foregroundAttempt.attemptId, req.foregroundAttempt.tabId, 30_000);

    await controller.handleBrowserStartup();
    const afterStartup = await controller.getForegroundLockState(
      req.foregroundAttempt.attemptId
    );
    assert.equal(afterStartup.state.attempt?.status, 'invalidated');
    assert.equal(afterStartup.state.attempt?.invalidationReason, 'browser_startup');
    assert.equal(afterStartup.state.attempt?.verifiedElapsedMs, 0);
    assert.equal(afterStartup.settings.protectionEnabled, true);
  });

  it('8. Retry after invalidation creates a brand-new attempt at 0 without carrying over partial progress', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const firstId = req.foregroundAttempt.attemptId;

    await stepDwell(firstId, req.foregroundAttempt.tabId, 45_000);
    await controller.handleTabActivated({ tabId: 888, windowId: 1 });

    const retried = await controller.retryForegroundAttempt({
      attemptId: firstId,
      senderTabId: req.foregroundAttempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(retried.ok, true);
    assert.ok(retried.state.attempt);
    assert.notEqual(retried.state.attempt.attemptId, firstId);
    assert.equal(retried.state.attempt.status, 'active');
    assert.equal(retried.state.attempt.verifiedElapsedMs, 0);

    // Waiting only 75s on the retried attempt (45s + 75s = 120s) MUST NOT complete because 45s was wiped!
    const partial = await stepDwell(
      retried.state.attempt.attemptId,
      retried.state.attempt.tabId,
      75_000
    );
    assert.equal(partial.state.attempt?.status, 'active');
    assert.equal(partial.settings.protectionEnabled, true);
  });

  it('9. Full uninterrupted foreground dwell completes action cleanly and idempotently', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const done = await stepDwell(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      120_000
    );
    assert.equal(done.state.attempt?.status, 'completed');
    assert.equal(done.settings.protectionEnabled, false);
    assert.equal(done.completedNotifications.length, 1);
  });

  it('10. Cancelling a foreground lock attempt preserves master protection and keywords', async () => {
    const kwRes = await keywordRepository.add('keep protected rule', 'General', true);
    const kw = kwRes.keywords[0]!;
    const req = await controller.requestRemoveCustomKeyword(kw.id);
    assert.ok(req.foregroundAttempt);

    await stepDwell(req.foregroundAttempt.attemptId, req.foregroundAttempt.tabId, 20_000);
    const cancel = await controller.cancelForegroundAttempt(req.foregroundAttempt.attemptId);
    assert.equal(cancel.ok, true);
    assert.equal(cancel.state.attempt?.status, 'cancelled');
    assert.equal(cancel.keywords.length, 1);
    assert.equal(cancel.settings.protectionEnabled, true);
  });

  it('11. Custom keyword disable/weaken/remove require foreground dwell while broadening applies immediately', async () => {
    const kwRes = await keywordRepository.add('very harmful long phrase', 'General', true);
    const entry = kwRes.keywords[0]!;

    // Broadening applies immediately.
    const broaden = await controller.requestUpdateCustomKeyword(entry.id, {
      phrase: 'harmful long phrase',
    });
    assert.equal(broaden.appliedImmediately, true);

    // Weakening requires full foreground dwell.
    const weaken = await controller.requestUpdateCustomKeyword(entry.id, {
      phrase: 'extremely specific harmful long phrase',
    });
    assert.equal(weaken.appliedImmediately, false);
    assert.ok(weaken.foregroundAttempt);
    assert.equal(weaken.keywords[0]?.phrase, 'harmful long phrase');

    const completed = await stepDwell(
      weaken.foregroundAttempt.attemptId,
      weaken.foregroundAttempt.tabId,
      120_000
    );
    assert.equal(
      completed.keywords[0]?.phrase,
      'extremely specific harmful long phrase'
    );
  });

  it('12. Weakening delay policy waits under current delay while increasing delay applies immediately', async () => {
    const activeReq = await controller.requestProtectionToggle(false);
    assert.ok(activeReq.foregroundAttempt);

    const increaseRes = await controller.requestUpdateDelayPolicy({
      deactivationDelayMinutes: 5,
      keywordRemovalDelayMinutes: 5,
    });
    assert.equal(increaseRes.appliedImmediately, true);
    assert.equal(increaseRes.settings.protectionLock.deactivationDelayMinutes, 5);
    assert.equal(
      increaseRes.foregroundAttempt?.attemptId,
      activeReq.foregroundAttempt.attemptId
    );

    // Reducing delay requires uninterrupted foreground dwell under the active 5m policy.
    const reduceRes = await controller.requestUpdateDelayPolicy({
      deactivationDelayMinutes: 1,
      keywordRemovalDelayMinutes: 1,
    });
    assert.equal(reduceRes.appliedImmediately, false);
    assert.ok(reduceRes.foregroundAttempt);
    assert.equal(reduceRes.foregroundAttempt.requiredDurationMs, 5 * 60_000);
  });

  it('13. Stale heartbeat gaps and clock jumps invalidate active attempt rather than crediting time', async () => {
    const req1 = await controller.requestProtectionToggle(false);
    assert.ok(req1.foregroundAttempt);
    await stepDwell(req1.foregroundAttempt.attemptId, req1.foregroundAttempt.tabId, 5_000);

    // Simulate system sleep / stale gap (> MAX_HEARTBEAT_GAP_MS = 4500ms).
    advanceClock(8_000);
    const staleRes = await controller.processHeartbeat({
      attemptId: req1.foregroundAttempt.attemptId,
      senderTabId: req1.foregroundAttempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(staleRes.state.attempt?.status, 'invalidated');
    assert.equal(staleRes.state.attempt?.invalidationReason, 'heartbeat_stale');
    assert.equal(staleRes.state.attempt?.verifiedElapsedMs, 0);

    // Simulate wall-clock forward jump while monotonic timer advances only 1s.
    const req2 = await controller.retryForegroundAttempt({
      attemptId: req1.foregroundAttempt.attemptId,
      senderTabId: req1.foregroundAttempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.ok(req2.state.attempt);
    nowMs += 600_000;
    monoMs += 1_000;
    const jumpRes = await controller.processHeartbeat({
      attemptId: req2.state.attempt.attemptId,
      senderTabId: req2.state.attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(jumpRes.state.attempt?.status, 'invalidated');
    assert.equal(jumpRes.settings.protectionEnabled, true);
  });

  it('14. Alarms never complete foreground locks and leave unrelated alarms intact', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    alarmAdapter.alarms.set('other_feature_alarm', {
      name: 'other_feature_alarm',
      scheduledTime: nowMs + 500_000,
    });
    alarmAdapter.alarms.set(getAlarmNameForAction('old_action'), {
      name: getAlarmNameForAction('old_action'),
      scheduledTime: nowMs + 1000,
    });

    advanceClock(20 * 60_000);
    const alarmResult = await controller.handleAlarmFired(
      getAlarmNameForAction('old_action')
    );
    assert.ok(alarmResult);
    assert.equal(alarmResult.settings.protectionEnabled, true);
    assert.equal(alarmAdapter.alarms.has('other_feature_alarm'), true);
    assert.equal(alarmAdapter.alarms.has(getAlarmNameForAction('old_action')), false);
  });
});

// ===========================================================================
// PART 2 — EXACT COMPLETE PHRASE MATCHING & DIAGNOSTIC TESTS (Tests 15–26)
// ===========================================================================

describe('Phase 4.1 Part B: Exact Complete Phrase Matching & Overlap Warnings', () => {
  const memoryStorage = new MemoryStorageHarness();

  beforeEach(() => {
    memoryStorage.install();
  });

  afterEach(() => {
    memoryStorage.uninstall();
  });

  it('15. Matches exact multi-word phrase "this may not affect"', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    const hits = engine.analyzeText('this may not affect', 'page_content');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.matchedPhrase, 'this may not affect');
    assert.equal(hits[0]?.matchRule, 'word_boundary_phrase');
  });

  it('16. Matches full phrase inside a longer sentence "I think this may not affect the result"', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    const hits = engine.analyzeText(
      'I think this may not affect the result',
      'page_content'
    );
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.matchedPhrase, 'this may not affect');
  });

  it('17. Partial shorter prefixes "this", "this may", and "this may not" NEVER match', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    for (const partial of ['this', 'this may', 'this may not', 'may not', 'not affect']) {
      assert.equal(
        engine.analyzeText(partial, 'page_content').length,
        0,
        `Unexpected partial match for "${partial}"`
      );
      assert.equal(
        engine.analyzeText(partial, 'search_input').length,
        0,
        `Unexpected partial search match for "${partial}"`
      );
    }
  });

  it('18. Phrase with inserted extra word "this may not really affect it" does NOT match', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    const hits = engine.analyzeText('this may not really affect it', 'page_content');
    assert.equal(hits.length, 0);
  });

  it('19. Near-miss word substitution "this may effect the result" does NOT match', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    const hits = engine.analyzeText('this may effect the result', 'page_content');
    assert.equal(hits.length, 0);
  });

  it('20. Case differences, repeated whitespace, and zero-width characters preserve exact phrase matching', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    const messyInput = '  THIS   may\nnot\u200B  Affect  ';
    const hits = engine.analyzeText(messyInput, 'search_submit');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.matchedPhrase, 'this may not affect');
  });

  it('21. Word boundary suffixes and prefixes ("this may not affected") do NOT false-match', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    assert.equal(
      engine.analyzeText('this may not affected anything', 'page_content').length,
      0
    );
    assert.equal(
      engine.analyzeText('subthis may not affect anything', 'page_content').length,
      0
    );
  });

  it('22. All detection sources enforce exact complete phrase matching consistently', () => {
    const engine = new TextSafetyEngine([makeCustomKeyword('this may not affect')]);
    const sources = [
      'search_input',
      'search_submit',
      'page_title',
      'page_content',
      'dynamic_mutation',
    ] as const;

    for (const source of sources) {
      assert.equal(
        engine.analyzeText('this may not', source).length,
        0,
        `Source ${source} matched incomplete prefix`
      );
      assert.equal(
        engine.analyzeText('I believe this may not affect them', source).length,
        1,
        `Source ${source} failed to match complete phrase`
      );
    }
  });

  it('23. KeywordRepository stores multi-word phrases intact as a single entry without splitting or dropping stopwords', async () => {
    await keywordRepository.ensureInitialized();
    const res = await keywordRepository.add('  this   may  not   affect  ', 'General', true);
    assert.equal(res.ok, true);
    assert.equal(res.keywords.length, 1);
    assert.equal(res.keywords[0]?.phrase, 'this may not affect');
  });

  it('24. Keyword database export and import preserve multi-word phrases intact as single entries', async () => {
    await keywordRepository.ensureInitialized();
    await keywordRepository.add('this may not affect', 'Custom', true);
    const exported = await keywordRepository.exportDatabase();
    await keywordRepository.clearAll();

    const imported = await keywordRepository.importDatabase(
      JSON.stringify(exported),
      'replace'
    );
    assert.equal(imported.ok, true);
    assert.equal(imported.keywords.length, 1);
    assert.equal(imported.keywords[0]?.phrase, 'this may not affect');
  });

  it('25. Overlapping shorter-prefix detector warns non-destructively while preserving all saved entries', async () => {
    await keywordRepository.ensureInitialized();
    await keywordRepository.add('this may', 'General', true);
    await keywordRepository.add('this may not affect', 'General', true);

    const saved = await keywordRepository.getAll();
    assert.equal(saved.length, 2);

    const warnings = findShorterPrefixOverlapWarnings(saved);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.shorterPhrase, 'this may');
    assert.equal(warnings[0]?.longerPhrase, 'this may not affect');
    // Existing saved entries remain completely intact.
    assert.equal((await keywordRepository.getAll()).length, 2);
  });

  it('26. Punctuated and hyphenated multi-word phrases match accurately without matching leading single tokens', () => {
    const engine = new TextSafetyEngine([
      makeCustomKeyword("don't stop now", 'kw_a'),
      makeCustomKeyword('step-by-step guide', 'kw_b'),
    ]);

    assert.equal(engine.analyzeText("don't", 'page_content').length, 0);
    assert.equal(engine.analyzeText("don't stop", 'page_content').length, 0);
    assert.equal(engine.analyzeText("Please don't stop now!", 'page_content').length, 1);

    assert.equal(engine.analyzeText('step-by-step', 'page_content').length, 0);
    assert.equal(engine.analyzeText('Read the step-by-step guide today.', 'page_content').length, 1);
  });
});
