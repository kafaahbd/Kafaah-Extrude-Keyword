import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import { compileKeywordRule } from '../engine/keyword-matcher';
import {
  BUILT_IN_RULE_PACK_VERSION,
  BUILT_IN_ADULT_RULES,
} from '../engine/built-in-protection/built-in-rules';
import { builtInRuleProvider } from '../engine/built-in-protection/built-in-rule-provider';
import { isBuiltInRuleEligibleForSource } from '../engine/built-in-protection/built-in-detection-policy';
import { pendingActionRepository } from '../protection-lock/pending-action-repository';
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
import {
  classifyKeywordPatch,
  isDelayPolicyWeakening,
  validateProposedDelayPolicy,
} from '../protection-lock/protection-lock-validator';
import {
  DEFAULT_PROTECTION_LOCK_SETTINGS,
  DEFAULT_SETTINGS,
  FOREGROUND_LOCK_LIMITS,
  STORAGE_KEYS,
} from '../shared/constants';
import { DiagnosticRecorder } from '../shared/diagnostics';
import type { ExtensionSettings } from '../shared/types';
import { keywordRepository } from '../storage/keyword-repository';
import { settingsRepository, validateSettings } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

// ---------------------------------------------------------------------------
// Deterministic in-memory Storage, Alarm, Tab/Window & Session Mock Harness
// ---------------------------------------------------------------------------

class MemoryStorageHarness {
  private store = new Map<string, unknown>();
  private originalMethods: {
    isAvailable: typeof storageService.isAvailable;
    get: typeof storageService.get;
    getMany: typeof storageService.getMany;
    set: typeof storageService.set;
    setMany: typeof storageService.setMany;
  } | null = null;

