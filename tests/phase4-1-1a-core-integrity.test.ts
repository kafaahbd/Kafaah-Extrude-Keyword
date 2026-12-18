import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { NavigationController } from '../background/navigation-controller';
import {
  GO_BACK_URL_CHECK_MS,
  ProtectionCoordinator,
} from '../content/protection-coordinator';
import { PageScanner } from '../content/page-scanner';
import { ProtectionOverlay } from '../content/protection-overlay';
import { BlockDecisionEngine } from '../engine/block-decision-engine';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import {
  DEFAULT_PROTECTION_LOCK_SETTINGS,
  DEFAULT_SETTINGS,
  OVERLAY_HOST_ID,
  STORAGE_KEYS,
} from '../shared/constants';
import { DiagnosticRecorder } from '../shared/diagnostics';
import type { GoBackResponseData, MessageResponse } from '../shared/messages';
import type {
  DetectionResult,
  ExtensionSettings,
  KeywordEntry,
} from '../shared/types';
import { keywordRepository } from '../storage/keyword-repository';
import { settingsRepository } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

// ---------------------------------------------------------------------------
// Minimal Deterministic DOM + Clock + Storage Harnesses
// ---------------------------------------------------------------------------

class MockNode {
  nodeType: number;
  nodeValue: string | null = null;
  parentNode: MockNode | null = null;
  childNodes: MockNode[] = [];
  ownerDocument: MockDocument | null = null;

  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }

  get parentElement(): MockElement | null {
    return this.parentNode && this.parentNode.nodeType === 1
      ? (this.parentNode as MockElement)
      : null;
  }

  get isConnected(): boolean {
    let curr: MockNode | null = this;
    while (curr) {
      if (this.ownerDocument && curr === this.ownerDocument.documentElement) {
        return true;
      }
      if (curr instanceof MockShadowRoot && curr.host) {
        curr = curr.host;
        continue;
      }
      curr = curr.parentNode;
    }
    return false;
  }

  appendChild<T extends MockNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.propagateOwnerDocument(child, this.ownerDocument);
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: MockNode[]): void {
    for (const child of [...this.childNodes]) {
      this.removeChild(child);
    }
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  contains(other: MockNode | null): boolean {
    let curr: MockNode | null = other;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === 3) {
      return this.nodeValue ?? '';
    }
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    this.replaceChildren();
    if (value !== '') {
      const tn = new MockTextNode(value);
      tn.ownerDocument = this.ownerDocument;
      this.appendChild(tn);
    }
  }

  private propagateOwnerDocument(node: MockNode, doc: MockDocument | null): void {
    node.ownerDocument = doc;
    for (const child of node.childNodes) {
      this.propagateOwnerDocument(child, doc);
    }
  }
}

class MockTextNode extends MockNode {
  constructor(value: string) {
    super(3);
    this.nodeValue = value;
  }
}

class MockElement extends MockNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  disabled = false;
  isContentEditable = false;
  private _shadowRoot: MockShadowRoot | null = null;
  private listeners = new Map<string, Array<(e: unknown) => void>>();

  constructor(tagName: string) {
    super(1);
    this.tagName = tagName.toUpperCase();
  }

  get id(): string {
    return this.attributes.get('id') ?? '';
  }

  set id(val: string) {
    this.attributes.set('id', val);
  }

  get className(): string {
    return this.attributes.get('class') ?? '';
  }

  set className(val: string) {
    this.attributes.set('class', val);
  }

  get shadowRoot(): MockShadowRoot | null {
    return this._shadowRoot && this._shadowRoot.mode === 'open'
      ? this._shadowRoot
      : null;
  }

  attachShadow(init: { mode: 'open' | 'closed' }): MockShadowRoot {
    const sr = new MockShadowRoot(this, init.mode);
    sr.ownerDocument = this.ownerDocument;
    this._shadowRoot = sr;
    return sr;
  }

  __getInternalShadowRootForTest(): MockShadowRoot | null {
    return this._shadowRoot;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  set innerHTML(html: string) {
    this.replaceChildren();
    if (html && html.includes('kafaah-brand-mark')) {
      const span = new MockElement('span');
      span.className = 'kafaah-brand-mark';
      span.ownerDocument = this.ownerDocument;
      this.appendChild(span);
    }
  }

  addEventListener(type: string, cb: (e: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, cb: (e: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((fn) => fn !== cb)
    );
  }

  focus(_options?: { preventScroll?: boolean }): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  checkVisibility(): boolean {
    return (
      !this.hasAttribute('hidden') &&
      this.getAttribute('aria-hidden') !== 'true' &&
      this.style.display !== 'none'
    );
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const tags = new Set(
      selector
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );
    const visit = (node: MockNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          const el = child as MockElement;
          if (
            tags.has(el.tagName) ||
            (selector.startsWith('#') && el.id === selector.slice(1))
          ) {
            out.push(el);
          }
          visit(el);
        }
      }
    };
    visit(this);
    return out;
  }
}

class MockShadowRoot extends MockNode {
  mode: 'open' | 'closed';
  host: MockElement;

  constructor(host: MockElement, mode: 'open' | 'closed') {
    super(11);
    this.host = host;
    this.mode = mode;
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const tags = new Set(
      selector
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );
    const visit = (node: MockNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          const el = child as MockElement;
          if (tags.has(el.tagName)) {
            out.push(el);
          }
          visit(el);
        }
      }
    };
    visit(this);
    return out;
  }
}

class MockTreeWalker {
  root: MockNode;
  currentNode: MockNode;
  private acceptNode: (node: MockNode) => number;
  private whatToShow: number;

  constructor(
    root: MockNode,
    whatToShow: number,
    filter: { acceptNode: (node: MockNode) => number }
  ) {
    this.root = root;
    this.currentNode = root;
    this.whatToShow = whatToShow;
    this.acceptNode = filter.acceptNode;
  }

  nextNode(): MockNode | null {
    let curr: MockNode | null = this.currentNode;
    while (curr) {
      let next: MockNode | null = null;
      if (curr.childNodes.length > 0) {
        next = curr.childNodes[0]!;
      } else {
        while (curr && curr !== this.root) {
          const parent: MockNode | null = curr.parentNode;
          if (!parent) {
            curr = null;
            break;
          }
          const idx = parent.childNodes.indexOf(curr);
          if (idx !== -1 && idx + 1 < parent.childNodes.length) {
            next = parent.childNodes[idx + 1]!;
            break;
          }
          curr = parent;
        }
      }
      if (!next) return null;
      curr = next;
      const mask = curr.nodeType === 1 ? 1 : curr.nodeType === 3 ? 4 : 0;
      if ((this.whatToShow & mask) === 0) continue;
      const res = this.acceptNode(curr);
      if (res === 1) {
        this.currentNode = curr;
        return curr;
      }
    }
    return null;
  }
}

class MockDocument {
  readyState: 'loading' | 'interactive' | 'complete' = 'complete';
  visibilityState: 'visible' | 'hidden' = 'visible';
  title = '';
  documentElement: MockElement;
  body: MockElement;
  activeElement: MockElement | null = null;

  constructor() {
    this.documentElement = new MockElement('html');
    this.documentElement.ownerDocument = this;
    this.body = new MockElement('body');
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MockElement {
    const el = new MockElement(tag);
    el.ownerDocument = this;
    return el;
  }

  getElementById(id: string): MockElement | null {
    if (this.documentElement.id === id) return this.documentElement;
    return this.documentElement.querySelectorAll(`#${id}`)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  createTreeWalker(
    root: MockNode,
    whatToShow: number,
    filter: { acceptNode: (node: MockNode) => number }
  ): MockTreeWalker {
    return new MockTreeWalker(root, whatToShow, filter);
  }
}

class VirtualTimerController {
  private nextId = 1;
  private timers = new Map<number, { fn: () => void; ms: number }>();

  setTimeoutFn = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.timers.set(id, { fn, ms });
    return id;
  };

  clearTimeoutFn = (id: number): void => {
    this.timers.delete(id);
  };

  pendingCount(): number {
    return this.timers.size;
  }

  flushAll(): void {
    const entries = [...this.timers.entries()];
    this.timers.clear();
    for (const [, timer] of entries) {
      timer.fn();
    }
  }
}

class MemoryStorageHarness {
  store = new Map<string, unknown>();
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