  install(): void {
    this.store.clear();
    if (!this.originalMethods) {
      this.originalMethods = {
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
      for (const key of keys) {
        if (this.store.has(key)) {
          out[key] = structuredClone(this.store.get(key));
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
    if (this.originalMethods) {
      storageService.isAvailable = this.originalMethods.isAvailable;
      storageService.get = this.originalMethods.get;
      storageService.getMany = this.originalMethods.getMany;
      storageService.set = this.originalMethods.set;
      storageService.setMany = this.originalMethods.setMany;
      this.originalMethods = null;
    }
    this.store.clear();
  }

  seed(key: string, value: unknown): void {
    this.store.set(key, structuredClone(value));
  }
}

class MemoryAlarmAdapter implements AlarmSchedulerAdapter {
  alarms = new Map<string, ScheduledAlarmInfo>();

  isSupported(): boolean {
    return true;
  }

  async create(name: string, options: AlarmCreateOptions): Promise<void> {
    const scheduledTime =
      typeof options.when === 'number'
        ? options.when
        : Date.now() + (options.delayInMinutes ?? 1) * 60_000;
    this.alarms.set(name, { name, scheduledTime });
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
  windows = new Map<number, WindowStateInfo>([[1, { id: 1, focused: true }]]);
  nextTabId = 100;

  isSupported(): boolean {
    return true;
  }

  getLockPageUrl(attemptId: string): string {
    return `chrome-extension://test-ext${FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH}?attemptId=${encodeURIComponent(attemptId)}`;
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
    const existing = this.tabs.get(tabId);
    if (!existing) {
      return null;
    }
    for (const t of this.tabs.values()) {
      t.active = false;
    }
    existing.active = true;
    existing.url = url;
    this.windows.set(existing.windowId, { id: existing.windowId, focused: true });
    return { ...existing };
  }

  async focusTabAndWindow(tabId: number, windowId = 1): Promise<boolean> {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return false;
    }
    for (const t of this.tabs.values()) {
      t.active = false;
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

// ===========================================================================
// PART A — BUILT-IN ADULT CONTENT PROTECTION TESTS
// ===========================================================================

describe('Phase 4A: Built-in Adult Content Protection', () => {
  const memoryStorage = new MemoryStorageHarness();

  beforeEach(() => {
    memoryStorage.install();
  });

  afterEach(() => {
    memoryStorage.uninstall();
  });

  it('1. Built-in rule matching blocks "hogtied girl"', () => {
    const engine = new TextSafetyEngine([]);
    const results = engine.analyzeText(
      'Searching for hogtied girl video',
      'search_input',
      'block_page'
    );
    const hit = results[0];
    assert.ok(hit, 'Expected built-in rule match for "hogtied girl"');
    assert.equal(hit.ruleSource, 'built_in');
    assert.equal(hit.recommendedAction, 'block_page');
    assert.ok(hit.matchedKeywordId.startsWith('builtin:'));
    // Single triggering phrase is populated at runtime while full page snippet stays empty.
    assert.equal(hit.matchedKeyword, 'hogtied girl');
    assert.equal(hit.matchedPhrase, 'hogtied girl');
    assert.equal(hit.matchedText, '');
  });

  it('2. Built-in rule matching blocks "hogtied with hijab"', () => {
    const engine = new TextSafetyEngine([]);
    const pageHits = engine.analyzeText(
      'Page contains hogtied with hijab phrase',
      'page_content',
      'block_page'
    );
    const searchHits = engine.analyzeText(
      'hogtied with hijab',
      'search_input',
      'block_page'
    );
    const pageHit = pageHits[0];
    const searchHit = searchHits[0];
    assert.ok(pageHit);
    assert.ok(searchHit);
    assert.equal(pageHit.ruleSource, 'built_in');
    assert.equal(searchHit.ruleSource, 'built_in');
  });

  it('3. Single general words such as "girl", "hijab", "report", "abuse", "safety" do NOT match', () => {
    const engine = new TextSafetyEngine([]);
    const standaloneWords = [
      'girl',
      'hijab',
      'report',
      'reporting',
      'evidence',
      'abuse',
      'harassment',
      'safety',
      'education',
      'research',
      'porn',
      'bound',
    ];
    for (const word of standaloneWords) {
      const searchHits = engine.analyzeText(word, 'search_input', 'block_page');
      const pageHits = engine.analyzeText(word, 'page_content', 'block_page');
      assert.equal(
        searchHits.length,
        0,
        `Standalone word "${word}" unexpectedly matched in search`
      );
      assert.equal(
        pageHits.length,
        0,
        `Standalone word "${word}" unexpectedly matched in page_content`
      );
    }

    // Verify all built-in rules have >= 2 tokens and are valid multi-word phrases.
    for (const rule of BUILT_IN_ADULT_RULES) {
      assert.ok(
        rule.phrase.trim().split(/\s+/).length >= 2,
        `Built-in rule ${rule.id} must be multi-word`
      );
    }
  });

  it('4. Legitimate educational, Islamic, and safety reporting pages are not blocked', () => {
    const engine = new TextSafetyEngine([]);
    const benignSamples = [
      'Islamic modest clothing guide: understanding how a young girl wears hijab at school.',
      'Community safety report: guidelines for reporting online harassment and preserving evidence for education.',
      'Academic research paper on digital abuse prevention, youth safety, and parental tools.',
      'A Muslim girl speaks about hijab, education, and community reporting initiatives.',
    ];

    for (const sample of benignSamples) {
      const hits = engine.analyzeText(sample, 'page_content', 'block_page');
      assert.equal(hits.length, 0, `False positive on sample: ${sample}`);
    }
  });

  it('5. Page mixing reporting vocabulary AND an explicit adult phrase is STILL blocked (no page-wide bypass)', () => {
    const engine = new TextSafetyEngine([]);
    const mixedPage =
      'Safety research and abuse reporting education guidelines. Evidence section includes hogtied with hijab content.';
    const hits = engine.analyzeText(mixedPage, 'page_content', 'block_page');
    const hit = hits[0];
    assert.ok(hit, 'Expected block when reporting text coexists with explicit adult phrase');
    assert.equal(hit.ruleSource, 'built_in');
  });

  it('6. Search vs webpage source policies and active default protection operate properly', () => {
    const compiledMulti = compileKeywordRule({
      id: 'builtin:sample_policy',
      phrase: 'watch free porn',
      category: 'Built-in',
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    });
    const compiledSingle = compileKeywordRule({
      id: 'builtin:sample_single',
      phrase: 'girl',
      category: 'Built-in',
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    });
    assert.ok(compiledMulti);
    assert.ok(compiledSingle);

    const searchOnlyDef = {
      id: 'search_only_test',
      phrase: 'watch free porn',
      category: 'explicit_adult_search' as const,
      searchEnabled: true,
      pageEnabled: false,
    };
    const pageOnlyDef = {
      id: 'page_only_test',
      phrase: 'watch free porn',
      category: 'explicit_adult_search' as const,
      searchEnabled: false,
      pageEnabled: true,
    };

    assert.equal(isBuiltInRuleEligibleForSource(searchOnlyDef, compiledMulti, 'search_input'), true);
    assert.equal(isBuiltInRuleEligibleForSource(searchOnlyDef, compiledMulti, 'search_submit'), true);
    assert.equal(isBuiltInRuleEligibleForSource(searchOnlyDef, compiledMulti, 'page_content'), false);
    assert.equal(isBuiltInRuleEligibleForSource(pageOnlyDef, compiledMulti, 'search_input'), false);
    assert.equal(isBuiltInRuleEligibleForSource(pageOnlyDef, compiledMulti, 'page_content'), true);
    assert.equal(isBuiltInRuleEligibleForSource(searchOnlyDef, compiledSingle, 'search_input'), false);

    // Built-in protection is enabled by default even with zero custom keywords.
    const engine = new TextSafetyEngine([]);
    assert.ok(engine.getActiveRuleCount() >= BUILT_IN_ADULT_RULES.length);
    assert.equal(engine.getActiveCustomRuleCount(), 0);
    assert.ok(
      engine.analyzeText('watch free porn', 'search_input', 'block_page').length >= 1
    );
    assert.ok(
      engine.analyzeText('watch free porn', 'page_content', 'block_page').length >= 1
    );

    // Master toggle disables built-in rules cleanly
    engine.setBuiltInProtectionEnabled(false);
    assert.equal(engine.getActiveRuleCount(), 0);
    assert.equal(
      engine.analyzeText('hogtied girl', 'search_input', 'block_page').length,
      0
    );
    engine.setBuiltInProtectionEnabled(true);
    assert.ok(
      engine.analyzeText('hogtied girl', 'search_input', 'block_page').length >= 1
    );
  });

  it('7. Built-in rules stay separate from custom keywords and JSON exports', async () => {
    await keywordRepository.ensureInitialized();
    await keywordRepository.add('custom study phrase', 'General', true);

    const customList = await keywordRepository.getAll();
    assert.equal(customList.length, 1);
    const firstCustom = customList[0];
    assert.ok(firstCustom);
    assert.equal(firstCustom.phrase, 'custom study phrase');
    assert.ok(!customList.some((k) => k.id.startsWith('builtin:')));

    const exported = await keywordRepository.exportDatabase();
    assert.equal(exported.keywords.length, 1);
    const json = JSON.stringify(exported);
    assert.ok(!json.includes('hogtied girl'));
    assert.ok(!json.includes('hogtied with hijab'));
  });

  it('8. Built-in rule IDs cannot be removed or edited via ProtectionLockController', async () => {
    await settingsRepository.ensureInitialized();
    await pendingActionRepository.ensureInitialized();

    const controller = new ProtectionLockController({
      scheduler: new ProtectionLockScheduler(new MemoryAlarmAdapter()),
      tabWindowAdapter: new MemoryTabWindowAdapter(),
      sessionAdapter: new MemorySessionAdapter(),
    });

    const removeRes = await controller.requestRemoveCustomKeyword('builtin:bi_fetish_01');
    assert.equal(removeRes.ok, false);
    assert.ok(removeRes.error?.includes('read-only'));

    const updateRes = await controller.requestUpdateCustomKeyword(
      'builtin:bi_fetish_01',
      { enabled: false }
    );
    assert.equal(updateRes.ok, false);
    assert.ok(updateRes.error?.includes('read-only'));
  });

  it('9. Rule-pack version, public status, and diagnostics never leak built-in phrases or user text', () => {
    assert.equal(BUILT_IN_RULE_PACK_VERSION, '2026.4.0');
    const status = builtInRuleProvider.getPublicStatus(true);
    assert.equal(status.active, true);
    assert.equal(status.readOnly, true);
    assert.equal(status.packEnabled, true);
    assert.equal(status.version, BUILT_IN_RULE_PACK_VERSION);
    assert.ok(status.categoryLabels.length >= 2);
    const statusJson = JSON.stringify(status).toLowerCase();
    assert.ok(!statusJson.includes('hogtied'));
    assert.ok(!statusJson.includes('incest'));

    // Diagnostics never record raw matched keywords or user query/page text.
    const diag = new DiagnosticRecorder();
    diag.setEnabled(true);
    diag.record('match_found', {
      source: 'search_input',
      action: 'block_page',
      count: 1,
      durationMs: 2,
    });
    const snapshotJson = JSON.stringify(diag.getSnapshot()).toLowerCase();
    assert.ok(!snapshotJson.includes('hogtied'));
    assert.ok(!snapshotJson.includes('hijab'));
  });
});

// ===========================================================================
// PART B — FOREGROUND-VERIFIED PROTECTION LOCK & PERSISTENCE TESTS
// ===========================================================================

describe('Phase 4B: Foreground Protection Lock Controls & Persistence', () => {
  const memoryStorage = new MemoryStorageHarness();
  let alarmAdapter: MemoryAlarmAdapter;
  let tabWindowAdapter: MemoryTabWindowAdapter;
  let sessionAdapter: MemorySessionAdapter;
  let nowMs: number;
  let monoMs: number;
  let controller: ProtectionLockController;

  const createController = (): ProtectionLockController => {
    const scheduler = new ProtectionLockScheduler(alarmAdapter);
    return new ProtectionLockController({
      scheduler,
      tabWindowAdapter,
      sessionAdapter,
      nowProvider: () => nowMs,
      monotonicNowProvider: () => monoMs,
    });
  };

  const advanceClock = (ms: number) => {
    nowMs += ms;
    monoMs += ms;
  };

  const runUninterruptedHeartbeats = async (
    attemptId: string,
    tabId: number | undefined,
    totalMs: number,
    stepMs = 1000
  ) => {
    await controller.registerLockView({
      attemptId,
      senderTabId: tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    const steps = Math.ceil(totalMs / stepMs);
    let lastRes = await controller.getForegroundLockState(attemptId);
    for (let i = 0; i < steps; i += 1) {
      const increment = Math.min(stepMs, totalMs - i * stepMs);
      advanceClock(increment);
      lastRes = await controller.processHeartbeat({
        attemptId,
        senderTabId: tabId,
        senderWindowId: 1,
        pageVisible: true,
        windowHasFocus: true,
      });
    }
    return lastRes;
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
    await pendingActionRepository.ensureInitialized();

    await settingsRepository.updateSettings({
      protectionEnabled: true,
      protectionLock: {
        enabled: true,
        deactivationDelayMinutes: 10,
        keywordRemovalDelayMinutes: 10,
        maxDelayMinutes: 1440,
      },
    });

    controller = createController();
    await controller.initialize();
  });

  afterEach(() => {
    memoryStorage.uninstall();
  });

  it('10. Master protection remains active when disable request opens foreground attempt', async () => {
    const res = await controller.requestProtectionToggle(false);
    assert.equal(res.ok, true);
    assert.equal(res.appliedImmediately, false);
    assert.equal(res.pendingCreated, true);
    assert.equal(res.settings.protectionEnabled, true);
    assert.ok(res.foregroundAttempt);
    assert.equal(res.foregroundAttempt.actionType, 'disable_protection');
    assert.equal(res.foregroundAttempt.status, 'active');
    assert.equal(res.foregroundAttempt.verifiedElapsedMs, 0);
    assert.equal(res.foregroundAttempt.requiredDurationMs, 10 * 60_000);
  });

  it('11. Master protection remains active even if wall-clock time elapses without foreground dwell', async () => {
    await controller.requestProtectionToggle(false);
    advanceClock(30 * 60_000);
    const rec = await controller.reconcileDueActions();
    assert.equal(rec.settings.protectionEnabled, true);
  });

  it('12. Master protection disables only after full uninterrupted foreground dwell finishes', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const res = await runUninterruptedHeartbeats(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      10 * 60_000
    );
    assert.equal(res.settings.protectionEnabled, false);
    assert.equal(res.state.attempt?.status, 'completed');
    assert.ok(res.completedNotifications.length >= 1);
  });

  it('13. Cancelled disable attempt preserves protection even after time elapses', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const attemptId = req.foregroundAttempt.attemptId;

    await runUninterruptedHeartbeats(
      attemptId,
      req.foregroundAttempt.tabId,
      2 * 60_000
    );
    const cancelRes = await controller.cancelPendingAction(attemptId);
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.foregroundAttempt?.status, 'cancelled');

    advanceClock(20 * 60_000);
    const snap = await controller.getSnapshot();
    assert.equal(snap.settings.protectionEnabled, true);
  });

  it('14. Duplicate disable requests while active foreground lock tab is open reuse and focus it', async () => {
    const first = await controller.requestProtectionToggle(false);
    advanceClock(30_000);
    const second = await controller.requestProtectionToggle(false);

    assert.equal(first.pendingCreated, true);
    assert.equal(second.ok, true);
    assert.equal(second.pendingCreated, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.foregroundAttempt?.attemptId, first.foregroundAttempt?.attemptId);
  });

  it('15. Custom keyword remains active while removal foreground lock is active', async () => {
    const addRes = await keywordRepository.add('custom trigger phrase', 'General', true);
    const kw = addRes.keywords[0];
    assert.ok(kw);

    const removeReq = await controller.requestRemoveCustomKeyword(kw.id);
    assert.equal(removeReq.ok, true);
    assert.equal(removeReq.pendingCreated, true);
    assert.equal(removeReq.keywords.length, 1);
    assert.equal(removeReq.keywords[0]?.enabled, true);

    const engine = new TextSafetyEngine(removeReq.keywords);
    assert.ok(
      engine.analyzeText('test custom trigger phrase here', 'page_content').length >= 1
    );
  });

  it('16. Custom keyword removal occurs only after full uninterrupted foreground dwell', async () => {
    const addRes = await keywordRepository.add('delayed delete phrase', 'General', true);
    const kw = addRes.keywords[0];
    assert.ok(kw);

    const req = await controller.requestRemoveCustomKeyword(kw.id);
    assert.ok(req.foregroundAttempt);

    const mid = await runUninterruptedHeartbeats(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      5 * 60_000
    );
    assert.equal(mid.keywords.length, 1);

    const done = await runUninterruptedHeartbeats(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      5 * 60_000
    );
    assert.equal(done.keywords.length, 0);
    assert.equal(done.state.attempt?.status, 'completed');
  });

  it('17. Cancelled custom keyword removal preserves the keyword', async () => {
    const addRes = await keywordRepository.add('keep this rule', 'General', true);
    const kw = addRes.keywords[0];
    assert.ok(kw);

    const req = await controller.requestRemoveCustomKeyword(kw.id);
    assert.ok(req.foregroundAttempt);
    await controller.cancelPendingAction(req.foregroundAttempt.attemptId);

    advanceClock(30 * 60_000);
    const snap = await controller.getSnapshot();
    assert.equal(snap.keywords.length, 1);
    assert.equal(snap.keywords[0]?.phrase, 'keep this rule');
  });

  it('18. Keyword disable & weakening edits require foreground dwell, broadening applies immediately, and active removal blocks edits', async () => {
    const addRes = await keywordRepository.add('very bad custom phrase', 'General', true);
    const entry = addRes.keywords[0];
    assert.ok(entry);

    const broadenClassification = classifyKeywordPatch(entry, {
      phrase: 'bad custom phrase',
    });
    assert.equal(broadenClassification.kind, 'immediate');
    const broadenRes = await controller.requestUpdateCustomKeyword(entry.id, {
      phrase: 'bad custom phrase',
    });
    assert.equal(broadenRes.appliedImmediately, true);
    assert.equal(broadenRes.keywords[0]?.phrase, 'bad custom phrase');

    const weakenRes = await controller.requestUpdateCustomKeyword(entry.id, {
      phrase: 'narrower bad custom phrase',
    });
    assert.equal(weakenRes.appliedImmediately, false);
    assert.equal(weakenRes.pendingCreated, true);
    assert.equal(weakenRes.foregroundAttempt?.actionType, 'weaken_custom_keyword');
    assert.equal(weakenRes.keywords[0]?.phrase, 'bad custom phrase');

    const disableRes = await controller.requestUpdateCustomKeyword(entry.id, {
      enabled: false,
    });
    assert.equal(disableRes.appliedImmediately, false);
    assert.equal(disableRes.foregroundAttempt?.actionType, 'disable_custom_keyword');
    assert.equal(disableRes.keywords[0]?.enabled, true);

    const removeRes = await controller.requestRemoveCustomKeyword(entry.id);
    assert.equal(removeRes.pendingCreated, true);
    const blockedEdit = await controller.requestUpdateCustomKeyword(entry.id, {
      category: 'Other',
    });
    assert.equal(blockedEdit.ok, false);
  });

  it('19. Delay reduction and lock-disable require full foreground dwell under current policy, and 0 delay is prohibited', async () => {
    const current = (await settingsRepository.getSettings()).protectionLock;

    const zeroCheck = validateProposedDelayPolicy(
      { deactivationDelayMinutes: 0 },
      current,
      true
    );
    assert.equal(zeroCheck.ok, false);

    assert.equal(
      isDelayPolicyWeakening(current, { ...current, deactivationDelayMinutes: 1 }),
      true
    );
    const reduceRes = await controller.requestUpdateDelayPolicy({
      deactivationDelayMinutes: 1,
      keywordRemovalDelayMinutes: 1,
      enabled: false,
    });
    assert.equal(reduceRes.ok, true);
    assert.equal(reduceRes.appliedImmediately, false);
    assert.equal(reduceRes.pendingCreated, true);
    assert.equal(reduceRes.foregroundAttempt?.actionType, 'change_delay_policy');
    assert.equal(reduceRes.foregroundAttempt?.requiredDurationMs, 10 * 60_000);
    assert.equal(reduceRes.settings.protectionLock.enabled, true);
    assert.equal(reduceRes.settings.protectionLock.deactivationDelayMinutes, 10);

    const done = await runUninterruptedHeartbeats(
      reduceRes.foregroundAttempt!.attemptId,
      reduceRes.foregroundAttempt!.tabId,
      10 * 60_000
    );
    assert.equal(done.settings.protectionLock.enabled, false);
    assert.equal(done.settings.protectionLock.deactivationDelayMinutes, 1);
  });

  it('20. Delay increase applies immediately and preserves existing active foreground deactivation attempt', async () => {
    const pendingDisable = await controller.requestProtectionToggle(false);
    assert.ok(pendingDisable.foregroundAttempt);
    const originalAttemptId = pendingDisable.foregroundAttempt.attemptId;

    advanceClock(15_000);
    const increaseRes = await controller.requestUpdateDelayPolicy({
      deactivationDelayMinutes: 30,
      keywordRemovalDelayMinutes: 30,
    });
    assert.equal(increaseRes.ok, true);
    assert.equal(increaseRes.appliedImmediately, true);
    assert.equal(increaseRes.settings.protectionLock.deactivationDelayMinutes, 30);
    assert.equal(increaseRes.foregroundAttempt?.attemptId, originalAttemptId);
    assert.equal(increaseRes.foregroundAttempt?.status, 'active');
  });

  it('21. Browser startup / session restart invalidates unfinished foreground attempt and keeps protection enabled', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    await runUninterruptedHeartbeats(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      3 * 60_000
    );

    // Simulate closing browser (session storage cleared) and restarting past delay.
    advanceClock(15 * 60_000);
    sessionAdapter.token = null;
    const freshController = createController();
    const bootRes = await freshController.initialize();
    assert.equal(bootRes.settings.protectionEnabled, true);
    assert.equal(bootRes.foregroundAttempt?.status, 'invalidated');
    assert.equal(bootRes.foregroundAttempt?.invalidationReason, 'browser_startup');
    assert.equal(bootRes.foregroundAttempt?.verifiedElapsedMs, 0);
  });

  it('22. ProtectionLockScheduler syncs Kafaah alarms without clearing unrelated alarms', async () => {
    const scheduler = new ProtectionLockScheduler(alarmAdapter);
    const syntheticAction = {
      id: 'pa_sync_test',
      type: 'disable_protection' as const,
      targetId: 'master_protection',
      createdAt: nowMs,
      dueAt: nowMs + 60_000,
      status: 'pending' as const,
    };
    const expectedAlarmName = getAlarmNameForAction(syntheticAction.id);
    alarmAdapter.alarms.set('unrelated_extension_alarm', {
      name: 'unrelated_extension_alarm',
      scheduledTime: nowMs + 999_999,
    });

    await scheduler.syncAlarms([syntheticAction], nowMs);

    assert.ok(alarmAdapter.alarms.has(expectedAlarmName));
    assert.ok(alarmAdapter.alarms.has('unrelated_extension_alarm'));
  });

  it('23. Alarm delivery cannot execute or weaken foreground lock actions', async () => {
    const req = await controller.requestProtectionToggle(false);
    assert.ok(req.foregroundAttempt);
    const alarmName = getAlarmNameForAction('legacy_alarm_id');

    advanceClock(20 * 60_000);
    const alarmRes = await controller.handleAlarmFired(alarmName);
    assert.ok(alarmRes);
    assert.equal(alarmRes.settings.protectionEnabled, true);
  });

  it('24. Repeated heartbeats after completion cannot apply an action twice (idempotent)', async () => {
    const addRes = await keywordRepository.add('idempotent target', 'General', true);
    const kw = addRes.keywords[0];
    assert.ok(kw);
    const req = await controller.requestRemoveCustomKeyword(kw.id);
    assert.ok(req.foregroundAttempt);

    await keywordRepository.add('untouched keyword', 'General', true);

    const firstDone = await runUninterruptedHeartbeats(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      10 * 60_000
    );
    assert.equal(firstDone.keywords.length, 1);
    assert.equal(firstDone.keywords[0]?.phrase, 'untouched keyword');
    assert.equal(firstDone.completedNotifications.length, 1);

    // Subsequent heartbeat on completed attempt must be a no-op.
    advanceClock(1000);
    const secondBeat = await controller.processHeartbeat({
      attemptId: req.foregroundAttempt.attemptId,
      senderTabId: req.foregroundAttempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(secondBeat.keywords.length, 1);
    assert.equal(secondBeat.completedNotifications.length, 0);
  });

  it('25. Simulated Firefox/Chrome startup always resets unfinished foreground lock attempts and preserves custom keywords', async () => {
    const addRes = await keywordRepository.add('restart persistence phrase', 'General', true);
    const kw = addRes.keywords[0];
    assert.ok(kw);
    const req = await controller.requestRemoveCustomKeyword(kw.id);
    assert.ok(req.foregroundAttempt);

    await runUninterruptedHeartbeats(
      req.foregroundAttempt.attemptId,
      req.foregroundAttempt.tabId,
      4 * 60_000
    );

    // Simulate full browser restart in Firefox MV2 (no storage.session)
    advanceClock(20 * 60_000);
    sessionAdapter.supported = false;
    const restartedController = createController();
    const bootRes = await restartedController.initialize();
    assert.equal(bootRes.keywords.length, 1);
    assert.equal(bootRes.keywords[0]?.phrase, 'restart persistence phrase');
    assert.equal(bootRes.foregroundAttempt?.status, 'invalidated');
    assert.equal(bootRes.foregroundAttempt?.verifiedElapsedMs, 0);
  });

  it('26. Extension update preserves legacy Phase 3 settings and initializes protectionLock defaults safely', async () => {
    const legacyPhase3Settings = {
      protectionEnabled: true,
      searchProtectionEnabled: true,
      pageProtectionEnabled: true,
      websiteProtectionEnabled: true,
      defaultBlockingMode: 'block_page',
      whitelist: ['quran.com'],
      intervention: DEFAULT_SETTINGS.intervention,
      diagnosticsEnabled: false,
      // Intentionally omit `protectionLock` to simulate pre-Phase-4 storage
    };
    memoryStorage.seed(STORAGE_KEYS.SETTINGS, legacyPhase3Settings);

    const migrated: ExtensionSettings = await settingsRepository.getSettings();
    assert.equal(migrated.protectionEnabled, true);
    assert.deepEqual(migrated.whitelist, ['quran.com']);
    assert.deepEqual(migrated.protectionLock, DEFAULT_PROTECTION_LOCK_SETTINGS);

    const validatedDirect = validateSettings(legacyPhase3Settings);
    assert.equal(validatedDirect.protectionLock.enabled, false);
    assert.equal(
      validatedDirect.protectionLock.deactivationDelayMinutes,
      DEFAULT_PROTECTION_LOCK_SETTINGS.deactivationDelayMinutes
    );
  });
});