  seed(key: string, value: unknown): void {
    this.store.set(key, structuredClone(value));
  }
}

function makeKeyword(
  id: string,
  phrase: string,
  overrides: Partial<KeywordEntry> = {}
): KeywordEntry {
  return {
    id,
    phrase,
    category: 'Custom',
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeSettings(
  overrides: Partial<ExtensionSettings> = {}
): ExtensionSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
    intervention: {
      ...DEFAULT_SETTINGS.intervention,
      ...(overrides.intervention ?? {}),
    },
    protectionLock: {
      ...DEFAULT_SETTINGS.protectionLock,
      ...(overrides.protectionLock ?? {}),
    },
  };
}

describe('Phase 4.1.1a: Core Protection Integrity', () => {
  let mockDoc: MockDocument;
  let origGlobals: Record<string, unknown>;

  beforeEach(() => {
    mockDoc = new MockDocument();
    const g = globalThis as Record<string, unknown>;
    origGlobals = {
      document: g.document,
      window: g.window,
      Node: g.Node,
      NodeFilter: g.NodeFilter,
      getComputedStyle: g.getComputedStyle,
    };

    g.document = mockDoc;
    g.window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      location: { href: 'https://example.com/initial' },
    };
    g.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
    g.NodeFilter = {
      SHOW_ELEMENT: 1,
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
      FILTER_SKIP: 3,
    };
    g.getComputedStyle = () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    });
  });

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    for (const [k, v] of Object.entries(origGlobals)) {
      if (v === undefined) {
        delete g[k];
      } else {
        g[k] = v;
      }
    }
  });

  function createCoordinatorHarness(options?: {
    initialUrl?: string;
    historyLength?: number;
    goBackHandler?: () => Promise<MessageResponse<GoBackResponseData> | null>;
  }) {
    let liveUrl = options?.initialUrl ?? 'https://example.com/bad-page';
    const safetyEngine = new TextSafetyEngine([]);
    const decisionEngine = new BlockDecisionEngine();
    const pageScanner = new PageScanner(safetyEngine);
    const overlay = new ProtectionOverlay();
    const timers = new VirtualTimerController();
    const searchEnabledHistory: boolean[] = [];

    const coordinator = new ProtectionCoordinator({
      safetyEngine,
      decisionEngine,
      pageScanner,
      overlay,
      getInitialUrl: () => liveUrl,
      getLiveUrl: () => liveUrl,
      getHistoryLength: () => options?.historyLength ?? 3,
      isContextValid: () => true,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      onSyncSearchMonitor: (enabled) => {
        searchEnabledHistory.push(enabled);
      },
      onNotifyDomReady: () => {},
      onSendGoBack: async () => {
        if (options?.goBackHandler) {
          return options.goBackHandler();
        }
        return {
          ok: true,
          data: { navigated: true, fallbackAction: 'none', reason: 'history_back' },
        };
      },
      onReportDetection: async () => ({ ok: true, data: undefined }),
      onFetchVisualReminder: async () => null,
      onTriggerAudio: async () => null,
      onPlaySound: async () => ({
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: false,
        soundType: 'none',
        reason: 'disabled',
      }),
      onStopSound: async () => {},
      onOpenSettings: () => {},
    });

    return {
      coordinator,
      safetyEngine,
      decisionEngine,
      pageScanner,
      overlay,
      timers,
      searchEnabledHistory,
      setLiveUrl: (nextUrl: string) => {
        liveUrl = nextUrl;
      },
    };
  }

  // -------------------------------------------------------------------------
  // 1. SPA & Go Back Async Race Tests
  // -------------------------------------------------------------------------

  it('1. Does not block clean destination page when SPA navigation completes before async go_back resolves', async () => {
    let resolveGoBack!: (val: MessageResponse<GoBackResponseData>) => void;
    const goBackDeferred = new Promise<MessageResponse<GoBackResponseData>>((resolve) => {
      resolveGoBack = resolve;
    });

    const h = createCoordinatorHarness({
      initialUrl: 'https://example.com/search?q=bad',
      goBackHandler: () => goBackDeferred,
    });
    const kw = makeKeyword('kw_1', 'bad phrase');
    h.coordinator.initializeState(
      makeSettings({ defaultBlockingMode: 'go_back' }),
      [kw]
    );

    const det = h.safetyEngine.detectFirst('bad phrase', 'page_content')!;
    const pendingDetection = h.coordinator.handleDetection(det);

    // Transition cover mounted during go_back IPC
    assert.equal(h.overlay.isActive(), true);
    assert.equal(h.overlay.isTransitionCoverActive(), true);
    assert.equal(h.searchEnabledHistory.at(-1), false);

    // SPA navigates to a clean destination page BEFORE go_back resolves
    h.setLiveUrl('https://example.com/clean-page');
    h.coordinator.handleUrlChange('https://example.com/clean-page');
    assert.equal(h.overlay.isActive(), false);
    assert.equal(h.searchEnabledHistory.at(-1), true);

    // Even if go_back IPC returns failure late, clean destination remains unblocked
    resolveGoBack({
      ok: true,
      data: { navigated: false, fallbackAction: 'block_page', reason: 'tab_moved' },
    });
    await pendingDetection;

    assert.equal(h.overlay.isActive(), false);
    assert.equal(h.decisionEngine.isDocumentBlocked('https://example.com/clean-page'), false);
    assert.equal(h.timers.pendingCount(), 0);
  });

  it('2. Cancels and ignores goBackFallbackTimer after SPA URL change even if timer callback runs', async () => {
    const h = createCoordinatorHarness({
      initialUrl: 'https://example.com/blocked-route',
      goBackHandler: async () => ({
        ok: true,
        data: { navigated: true, fallbackAction: 'none', reason: 'history_back' },
      }),
    });
    const kw = makeKeyword('kw_1', 'trigger word');
    h.coordinator.initializeState(
      makeSettings({ defaultBlockingMode: 'go_back' }),
      [kw]
    );

    const det = h.safetyEngine.detectFirst('trigger word', 'page_content')!;
    await h.coordinator.handleDetection(det);
    assert.equal(h.timers.pendingCount(), 1);

    // Navigate away BEFORE 450ms fallback timer expires (and verify live URL changed too)
    h.setLiveUrl('https://example.com/safe-route');
    h.coordinator.handleUrlChange('https://example.com/safe-route');
    assert.equal(h.timers.pendingCount(), 0);
    h.timers.flushAll();
    assert.equal(h.overlay.isActive(), false);
    assert.ok(GO_BACK_URL_CHECK_MS > 0);
  });

  it('3. Rejects stale go_back completion after same-URL SPA route transition increments generation', async () => {
    let resolveGoBack!: (val: MessageResponse<GoBackResponseData>) => void;
    const h = createCoordinatorHarness({
      initialUrl: 'https://example.com/app',
      goBackHandler: () =>
        new Promise((resolve) => {
          resolveGoBack = resolve;
        }),
    });
    const kw = makeKeyword('kw_1', 'spa trigger');
    h.coordinator.initializeState(
      makeSettings({ defaultBlockingMode: 'go_back' }),
      [kw]
    );

    const genBefore = h.coordinator.getNavigationGeneration();
    const det = h.safetyEngine.detectFirst('spa trigger', 'search_submit')!;
    const pending = h.coordinator.handleDetection(det);
    assert.equal(h.overlay.isTransitionCoverActive(), true);

    // Same-URL route transition occurs (URL identical, route state replaced)
    h.coordinator.handleSameUrlRouteTransition();
    assert.equal(h.coordinator.getNavigationGeneration(), genBefore + 1);
    assert.equal(h.overlay.isActive(), false);

    resolveGoBack({
      ok: true,
      data: { navigated: false, fallbackAction: 'block_page', reason: 'failed' },
    });
    await pending;

    assert.equal(h.overlay.isActive(), false);
  });

  it('4. Aborts in-flight go_back block if protection is disabled, domain whitelisted, or source disabled mid-await', async () => {
    // (a) Protection turned off during go_back
    let resolve1!: (val: MessageResponse<GoBackResponseData>) => void;
    const h1 = createCoordinatorHarness({
      initialUrl: 'https://example.com/p1',
      goBackHandler: () => new Promise((r) => { resolve1 = r; }),
    });
    const kw = makeKeyword('kw_1', 'blocked phrase');
    h1.coordinator.initializeState(
      makeSettings({ defaultBlockingMode: 'go_back' }),
      [kw]
    );
    const p1 = h1.coordinator.handleDetection(
      h1.safetyEngine.detectFirst('blocked phrase', 'page_content')!
    );
    h1.coordinator.updateConfiguration(
      makeSettings({ defaultBlockingMode: 'go_back', protectionEnabled: false }),
      [kw],
      { coreChanged: true }
    );
    resolve1({ ok: false, error: 'timeout' });
    await p1;
    assert.equal(h1.overlay.isActive(), false);

    // (b) Whitelisted during go_back
    let resolve2!: (val: MessageResponse<GoBackResponseData>) => void;
    const h2 = createCoordinatorHarness({
      initialUrl: 'https://safe.example.com/p2',
      goBackHandler: () => new Promise((r) => { resolve2 = r; }),
    });
    h2.coordinator.initializeState(
      makeSettings({ defaultBlockingMode: 'go_back' }),
      [kw]
    );
    const p2 = h2.coordinator.handleDetection(
      h2.safetyEngine.detectFirst('blocked phrase', 'page_content')!
    );
    h2.coordinator.updateConfiguration(
      makeSettings({ defaultBlockingMode: 'go_back', whitelist: ['example.com'] }),
      [kw],
      { coreChanged: true }
    );
    resolve2({ ok: false, error: 'timeout' });
    await p2;
    assert.equal(h2.overlay.isActive(), false);

    // (c) Search protection disabled while search go_back is in flight
    let resolve3!: (val: MessageResponse<GoBackResponseData>) => void;
    const h3 = createCoordinatorHarness({
      initialUrl: 'https://example.com/search',
      goBackHandler: () => new Promise((r) => { resolve3 = r; }),
    });
    h3.coordinator.initializeState(
      makeSettings({ defaultBlockingMode: 'go_back', searchProtectionEnabled: true }),
      [kw]
    );
    const p3 = h3.coordinator.handleDetection(
      h3.safetyEngine.detectFirst('blocked phrase', 'search_submit')!
    );
    h3.coordinator.updateConfiguration(
      makeSettings({ defaultBlockingMode: 'go_back', searchProtectionEnabled: false }),
      [kw],
      { coreChanged: true }
    );
    resolve3({ ok: false, error: 'timeout' });
    await p3;
    assert.equal(h3.overlay.isActive(), false);
  });

  // -------------------------------------------------------------------------
  // 2. Strict Match Validation in BlockDecisionEngine
  // -------------------------------------------------------------------------

  it('5. BlockDecisionEngine rejects deleted/disabled/edited custom rules, invalid built-in rules, and stale generations', () => {
    const decisionEngine = new BlockDecisionEngine();
    const safetyEngine = new TextSafetyEngine([makeKeyword('kw_custom_1', 'forbidden text')]);
    const settings = makeSettings();

    const validCustom = safetyEngine.detectFirst('forbidden text', 'page_content')!;
    assert.ok(validCustom);

    // Missing custom entry (deleted) -> rejected
    const deletedRes = decisionEngine.evaluate({
      detection: validCustom,
      settings,
      keywordEntry: undefined,
      documentKey: 'https://example.com/1',
    });
    assert.equal(deletedRes.shouldBlock, false);
    assert.equal(deletedRes.reason, 'keyword_missing_or_disabled');

    // Disabled custom entry -> rejected
    const disabledRes = decisionEngine.evaluate({
      detection: validCustom,
      settings,
      keywordEntry: makeKeyword('kw_custom_1', 'forbidden text', { enabled: false }),
      documentKey: 'https://example.com/2',
    });
    assert.equal(disabledRes.shouldBlock, false);
    assert.equal(disabledRes.reason, 'keyword_disabled');

    // Edited custom entry whose phrase no longer corresponds -> rejected
    const editedRes = decisionEngine.evaluate({
      detection: validCustom,
      settings,
      keywordEntry: makeKeyword('kw_custom_1', 'different phrase', { enabled: true }),
      documentKey: 'https://example.com/3',
    });
    assert.equal(editedRes.shouldBlock, false);
    assert.equal(editedRes.reason, 'no_valid_current_match');

    // Unrecognized ruleSource or missing matchedPhrase -> rejected
    const noSourceRes = decisionEngine.evaluate({
      detection: { ...validCustom, ruleSource: undefined },
      settings,
      keywordEntry: makeKeyword('kw_custom_1', 'forbidden text'),
      documentKey: 'https://example.com/4',
    });
    assert.equal(noSourceRes.shouldBlock, false);

    // Invalid built-in ID or mismatched phrase -> rejected
    const fakeBuiltIn = safetyEngine.detectFirst('hogtied girl', 'page_content')!;
    assert.equal(fakeBuiltIn.ruleSource, 'built_in');
    const invalidBuiltInRes = decisionEngine.evaluate({
      detection: { ...fakeBuiltIn, matchedKeywordId: 'builtin:non_existent_rule' },
      settings,
      keywordEntry: undefined,
      documentKey: 'https://example.com/5',
    });
    assert.equal(invalidBuiltInRes.shouldBlock, false);
    assert.equal(invalidBuiltInRes.reason, 'no_valid_current_match');

    // Stale document generation -> rejected
    const staleGenRes = decisionEngine.evaluate({
      detection: { ...validCustom, documentGeneration: 1 },
      settings,
      keywordEntry: makeKeyword('kw_custom_1', 'forbidden text'),
      documentKey: 'https://example.com/6',
      documentGeneration: 1,
      currentGeneration: 2,
    });
    assert.equal(staleGenRes.shouldBlock, false);
    assert.equal(staleGenRes.reason, 'stale_document_generation');

    // Valid custom and built-in rules succeed
    const okCustom = decisionEngine.evaluate({
      detection: { ...validCustom, documentGeneration: 2 },
      settings,
      keywordEntry: makeKeyword('kw_custom_1', 'forbidden text'),
      documentKey: 'https://example.com/7',
      currentGeneration: 2,
    });
    assert.equal(okCustom.shouldBlock, true);

    const okBuiltIn = decisionEngine.evaluate({
      detection: { ...fakeBuiltIn, documentGeneration: 2 },
      settings,
      keywordEntry: undefined,
      documentKey: 'https://example.com/8',
      currentGeneration: 2,
    });
    assert.equal(okBuiltIn.shouldBlock, true);
  });

  // -------------------------------------------------------------------------
  // 3. Stale Overlay Clearing vs Remaining-Rule Replacement on Rule Changes
  // -------------------------------------------------------------------------

  it('6. Removes stale overlay when triggering custom keyword is deleted or disabled and no other rule matches', async () => {
    const h = createCoordinatorHarness({ initialUrl: 'https://example.com/article' });
    const kw = makeKeyword('kw_del', 'custom remove target');
    const p = mockDoc.createElement('p');
    p.textContent = 'This paragraph has custom remove target inside it.';
    mockDoc.body.appendChild(p);

    h.coordinator.initializeState(makeSettings(), [kw]);
    const det = h.pageScanner.scanDocument()!;
    await h.coordinator.handleDetection(det);
    assert.equal(h.overlay.isActive(), true);

    // Disable the custom keyword -> overlay clears cleanly
    h.coordinator.updateConfiguration(
      makeSettings(),
      [{ ...kw, enabled: false }],
      { coreChanged: true }
    );
    assert.equal(h.overlay.isActive(), false);
    assert.equal(h.decisionEngine.isDocumentBlocked('https://example.com/article'), false);
    assert.equal(h.searchEnabledHistory.at(-1), true);

    // Re-enable and re-block, then delete the keyword completely -> overlay clears cleanly
    h.coordinator.updateConfiguration(makeSettings(), [kw], { coreChanged: true });
    await h.coordinator.handleDetection(h.pageScanner.scanDocument()!);
    assert.equal(h.overlay.isActive(), true);

    h.coordinator.updateConfiguration(makeSettings(), [], { coreChanged: true });
    assert.equal(h.overlay.isActive(), false);
  });

  it('7. Keeps overlay mounted and updates in-place when triggering rule is removed while another valid rule still matches', async () => {
    const h = createCoordinatorHarness({ initialUrl: 'https://example.com/overlap' });
    const kw1 = makeKeyword('kw_1', 'first custom block');
    const kw2 = makeKeyword('kw_2', 'second active block');

    const p = mockDoc.createElement('p');
    p.textContent = 'Page contains first custom block and also second active block.';
    mockDoc.body.appendChild(p);

    h.coordinator.initializeState(makeSettings(), [kw1, kw2]);
    const firstDet = h.safetyEngine.detectFirst('first custom block', 'page_content')!;
    await h.coordinator.handleDetection(firstDet);
    assert.equal(h.overlay.isActive(), true);
    assert.equal(h.overlay.getActiveDetection()?.matchedKeywordId, 'kw_1');

    // Delete kw_1 while kw_2 still matches on page -> overlay MUST remain active and update to kw_2!
    h.coordinator.updateConfiguration(makeSettings(), [kw2], { coreChanged: true });
    assert.equal(h.overlay.isActive(), true);
    assert.equal(h.overlay.getActiveDetection()?.matchedKeywordId, 'kw_2');

    const host = mockDoc.getElementById(OVERLAY_HOST_ID)!;
    const shadow = host.__getInternalShadowRootForTest()!;
    assert.ok(shadow.textContent.includes('second active block'));
    assert.equal(shadow.textContent.includes('first custom block'), false);

    // Delete an unrelated keyword kw_unused when overlay is blocked by kw_2 -> overlay unaffected
    const kwUnused = makeKeyword('kw_unused', 'not on page');
    h.coordinator.updateConfiguration(makeSettings(), [kw2, kwUnused], { coreChanged: true });
    h.coordinator.updateConfiguration(makeSettings(), [kw2], { coreChanged: true });
    assert.equal(h.overlay.isActive(), true);
    assert.equal(h.overlay.getActiveDetection()?.matchedKeywordId, 'kw_2');
  });

  // -------------------------------------------------------------------------
  // 4. Matched Phrase Display, Escaping & Attribution
  // -------------------------------------------------------------------------

  it('8. Displays actual built-in and custom matched phrases, accurate sources, plain-text escaping, and truncates long phrases', () => {
    const engine = new TextSafetyEngine([
      makeKeyword('kw_script', '<script>alert(1)</script> hazard', {
        category: 'Safety Test',
      }),
      makeKeyword(
        'kw_long',
        'word '.repeat(40).trim(),
        { category: 'Long Category' }
      ),
    ]);

    const overlay = new ProtectionOverlay();
    const callbacks = {
      onGoBack: async () => ({ navigated: false, reason: 'none' }),
      onOpenSettings: () => {},
    };

    // (a) Built-in detection
    const builtInDet = engine.detectFirst('searching hogtied girl', 'search_submit')!;
    assert.equal(builtInDet.ruleSource, 'built_in');
    assert.equal(builtInDet.matchedKeyword, 'hogtied girl');
    assert.equal(builtInDet.matchedPhrase, 'hogtied girl');
    assert.equal(builtInDet.matchedText, '');

    overlay.show(builtInDet, callbacks);
    let shadow = mockDoc.getElementById(OVERLAY_HOST_ID)!.__getInternalShadowRootForTest()!;
    assert.ok(shadow.textContent.includes('Matched phrase'));
    assert.ok(shadow.textContent.includes('hogtied girl'));
    assert.ok(shadow.textContent.includes('Built-in Adult Protection'));
    assert.ok(shadow.textContent.includes('Search submission'));
    assert.equal(shadow.textContent.includes('[built-in rule]'), false);
    assert.equal(shadow.textContent.includes('local protection list'), false);

    // Diagnostics never records matched phrase strings
    const diag = new DiagnosticRecorder();
    diag.setEnabled(true);
    diag.record('match_found', {
      source: builtInDet.detectionSource,
      matchRule: builtInDet.matchRule,
    });
    assert.equal(diag.exportJson().includes('hogtied'), false);
    overlay.remove();

    // (b) Custom rule containing <script> tag renders strictly as plain text (zero <script> elements)
    const scriptDet = engine.detectFirst(
      'page text with <script>alert(1)</script> hazard inside',
      'page_content'
    )!;
    assert.ok(scriptDet);
    overlay.show(scriptDet, callbacks);
    shadow = mockDoc.getElementById(OVERLAY_HOST_ID)!.__getInternalShadowRootForTest()!;
    assert.equal(shadow.querySelectorAll('script').length, 0);
    assert.ok(shadow.textContent.includes('<script>alert(1)</script> hazard'));
    assert.ok(shadow.textContent.includes('My Custom Keywords'));
    assert.ok(shadow.textContent.includes('Webpage content'));
    assert.ok(shadow.textContent.includes('Safety Test'));
    overlay.remove();

    // (c) Overly long phrase is safely truncated in display
    const longText = 'word '.repeat(40).trim();
    const longDet = engine.detectFirst(longText, 'page_content')!;
    assert.ok(longDet);
    overlay.show(longDet, callbacks);
    shadow = mockDoc.getElementById(OVERLAY_HOST_ID)!.__getInternalShadowRootForTest()!;
    assert.ok(shadow.textContent.includes('...'));
    overlay.remove();
  });

  // -------------------------------------------------------------------------
  // 5. Protection Lock Defaults & Migration Tests
  // -------------------------------------------------------------------------

  it('9. Sets Master Protection ON, Protection Lock OFF with 1m preset by default, and migrates legacy defaults safely & idempotently', async () => {
    const memoryStorage = new MemoryStorageHarness();
    memoryStorage.install();
    try {
      // (a) Fresh install defaults
      const fresh = await settingsRepository.ensureInitialized();
      assert.equal(fresh.protectionEnabled, true);
      assert.equal(fresh.protectionLock.enabled, false);
      assert.equal(fresh.protectionLock.deactivationDelayMinutes, 1);
      assert.equal(fresh.protectionLock.keywordRemovalDelayMinutes, 1);
      assert.equal(fresh.protectionLock.maxDelayMinutes, 1440);
      assert.deepEqual(fresh.protectionLock, DEFAULT_PROTECTION_LOCK_SETTINGS);

      // (b) Inherited uncustomized v0.3.0 automatic default -> migrated to OFF + 1m once
      memoryStorage.store.clear();
      memoryStorage.seed(STORAGE_KEYS.SETTINGS, {
        ...DEFAULT_SETTINGS,
        protectionEnabled: true,
        whitelist: ['docs.example.com'],
        protectionLock: {
          enabled: true,
          deactivationDelayMinutes: 15,
          keywordRemovalDelayMinutes: 15,
          maxDelayMinutes: 1440,
        },
      });

      const migratedV030 = await settingsRepository.ensureInitialized();
      assert.equal(migratedV030.protectionEnabled, true);
      assert.deepEqual(migratedV030.whitelist, ['docs.example.com']);
      assert.equal(migratedV030.protectionLock.enabled, false);
      assert.equal(migratedV030.protectionLock.deactivationDelayMinutes, 1);
      assert.equal(migratedV030.protectionLock.keywordRemovalDelayMinutes, 1);

      // (c) Re-enabling explicitly (even with 15/15) must NEVER be reset by repeated startup/migration calls (idempotent)
      await settingsRepository.updateSettings({
        protectionLock: {
          enabled: true,
          deactivationDelayMinutes: 15,
          keywordRemovalDelayMinutes: 15,
          maxDelayMinutes: 1440,
        },
      });
      const afterOptIn = await settingsRepository.ensureInitialized();
      assert.equal(afterOptIn.protectionLock.enabled, true);
      assert.equal(afterOptIn.protectionLock.deactivationDelayMinutes, 15);

      // (d) Customized pre-upgrade v0.3.0 delays are preserved untouched
      memoryStorage.store.clear();
      memoryStorage.seed(STORAGE_KEYS.SETTINGS, {
        ...DEFAULT_SETTINGS,
        protectionEnabled: true,
        protectionLock: {
          enabled: true,
          deactivationDelayMinutes: 30,
          keywordRemovalDelayMinutes: 60,
          maxDelayMinutes: 1440,
        },
      });

      const preservedCustom = await settingsRepository.ensureInitialized();
      assert.equal(preservedCustom.protectionLock.enabled, true);
      assert.equal(preservedCustom.protectionLock.deactivationDelayMinutes, 30);
      assert.equal(preservedCustom.protectionLock.keywordRemovalDelayMinutes, 60);
    } finally {
      memoryStorage.uninstall();
    }
  });

  // -------------------------------------------------------------------------
  // 6. NavigationController per-generation cooldown tracking
  // -------------------------------------------------------------------------

  it('10. NavigationController prevents duplicate go_back loops within same generation but allows fresh generation navigation', async () => {
    const controller = new NavigationController();
    // Without browser runtime, tab navigation returns unavailable, but cooldown still evaluates deterministically.
    const first = await controller.handleGoBackRequest(42, 'https://example.com/page', 1);
    assert.notEqual(first.reason, 'navigation_loop_prevented');

    const secondSameGen = await controller.handleGoBackRequest(42, 'https://example.com/page', 1);
    assert.equal(secondSameGen.navigated, false);
    assert.equal(secondSameGen.reason, 'navigation_loop_prevented');

    const thirdNextGen = await controller.handleGoBackRequest(42, 'https://example.com/page', 2);
    assert.notEqual(thirdNextGen.reason, 'navigation_loop_prevented');
  });

  // -------------------------------------------------------------------------
  // 7. KeywordRepository keeps exports clean of built-in rules
  // -------------------------------------------------------------------------

  it('11. Keyword exports remain strictly custom rules without leaking built-in phrases', async () => {
    const memoryStorage = new MemoryStorageHarness();
    memoryStorage.install();
    try {
      await keywordRepository.ensureInitialized();
      await keywordRepository.add('custom export phrase', 'General', true);
      const exported = await keywordRepository.exportDatabase();
      assert.equal(exported.keywords.length, 1);
      assert.equal(exported.keywords[0]?.phrase, 'custom export phrase');
      assert.equal(JSON.stringify(exported).includes('hogtied'), false);
    } finally {
      memoryStorage.uninstall();
    }
  });
});
