import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { DomMonitor } from '../content/dom-monitor';
import { PageScanner } from '../content/page-scanner';
import { ProtectionOverlay } from '../content/protection-overlay';
import { SearchMonitor } from '../content/search-monitor';
import {
  extractVisibleTextChunks,
  isElementVisible,
  resolveNearestBlockContainer,
} from '../content/text-extractor';
import { BlockDecisionEngine } from '../engine/block-decision-engine';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import { InterventionController } from '../intervention/intervention-controller';
import { soundAlertService } from '../intervention/audio/sound-alert-service';
import { visualReminderService } from '../intervention/visual/visual-reminder-service';
import { DEFAULT_SETTINGS, OVERLAY_HOST_ID } from '../shared/constants';
import { DiagnosticRecorder } from '../shared/diagnostics';
import type { DetectionResult, ExtensionSettings, KeywordEntry } from '../shared/types';
import { settingsRepository, validateSettings } from '../storage/settings-repository';

// ---------------------------------------------------------------------------
// Minimal deterministic DOM, TreeWalker, MutationObserver, Event, Timer Mock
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

  getRootNode(): MockNode {
    let curr: MockNode = this;
    while (curr.parentNode) {
      curr = curr.parentNode;
    }
    return curr;
  }

  appendChild<T extends MockNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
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
      if (curr === this) {
        return true;
      }
      curr = curr.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === 3) {
      return this.nodeValue ?? '';
    }
    return this.childNodes.map((child) => child.textContent).join('');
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
  isContentEditable = false;
  checkVisibilityOverride: (() => boolean) | null = null;
  computedStyleOverride: Partial<Record<string, string>> | null = null;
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
    if (this._shadowRoot && this._shadowRoot.mode === 'open') {
      return this._shadowRoot;
    }
    return null;
  }

  attachShadow(init: { mode: 'open' | 'closed' }): MockShadowRoot {
    const sr = new MockShadowRoot(this, init.mode);
    sr.ownerDocument = this.ownerDocument;
    this._shadowRoot = sr;
    return sr;
  }

  /**
   * Test-only helper to inspect closed shadow roots in assertions.
   */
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
    if (!html) {
      this.replaceChildren();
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

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  checkVisibility(options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }): boolean {
    if (this.checkVisibilityOverride) {
      return this.checkVisibilityOverride();
    }
    if (this.hasAttribute('hidden') || this.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (this.style.display === 'none' || this.style.display === 'contents') {
      return false;
    }
    if (options?.checkVisibilityCSS && this.style.visibility === 'hidden') {
      return false;
    }
    if (options?.checkOpacity && this.style.opacity === '0') {
      return false;
    }
    return true;
  }

  closest(selector: string): MockElement | null {
    let curr: MockElement | null = this;
    while (curr) {
      if (matchesSelectorList(curr, selector)) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const visit = (node: MockNode): void => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          const el = child as MockElement;
          if (matchesSelectorList(el, selector)) {
            results.push(el);
          }
          visit(el);
        }
      }
    };
    visit(this);
    return results;
  }
}

class MockHtmlElement extends MockElement {}

class MockInputElement extends MockHtmlElement {
  value = '';
  form: MockFormElement | null = null;

  constructor() {
    super('input');
  }

  get type(): string {
    return this.getAttribute('type') ?? 'text';
  }

  set type(val: string) {
    this.setAttribute('type', val);
  }

  get name(): string {
    return this.getAttribute('name') ?? '';
  }

  set name(val: string) {
    this.setAttribute('name', val);
  }
}

class MockTextAreaElement extends MockHtmlElement {
  value = '';

  constructor() {
    super('textarea');
  }
}

class MockFormElement extends MockHtmlElement {
  action = '';

  constructor() {
    super('form');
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
    const results: MockElement[] = [];
    const visit = (node: MockNode): void => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          const el = child as MockElement;
          if (matchesSelectorList(el, selector)) {
            results.push(el);
          }
          visit(el);
        }
      }
    };
    visit(this);
    return results;
  }
}

function matchesSimpleSelector(el: MockElement, part: string): boolean {
  let expr = part.trim();
  if (!expr || expr === '*') {
    return true;
  }

  if (expr.includes(':not(')) {
    const notMatch = expr.match(/^(.*):not\(\[([^\]]+)\]\)$/);
    if (notMatch) {
      const base = notMatch[1]!.trim();
      const forbiddenAttr = notMatch[2]!.trim().toLowerCase();
      if (el.hasAttribute(forbiddenAttr)) {
        return false;
      }
      expr = base || '*';
    }
  }

  // Extract attribute selectors
  const attrMatches = [...expr.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
  for (const m of attrMatches) {
    const attrName = m[1]!.trim().toLowerCase();
    const expectedVal = m[2];
    if (expectedVal === undefined) {
      if (!el.hasAttribute(attrName)) return false;
    } else if (el.getAttribute(attrName) !== expectedVal) {
      return false;
    }
  }
  expr = expr.replace(/\[[^\]]+\]/g, '');

  // Extract #id
  const idMatch = expr.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    expr = expr.replace(/#[a-zA-Z0-9_-]+/g, '');
  }

  // Extract .class
  const classMatches = [...expr.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
  for (const m of classMatches) {
    const classes = el.className.split(/\s+/);
    if (!classes.includes(m[1]!)) return false;
  }
  expr = expr.replace(/\.[a-zA-Z0-9_-]+/g, '');

  const tag = expr.trim().toUpperCase();
  if (tag && tag !== '*' && el.tagName !== tag) {
    return false;
  }

  return true;
}

function matchesSingleSelector(el: MockElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/);
  if (parts.length === 0) return false;
  const leaf = parts[parts.length - 1]!;
  if (!matchesSimpleSelector(el, leaf)) {
    return false;
  }
  if (parts.length === 1) {
    return true;
  }
  let curr: MockElement | null = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    const ancestorSel = parts[i]!;
    while (curr && !matchesSimpleSelector(curr, ancestorSel)) {
      curr = curr.parentElement;
    }
    if (!curr) return false;
    curr = curr.parentElement;
  }
  return true;
}

function matchesSelectorList(el: MockElement, selectorList: string): boolean {
  return selectorList
    .split(',')
    .some((sel) => sel.trim().length > 0 && matchesSingleSelector(el, sel));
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
          const idx: number = parent.childNodes.indexOf(curr);
          if (idx !== -1 && idx + 1 < parent.childNodes.length) {
            next = parent.childNodes[idx + 1]!;
            break;
          }
          curr = parent;
        }
      }

      if (!next) {
        return null;
      }

      curr = next;
      const showMask = curr.nodeType === 1 ? 1 : curr.nodeType === 3 ? 4 : 0;
      if ((this.whatToShow & showMask) === 0) {
        continue;
      }

      const decision = this.acceptNode(curr);
      if (decision === 1) {
        this.currentNode = curr;
        return curr;
      }
      if (decision === 2) {
        // FILTER_REJECT: skip subtree of curr by advancing past curr's siblings
        while (curr && curr !== this.root) {
          const parent: MockNode | null = curr.parentNode;
          if (!parent) {
            curr = null;
            break;
          }
          const idx: number = parent.childNodes.indexOf(curr);
          if (idx !== -1 && idx + 1 < parent.childNodes.length) {
            // Position back-one-step or jump directly by simulating traversal from sibling
            curr = parent.childNodes[idx + 1]!;
            // Evaluate this sibling cleanly in next iteration? Better: wrap via helper below
            break;
          }
          curr = parent;
        }
        // If we jumped to a sibling, we need to test THAT sibling immediately.
        if (curr && curr !== this.root) {
          const jumpedDecision = this.evaluateAndMaybeReturn(curr);
          if (jumpedDecision !== undefined) {
            return jumpedDecision;
          }
          continue;
        }
        return null;
      }
      // FILTER_SKIP: continue descending into children of curr
    }
    return null;
  }

  private evaluateAndMaybeReturn(candidate: MockNode): MockNode | null | undefined {
    const showMask = candidate.nodeType === 1 ? 1 : candidate.nodeType === 3 ? 4 : 0;
    if ((this.whatToShow & showMask) !== 0) {
      const decision = this.acceptNode(candidate);
      if (decision === 1) {
        this.currentNode = candidate;
        return candidate;
      }
      if (decision === 2) {
        // Skip its subtree without touching childNodes
        let c: MockNode | null = candidate;
        while (c && c !== this.root) {
          const p: MockNode | null = c.parentNode;
          if (!p) return null;
          const idx: number = p.childNodes.indexOf(c);
          if (idx !== -1 && idx + 1 < p.childNodes.length) {
            return this.evaluateAndMaybeReturn(p.childNodes[idx + 1]!);
          }
          c = p;
        }
        return null;
      }
    }
    this.currentNode = candidate;
    return undefined;
  }
}

class MockDocument {
  readyState: 'loading' | 'interactive' | 'complete' = 'loading';
  visibilityState: 'visible' | 'hidden' = 'visible';
  title = '';
  documentElement: MockElement | null = null;
  body: MockElement | null = null;
  activeElement: MockElement | null = null;
  private listeners = new Map<string, Array<{ cb: (e: unknown) => void; once: boolean }>>();

  createElement(tag: string): MockElement {
    const lower = tag.toLowerCase();
    let el: MockElement;
    if (lower === 'input') {
      el = new MockInputElement();
    } else if (lower === 'textarea') {
      el = new MockTextAreaElement();
    } else if (lower === 'form') {
      el = new MockFormElement();
    } else {
      el = new MockHtmlElement(lower);
    }
    el.ownerDocument = this;
    return el;
  }

  createTextNode(text: string): MockTextNode {
    const tn = new MockTextNode(text);
    tn.ownerDocument = this;
    return tn;
  }

  getElementById(id: string): MockElement | null {
    if (!this.documentElement) return null;
    if (this.documentElement.id === id) return this.documentElement;
    return this.documentElement.querySelectorAll(`#${id}`)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.documentElement ? this.documentElement.querySelectorAll(selector) : [];
  }

  createTreeWalker(
    root: MockNode,
    whatToShow: number,
    filter: { acceptNode: (node: MockNode) => number }
  ): MockTreeWalker {
    return new MockTreeWalker(root, whatToShow, filter);
  }

  addEventListener(
    type: string,
    cb: (e: unknown) => void,
    options?: { once?: boolean } | boolean
  ): void {
    const once = typeof options === 'object' && Boolean(options?.once);
    const list = this.listeners.get(type) ?? [];
    list.push({ cb, once });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, cb: (e: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry.cb !== cb)
    );
  }

  dispatchEvent(type: string, event: unknown = { type }): void {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const entry of list) {
      if (entry.once) {
        this.removeEventListener(type, entry.cb);
      }
      entry.cb(event);
    }
  }
}

class MockMutationObserver {
  static instances: MockMutationObserver[] = [];
  callback: (records: MutationRecord[]) => void;
  observedTargets: MockNode[] = [];
  disconnected = false;

  constructor(callback: (records: MutationRecord[]) => void) {
    this.callback = callback;
    MockMutationObserver.instances.push(this);
  }

  observe(target: MockNode): void {
    this.observedTargets.push(target);
    this.disconnected = false;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

interface ScheduledTimer {
  id: number;
  at: number;
  fn: () => void;
}

class VirtualWindowClock {
  now = 1000;
  private nextId = 1;
  private timers = new Map<number, ScheduledTimer>();
  private rafs = new Map<number, () => void>();

  setTimeout = (fn: () => void, ms = 0): number => {
    const id = this.nextId++;
    this.timers.set(id, { id, at: this.now + Math.max(0, ms), fn });
    return id;
  };

  clearTimeout = (id: number): void => {
    this.timers.delete(id);
  };

  requestAnimationFrame = (fn: () => void): number => {
    const id = this.nextId++;
    this.rafs.set(id, fn);
    return id;
  };

  cancelAnimationFrame = (id: number): void => {
    this.rafs.delete(id);
  };

  advanceBy(ms: number): void {
    const targetTime = this.now + ms;
    while (true) {
      let earliest: ScheduledTimer | null = null;
      for (const t of this.timers.values()) {
        if (t.at <= targetTime && (!earliest || t.at < earliest.at)) {
          earliest = t;
        }
      }
      if (!earliest) {
        break;
      }
      this.timers.delete(earliest.id);
      this.now = earliest.at;
      earliest.fn();
      this.flushRafs();
    }
    this.now = targetTime;
    this.flushRafs();
  }

  flushRafs(): void {
    if (this.rafs.size === 0) return;
    const entries = [...this.rafs.entries()];
    this.rafs.clear();
    for (const [, fn] of entries) {
      fn();
    }
  }
}

function makeKeyword(id: string, phrase: string): KeywordEntry {
  return {
    id,
    phrase,
    category: 'Test',
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

function makeDetection(overrides: Partial<DetectionResult> = {}): DetectionResult {
  return {
    detectionId: 'det_1',
    matchedKeyword: 'harmful phrase',
    matchedPhrase: 'harmful phrase',
    matchedText: 'harmful phrase',
    matchedKeywordId: 'kw_1',
    keywordCategory: 'Test',
    matchRule: 'exact_normalized_phrase',
    detectionSource: 'page_content',
    recommendedAction: 'block_page',
    ruleSource: 'custom',
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeSettings(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
    intervention: {
      ...DEFAULT_SETTINGS.intervention,
      ...(overrides.intervention ?? {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Global Environment Harness Setup / Teardown
// ---------------------------------------------------------------------------

const SAVED_GLOBALS: Record<string, unknown> = {};
const GLOBAL_KEYS = [
  'window',
  'document',
  'MutationObserver',
  'NodeFilter',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLFormElement',
  'HTMLMediaElement',
  'chrome',
  'performance',
];

let mockDoc: MockDocument;
let clock: VirtualWindowClock;
let mockWindow: Record<string, unknown>;
let windowListeners: Map<string, Array<(e: unknown) => void>>;

function setupDomEnvironment(): void {
  for (const key of GLOBAL_KEYS) {
    if (key in globalThis) {
      SAVED_GLOBALS[key] = (globalThis as Record<string, unknown>)[key];
    }
  }

  MockMutationObserver.instances = [];
  mockDoc = new MockDocument();
  clock = new VirtualWindowClock();
  windowListeners = new Map();

  const html = mockDoc.createElement('html');
  const body = mockDoc.createElement('body');
  html.appendChild(body);
  mockDoc.documentElement = html;
  mockDoc.body = body;

  const navListeners = new Map<string, Array<(e: unknown) => void>>();

  mockWindow = {
    location: { href: 'https://example.com/start' },
    history: {
      length: 3,
      pushState(_state: unknown, _title: string, url: string) {
        (mockWindow.location as { href: string }).href = url.startsWith('http')
          ? url
          : `https://example.com${url}`;
      },
      replaceState(_state: unknown, _title: string, url: string) {
        (mockWindow.location as { href: string }).href = url.startsWith('http')
          ? url
          : `https://example.com${url}`;
      },
    },
    navigation: {
      addEventListener(type: string, cb: (e: unknown) => void) {
        const arr = navListeners.get(type) ?? [];
        arr.push(cb);
        navListeners.set(type, arr);
      },
      removeEventListener(type: string, cb: (e: unknown) => void) {
        const arr = navListeners.get(type) ?? [];
        navListeners.set(
          type,
          arr.filter((fn) => fn !== cb)
        );
      },
      dispatch(type: string) {
        for (const cb of [...(navListeners.get(type) ?? [])]) {
          cb({ type });
        }
      },
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    getComputedStyle(el: MockElement) {
      if (el.computedStyleOverride) {
        return {
          display: el.computedStyleOverride.display ?? 'block',
          visibility: el.computedStyleOverride.visibility ?? 'visible',
          opacity: el.computedStyleOverride.opacity ?? '1',
        };
      }
      return {
        display: el.style.display ?? 'block',
        visibility: el.style.visibility ?? 'visible',
        opacity: el.style.opacity ?? '1',
      };
    },
    addEventListener(type: string, cb: (e: unknown) => void) {
      const arr = windowListeners.get(type) ?? [];
      arr.push(cb);
      windowListeners.set(type, arr);
    },
    removeEventListener(type: string, cb: (e: unknown) => void) {
      const arr = windowListeners.get(type) ?? [];
      windowListeners.set(
        type,
        arr.filter((fn) => fn !== cb)
      );
    },
    dispatchEvent(type: string, event: unknown = { type }) {
      for (const cb of [...(windowListeners.get(type) ?? [])]) {
        cb(event);
      }
    },
  };

  Object.assign(globalThis, {
    window: mockWindow,
    document: mockDoc,
    MutationObserver: MockMutationObserver,
    NodeFilter: {
      SHOW_ELEMENT: 1,
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
      FILTER_SKIP: 3,
    },
    HTMLElement: MockHtmlElement,
    HTMLInputElement: MockInputElement,
    HTMLTextAreaElement: MockTextAreaElement,
    HTMLFormElement: MockFormElement,
    HTMLMediaElement: class MockMediaElement extends MockHtmlElement {},
    chrome: { runtime: { id: 'kafaah-test-extension-id' } },
    performance: { now: () => clock.now },
  });
}

function teardownDomEnvironment(): void {
  for (const key of GLOBAL_KEYS) {
    if (key in SAVED_GLOBALS) {
      (globalThis as Record<string, unknown>)[key] = SAVED_GLOBALS[key];
      delete SAVED_GLOBALS[key];
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
}

// ---------------------------------------------------------------------------
// 19 Detection Reliability Regression Tests
// ---------------------------------------------------------------------------

describe('Phase 3.6 Detection Reliability Remediation', () => {
  beforeEach(() => {
    setupDomEnvironment();
  });

  afterEach(() => {
    teardownDomEnvironment();
  });

  it('1. observes and scans immediately when documentElement exists at document_start', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'harmful phrase')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];

    mockDoc.readyState = 'loading';
    const p = mockDoc.createElement('p');
    p.textContent = 'This contains a harmful phrase right at start';
    mockDoc.body!.appendChild(p);

    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });

    monitor.start();
    assert.equal(MockMutationObserver.instances.length, 1);
    assert.equal(
      MockMutationObserver.instances[0]!.observedTargets[0],
      mockDoc.documentElement
    );

    const detected = monitor.runInitialScan();
    assert.equal(detected, true);
    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'harmful phrase');
    monitor.destroy();
  });

  it('2. buffers pre-init mutations and scans when storage finishes while readyState === loading', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'late trigger')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];
    let configReady = false;

    mockDoc.readyState = 'loading';
    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => configReady,
      shouldScan: () => true,
    });

    monitor.start();

    const dynamicNode = mockDoc.createElement('div');
    dynamicNode.textContent = 'Dynamic late trigger before config ready';
    // Added in DOM, but even if a subsequent title/node wasn't present initially or if buffered via mutation:
    const mutationTarget = mockDoc.createElement('section');
    mockDoc.body!.appendChild(mutationTarget);
    mutationTarget.appendChild(dynamicNode);

    monitor.processMutationRecords([
      {
        type: 'childList',
        target: mutationTarget as unknown as Node,
        addedNodes: [dynamicNode as unknown as Node] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
        previousSibling: null,
        nextSibling: null,
        attributeName: null,
        attributeNamespace: null,
        oldValue: null,
      },
    ]);

    assert.equal(detections.length, 0);
    assert.ok(monitor.getPendingQueueStats().pendingCount > 0);

    configReady = true;
    // Document is still 'loading' when storage resolves!
    monitor.notifyConfigurationReady();

    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'late trigger');
    monitor.destroy();
  });

  it('3. handles DOMContentLoaded and readystatechange when documentElement attaches later', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'deferred content')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];

    mockDoc.documentElement = null;
    mockDoc.body = null;
    mockDoc.readyState = 'loading';

    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });

    monitor.start();
    assert.equal(MockMutationObserver.instances.length, 0);

    // Browser attaches documentElement and transitions to interactive
    const html = mockDoc.createElement('html');
    const body = mockDoc.createElement('body');
    const p = mockDoc.createElement('p');
    p.textContent = 'First deferred content check';
    body.appendChild(p);
    html.appendChild(body);
    mockDoc.documentElement = html;
    mockDoc.body = body;
    mockDoc.readyState = 'interactive';

    mockDoc.dispatchEvent('readystatechange');
    assert.equal(MockMutationObserver.instances.length, 1);
    assert.equal(detections.length, 1);

    // Verify DOMContentLoaded also triggers scanning when initial content arrives then
    detections.length = 0;
    const p2 = mockDoc.createElement('p');
    p2.textContent = 'Second deferred content check';
    body.appendChild(p2);
    scanner.clearCache();
    mockDoc.dispatchEvent('DOMContentLoaded');
    assert.equal(detections.length, 1);

    monitor.destroy();
  });

  it('4. guarantees maxWait flush during continuous rapid mutation bursts', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'burst hazard')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];

    mockDoc.readyState = 'complete';
    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });
    monitor.start();

    const feed = mockDoc.createElement('div');
    mockDoc.body!.appendChild(feed);

    // First mutation inserts matching element, then continuous benign bursts keep resetting 120ms debounce every 60ms.
    const badItem = mockDoc.createElement('p');
    badItem.textContent = 'Visible burst hazard entry';
    feed.appendChild(badItem);

    monitor.processMutationRecords([
      {
        type: 'childList',
        target: feed as unknown as Node,
        addedNodes: [badItem as unknown as Node] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
        previousSibling: null,
        nextSibling: null,
        attributeName: null,
        attributeNamespace: null,
        oldValue: null,
      },
    ]);

    for (let step = 0; step < 6; step += 1) {
      clock.advanceBy(60);
      const benign = mockDoc.createElement('p');
      benign.textContent = `Benign item ${step}`;
      feed.appendChild(benign);
      monitor.processMutationRecords([
        {
          type: 'childList',
          target: feed as unknown as Node,
          addedNodes: [benign as unknown as Node] as unknown as NodeList,
          removedNodes: [] as unknown as NodeList,
          previousSibling: null,
          nextSibling: null,
          attributeName: null,
          attributeNamespace: null,
          oldValue: null,
        },
      ]);
      if (detections.length > 0) {
        break;
      }
    }

    assert.equal(
      detections.length,
      1,
      'maxWaitTimer must flush pending scan within 350ms even during continuous mutations'
    );
    assert.equal(detections[0]!.matchedKeyword, 'burst hazard');
    monitor.destroy();
  });

  it('5. retains and scans pending roots beyond 80 via overflow queue without silent drops', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'overflow target')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];

    mockDoc.readyState = 'complete';
    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });
    monitor.start();

    const container = mockDoc.createElement('div');
    mockDoc.body!.appendChild(container);

    const addedNodes: MockElement[] = [];
    for (let i = 0; i < 110; i += 1) {
      const card = mockDoc.createElement('div');
      card.textContent = i === 104 ? 'Item with overflow target inside' : `Safe card ${i}`;
      container.appendChild(card);
      addedNodes.push(card);
    }

    const records: MutationRecord[] = addedNodes.map((node) => ({
      type: 'childList',
      target: container as unknown as Node,
      addedNodes: [node as unknown as Node] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
      previousSibling: null,
      nextSibling: null,
      attributeName: null,
      attributeNamespace: null,
      oldValue: null,
    }));

    monitor.processMutationRecords(records);
    const stats = monitor.getPendingQueueStats();
    assert.equal(stats.pendingCount, 80);
    assert.equal(stats.overflowCount, 30);

    // Advance timers across debounce + continuation batches so overflow roots drain completely
    clock.advanceBy(600);

    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'overflow target');
    monitor.destroy();
  });

  it('6. incrementally scans beyond 500 text blocks without truncation', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'deeply buried secret')]);
    const scanner = new PageScanner(engine);

    for (let i = 0; i < 650; i += 1) {
      const p = mockDoc.createElement('p');
      p.textContent = i === 620 ? 'Block 620 has deeply buried secret' : `Safe block number ${i}`;
      mockDoc.body!.appendChild(p);
    }

    const result = scanner.scanDocument();
    assert.ok(result, 'scanDocument must scan past 500 blocks');
    assert.equal(result.matchedKeyword, 'deeply buried secret');

    // Also test DomMonitor incremental batch continuation across >500 blocks
    scanner.clearCache();
    const detections: DetectionResult[] = [];
    mockDoc.readyState = 'complete';
    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });
    monitor.start();
    monitor.runInitialScan();
    clock.advanceBy(500);

    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'deeply buried secret');
    monitor.destroy();
  });

  it('7. resolves inline element mutations to nearest block container and detects split phrases without merging sibling blocks', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'harmful phrase')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];

    const p1 = mockDoc.createElement('p');
    const prefix = mockDoc.createTextNode('This is a harmful ');
    const span = mockDoc.createElement('span');
    const spanText = mockDoc.createTextNode('word');
    span.appendChild(spanText);
    p1.appendChild(prefix);
    p1.appendChild(span);

    const p2 = mockDoc.createElement('p');
    p2.textContent = 'phrase';

    mockDoc.body!.appendChild(p1);
    mockDoc.body!.appendChild(p2);

    // Adjacent block paragraphs must NOT be merged into "harmful word phrase"
    assert.equal(scanner.scanDocument(), null);

    // Verify block resolution stops at paragraph container, not sibling container
    assert.equal(resolveNearestBlockContainer(spanText as unknown as Node, mockDoc.body as unknown as Element), p1);

    mockDoc.readyState = 'complete';
    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });
    monitor.start();

    // Mutate inline span text node -> forms "harmful phrase" inside p1
    spanText.nodeValue = 'phrase';
    monitor.processMutationRecords([
      {
        type: 'characterData',
        target: spanText as unknown as Node,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
        previousSibling: null,
        nextSibling: null,
        attributeName: null,
        attributeNamespace: null,
        oldValue: 'word',
      },
    ]);

    clock.advanceBy(400);
    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'harmful phrase');
    monitor.destroy();
  });

  it('8. detects previously hidden content when attributes change to visible', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'revealed hazard')]);
    const scanner = new PageScanner(engine);
    const detections: DetectionResult[] = [];

    const secretBox = mockDoc.createElement('div');
    secretBox.setAttribute('hidden', '');
    secretBox.textContent = 'This is a revealed hazard inside hidden div';
    mockDoc.body!.appendChild(secretBox);

    mockDoc.readyState = 'complete';
    const monitor = new DomMonitor(scanner, {
      onDetection: (det) => detections.push(det),
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });
    monitor.start();
    assert.equal(monitor.runInitialScan(), false);
    assert.equal(detections.length, 0);

    // Unhide the container via attribute mutation
    secretBox.removeAttribute('hidden');
    monitor.processMutationRecords([
      {
        type: 'attributes',
        target: secretBox as unknown as Node,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
        previousSibling: null,
        nextSibling: null,
        attributeName: 'hidden',
        attributeNamespace: null,
        oldValue: '',
      },
    ]);

    clock.advanceBy(400);
    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'revealed hazard');
    monitor.destroy();
  });

  it('9. scans visible descendants inside display: contents containers even when checkVisibility returns false', () => {
    const wrapper = mockDoc.createElement('div');
    wrapper.checkVisibilityOverride = () => false;
    wrapper.computedStyleOverride = {
      display: 'contents',
      visibility: 'visible',
      opacity: '1',
    };

    const child = mockDoc.createElement('p');
    child.textContent = 'Visible text inside display contents';
    wrapper.appendChild(child);
    mockDoc.body!.appendChild(wrapper);

    assert.equal(isElementVisible(wrapper as unknown as Element), true);

    const hiddenContents = mockDoc.createElement('div');
    hiddenContents.checkVisibilityOverride = () => false;
    hiddenContents.computedStyleOverride = {
      display: 'contents',
      visibility: 'hidden',
      opacity: '1',
    };
    assert.equal(isElementVisible(hiddenContents as unknown as Element), false);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.text, 'Visible text inside display contents');
  });

  it('10. tracks SPA pushState/replaceState URL changes and resets stale protection state', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'spa hazard')]);
    const scanner = new PageScanner(engine);
    const decisionEngine = new BlockDecisionEngine();

    let currentUrl = 'https://example.com/start';
    const urlChanges: string[] = [];

    const p = mockDoc.createElement('p');
    p.textContent = 'spa hazard on first route';
    mockDoc.body!.appendChild(p);

    const firstDetection = scanner.scanDocument()!;
    assert.ok(firstDetection);

    const firstDecision = decisionEngine.evaluate({
      detection: firstDetection,
      settings: makeSettings({ defaultBlockingMode: 'block_page' }),
      keywordEntry: makeKeyword('k1', 'spa hazard'),
      documentKey: currentUrl,
    });
    assert.equal(firstDecision.shouldBlock, true);
    assert.equal(decisionEngine.isDocumentBlocked(currentUrl), true);

    const monitor = new DomMonitor(scanner, {
      onDetection: () => {},
      onUrlChanged: (nextUrl) => {
        decisionEngine.resetDocument(currentUrl);
        currentUrl = nextUrl;
        urlChanges.push(nextUrl);
      },
      isConfigReady: () => true,
      shouldScan: () => true,
    });
    monitor.start();

    // Simulate SPA pushState + navigation event or mutation
    (mockWindow.history as { pushState: (s: unknown, t: string, u: string) => void }).pushState(
      null,
      '',
      '/next-route'
    );
    (mockWindow.navigation as { dispatch: (type: string) => void }).dispatch('currententrychange');

    assert.deepEqual(urlChanges, ['https://example.com/next-route']);
    assert.equal(decisionEngine.isDocumentBlocked('https://example.com/start'), false);

    // Simulate replaceState + subsequent DOM mutation detection
    (mockWindow.history as { replaceState: (s: unknown, t: string, u: string) => void }).replaceState(
      null,
      '',
      '/replaced-route'
    );
    monitor.processMutationRecords([]);
    assert.deepEqual(urlChanges, [
      'https://example.com/next-route',
      'https://example.com/replaced-route',
    ]);

    monitor.destroy();
  });

  it('11. detects unexpected overlay host detachment and triggers recovery callback', () => {
    const engine = new TextSafetyEngine();
    const scanner = new PageScanner(engine);
    let detachCount = 0;

    const monitor = new DomMonitor(scanner, {
      onDetection: () => {},
      onUrlChanged: () => {},
      onOverlayDetached: () => {
        detachCount += 1;
      },
      isConfigReady: () => true,
      shouldScan: () => false, // Overlay is active, normal scanning disabled!
    });
    monitor.start();

    const overlay = new ProtectionOverlay();
    const callbacks = {
      onGoBack: async () => ({ navigated: false, reason: 'none' }),
      onOpenSettings: () => {},
    };
    const mounted = overlay.show(makeDetection(), callbacks);
    assert.equal(mounted, true);
    assert.equal(overlay.isActive(), true);

    const host = mockDoc.getElementById(OVERLAY_HOST_ID)!;
    assert.ok(host);
    host.remove();
    assert.equal(overlay.isActive(), false);

    // Page script removed #kafaah-extrude-keyword-overlay-host -> MutationObserver reports childList removal
    monitor.processMutationRecords([
      {
        type: 'childList',
        target: mockDoc.documentElement as unknown as Node,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [host as unknown as Node] as unknown as NodeList,
        previousSibling: null,
        nextSibling: null,
        attributeName: null,
        attributeNamespace: null,
        oldValue: null,
      },
    ]);

    assert.equal(
      detachCount,
      1,
      'onOverlayDetached must still fire even when shouldScan() is false'
    );
    monitor.destroy();
  });

  it('12. preserves Go Back loop prevention state in BlockDecisionEngine across mount failure and detachment recovery', () => {
    const engine = new BlockDecisionEngine();
    const settingsGoBack = makeSettings({ defaultBlockingMode: 'go_back' });
    const docKey = 'https://example.com/loop-check';

    const det1 = makeDetection({ detectionId: 'det_a' });
    const kwEntry = makeKeyword('kw_1', 'harmful phrase');
    const d1 = engine.evaluate({
      detection: det1,
      settings: settingsGoBack,
      keywordEntry: kwEntry,
      documentKey: docKey,
    });
    assert.equal(d1.action, 'go_back');

    // Simulate overlay detachment after go_back had been attempted
    engine.markOverlayDetached(docKey);
    assert.equal(engine.isDocumentBlocked(docKey), false);

    // Next detection must NOT repeat go_back; loop protection triggers block_page fallback
    const det2 = makeDetection({ detectionId: 'det_b' });
    const d2 = engine.evaluate({
      detection: det2,
      settings: settingsGoBack,
      keywordEntry: kwEntry,
      documentKey: docKey,
    });
    assert.equal(d2.action, 'block_page');
    assert.equal(d2.reason, 'go_back_loop_prevented_fallback_block');

    // Verify markMountFailed clears blocked state in block_page mode so retry works
    const docKey2 = 'https://example.com/mount-retry';
    const settingsBlock = makeSettings({ defaultBlockingMode: 'block_page' });
    const d3 = engine.evaluate({
      detection: det1,
      settings: settingsBlock,
      keywordEntry: kwEntry,
      documentKey: docKey2,
    });
    assert.equal(d3.shouldBlock, true);
    assert.equal(engine.isDocumentBlocked(docKey2), true);

    engine.markMountFailed(docKey2);
    assert.equal(engine.isDocumentBlocked(docKey2), false);

    const d4 = engine.evaluate({
      detection: det1,
      settings: settingsBlock,
      keywordEntry: kwEntry,
      documentKey: docKey2,
    });
    assert.equal(d4.shouldBlock, true);
    assert.equal(d4.action, 'block_page');
  });

  it('13. mounts transition cover immediately during Go Back and promotes in-place on fallback', () => {
    const overlay = new ProtectionOverlay();
    const callbacks = {
      onGoBack: async () => ({ navigated: false, reason: 'none' }),
      onOpenSettings: () => {},
    };

    const coverMounted = overlay.showTransitionCover();
    assert.equal(coverMounted, true);
    assert.equal(overlay.isActive(), true);
    assert.equal(overlay.isTransitionCoverActive(), true);

    const hostBefore = mockDoc.getElementById(OVERLAY_HOST_ID)!;
    assert.ok(hostBefore);

    const promoted = overlay.promoteTransitionCover(
      makeDetection(),
      callbacks,
      'Unable to navigate back cleanly. The page has been blocked instead.'
    );
    assert.equal(promoted, true);
    assert.equal(overlay.isActive(), true);
    assert.equal(overlay.isTransitionCoverActive(), false);

    // Same host element was promoted in-place without flicker or removal
    const hostAfter = mockDoc.getElementById(OVERLAY_HOST_ID)!;
    assert.equal(hostAfter, hostBefore);
    const closedShadow = hostAfter.__getInternalShadowRootForTest()!;
    assert.ok(closedShadow.textContent.includes('Protected content blocked'));
    assert.ok(closedShadow.textContent.includes('Unable to navigate back cleanly'));

    overlay.remove();
  });

  it('14. detects Shadow DOM search inputs and suggestion clicks via event.composedPath()', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'blocked query')]);
    const detections: DetectionResult[] = [];
    const monitor = new SearchMonitor(engine, (det) => detections.push(det));

    const customHost = mockDoc.createElement('custom-search');
    const shadow = customHost.attachShadow({ mode: 'open' });
    const shadowInput = mockDoc.createElement('input') as MockInputElement;
    shadowInput.type = 'search';
    shadowInput.value = 'find blocked query now';
    shadow.appendChild(shadowInput);
    mockDoc.body!.appendChild(customHost);

    let prevented = false;
    let stopped = false;
    const shadowKeyEvent = {
      type: 'keydown',
      key: 'Enter',
      // Browser retargets event.target to the outer shadow host!
      target: customHost,
      composedPath: () => [shadowInput, shadow, customHost, mockDoc.body, mockDoc.documentElement],
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
      stopImmediatePropagation: () => {},
    } as unknown as KeyboardEvent;

    monitor.handleDomEvent(shadowKeyEvent);
    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.detectionSource, 'search_submit');
    assert.equal(prevented, true);
    assert.equal(stopped, true);

    // Also test autocomplete suggestion click linked to a search field
    detections.length = 0;
    const searchRegion = mockDoc.createElement('search');
    const mainSearch = mockDoc.createElement('input') as MockInputElement;
    mainSearch.type = 'text';
    mainSearch.setAttribute('aria-label', 'Search site');
    const listbox = mockDoc.createElement('div');
    listbox.setAttribute('role', 'listbox');
    const option = mockDoc.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = 'blocked query suggestion';
    listbox.appendChild(option);
    searchRegion.appendChild(mainSearch);
    searchRegion.appendChild(listbox);
    mockDoc.body!.appendChild(searchRegion);

    const clickEvent = {
      type: 'click',
      target: option,
      composedPath: () => [option, listbox, searchRegion, mockDoc.body],
      preventDefault: () => {},
      stopPropagation: () => {},
      stopImmediatePropagation: () => {},
    } as unknown as MouseEvent;

    monitor.handleDomEvent(clickEvent);
    assert.equal(detections.length, 1);
    assert.equal(detections[0]!.matchedKeyword, 'blocked query');
  });

  it('15. enforces strict search false-positive safeguards on non-search fields', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'secret word')]);
    const detections: DetectionResult[] = [];
    const monitor = new SearchMonitor(engine, (det) => detections.push(det));

    const testCases: Array<{
      type?: string;
      name?: string;
      id?: string;
      autocomplete?: string;
      placeholder?: string;
    }> = [
      { type: 'password', name: 'q', value: '' } as never,
      { type: 'email', placeholder: 'Search email' },
      { type: 'text', name: 'comment', placeholder: 'Search your thoughts' },
      { type: 'text', id: 'contact_message', placeholder: 'Search topic' },
      { type: 'text', name: 'login', autocomplete: 'username' },
      { type: 'text', name: 'card' },
      { type: 'text', name: 'report' },
    ];

    for (const cfg of testCases) {
      const input = mockDoc.createElement('input') as MockInputElement;
      input.type = cfg.type ?? 'text';
      if (cfg.name) input.name = cfg.name;
      if (cfg.id) input.id = cfg.id;
      if (cfg.autocomplete) input.setAttribute('autocomplete', cfg.autocomplete);
      if (cfg.placeholder) input.setAttribute('placeholder', cfg.placeholder);
      input.value = 'contains secret word';
      mockDoc.body!.appendChild(input);

      monitor.handleDomEvent({
        type: 'keydown',
        key: 'Enter',
        target: input,
        composedPath: () => [input, mockDoc.body],
        preventDefault: () => {},
        stopPropagation: () => {},
        stopImmediatePropagation: () => {},
      } as unknown as KeyboardEvent);
    }

    assert.equal(detections.length, 0);
  });

  it('16. deduplicates Shadow DOM observers and disconnects all observers on destroy()', () => {
    const engine = new TextSafetyEngine();
    engine.updateKeywords([makeKeyword('k1', 'shadow hazard')]);
    const scanner = new PageScanner(engine);

    const host = mockDoc.createElement('x-widget');
    const openSr = host.attachShadow({ mode: 'open' });
    const innerP = mockDoc.createElement('p');
    innerP.textContent = 'Safe shadow text';
    openSr.appendChild(innerP);

    const closedHost = mockDoc.createElement('x-closed');
    closedHost.attachShadow({ mode: 'closed' });

    mockDoc.body!.appendChild(host);
    mockDoc.body!.appendChild(closedHost);

    const monitor = new DomMonitor(scanner, {
      onDetection: () => {},
      onUrlChanged: () => {},
      isConfigReady: () => true,
      shouldScan: () => true,
    });

    monitor.start();
    // 1 observer for documentElement + 1 observer for openSr (closed host safely ignored)
    assert.equal(MockMutationObserver.instances.length, 2);

    // Calling observeShadowRoot again on same open ShadowRoot must be a no-op
    assert.equal(monitor.observeShadowRoot(openSr as unknown as ShadowRoot), false);
    assert.equal(MockMutationObserver.instances.length, 2);

    monitor.destroy();
    for (const obs of MockMutationObserver.instances) {
      assert.equal(obs.disconnected, true);
    }
  });

  it('17. hydrates visual reminder and audio status independently without blocking each other', async () => {
    const controller = new InterventionController();
    const origGetSettings = settingsRepository.getSettings.bind(settingsRepository);
    const origResolveVisual = visualReminderService.resolveVisualReminder.bind(
      visualReminderService
    );
    const origPlayAlert = soundAlertService.playAlert.bind(soundAlertService);

    try {
      settingsRepository.getSettings = async () =>
        makeSettings({
          intervention: {
            ...DEFAULT_SETTINGS.intervention,
            visualReminderEnabled: true,
            visualReminderType: 'quran',
            soundEnabled: true,
            soundType: 'beep',
          },
        });

      visualReminderService.resolveVisualReminder = async () => ({
        enabled: true,
        type: 'quran',
        image: null,
        ayah: {
          ayah: {
            id: 'ayah_1',
            surahNumber: 2,
            surahName: 'Al-Baqarah',
            ayahNumber: 286,
            arabicText: 'لَا يُكَلِّفُ اللَّهُ نَفْسًا إِلَّا وُسْعَهَا',
            bengaliTranslation: 'আল্লাহ কাউকে তার সাধ্যের অতিরিক্ত বোঝা চাপিয়ে দেন না।',
            createdAt: 1000,
            updatedAt: 1000,
          },
        },
        imageMissingOrInvalid: false,
        ayahMissing: false,
      });

      // Audio service fails abruptly — visual resolution must STILL succeed independently!
      soundAlertService.playAlert = async () => {
        throw new Error('audio_device_unavailable');
      };

      const res = await controller.execute({
        detection: makeDetection({ detectionId: 'indep_1' }),
        action: 'block_page',
        documentKey: 'https://example.com/indep',
        triggerAudio: true,
      });

      assert.equal(res.visual.enabled, true);
      assert.equal(res.visual.ayah?.ayah.surahName, 'Al-Baqarah');
      assert.equal(res.audio.started, false);
      assert.equal(res.audio.reason, 'audio_error');

      // Standalone executeAudioOnly runs independently
      soundAlertService.playAlert = async () => ({
        started: true,
        playing: true,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: 'beep',
        reason: 'playing',
      });

      const audioOnly = await controller.executeAudioOnly({
        detection: makeDetection({ detectionId: 'indep_2' }),
        action: 'block_page',
        documentKey: 'https://example.com/indep-audio',
      });
      assert.equal(audioOnly.started, true);
      assert.equal(audioOnly.playing, true);

      // Verify overlay accepts visual & audio updates separately on an active overlay
      const overlay = new ProtectionOverlay();
      overlay.show(makeDetection(), {
        onGoBack: async () => ({ navigated: false, reason: 'none' }),
        onOpenSettings: () => {},
      });
      overlay.updateVisualReminder(res.visual);
      overlay.updateAudioStatus(audioOnly);

      const host = mockDoc.getElementById(OVERLAY_HOST_ID)!;
      const closedShadow = host.__getInternalShadowRootForTest()!;
      assert.ok(closedShadow.textContent.includes('Al-Baqarah'));
      assert.ok(closedShadow.textContent.includes('Sound alert active.'));
      overlay.remove();
    } finally {
      settingsRepository.getSettings = origGetSettings;
      visualReminderService.resolveVisualReminder = origResolveVisual;
      soundAlertService.playAlert = origPlayAlert;
    }
  });

  it('18. disables diagnostics by default and clears buffer immediately when disabled', () => {
    assert.equal(DEFAULT_SETTINGS.diagnosticsEnabled, false);
    assert.equal(validateSettings({}).diagnosticsEnabled, false);

    const recorder = new DiagnosticRecorder(50);
    assert.equal(recorder.isEnabled(), false);
    assert.equal(recorder.createTraceId('init'), '');

    recorder.record('initial_scan_start', { traceId: 'x1', count: 5 });
    const disabledSnap = recorder.getSnapshot();
    assert.equal(disabledSnap.enabled, false);
    assert.equal(disabledSnap.totalRecorded, 0);
    assert.equal(disabledSnap.events.length, 0);

    recorder.setEnabled(true);
    const traceId = recorder.createTraceId('init');
    assert.ok(traceId.startsWith('init_'));
    recorder.record('initial_scan_start', { traceId, count: 10 });
    assert.equal(recorder.getSnapshot().events.length, 1);

    // Turning off immediately clears retained events
    recorder.setEnabled(false);
    const cleared = recorder.getSnapshot();
    assert.equal(cleared.enabled, false);
    assert.equal(cleared.totalRecorded, 0);
    assert.equal(cleared.events.length, 0);
  });

  it('19. guarantees diagnostic records omit text, keywords, URLs, and redact unsafe strings', () => {
    const recorder = new DiagnosticRecorder(50);
    recorder.setEnabled(true);

    recorder.record('match_found', {
      traceId: 'https://private.example.com/search?q=harmful+phrase',
      source: 'dynamic_mutation',
      matchRule: 'exact_normalized_phrase',
      action: 'secret webpage paragraph content with spaces',
      reason: 'harmful_keyword_detected',
      messageType: 'https://leak.test/url',
      count: 3,
      durationMs: 4.5678,
      ok: true,
    });

    const snap = recorder.getSnapshot();
    assert.equal(snap.events.length, 1);
    const ev = snap.events[0]!;
    assert.equal(ev.traceId, 'redacted');
    assert.equal(ev.action, 'redacted');
    assert.equal(ev.messageType, 'redacted');
    assert.equal(ev.reason, 'harmful_keyword_detected');
    assert.equal(ev.source, 'dynamic_mutation');
    assert.equal(ev.matchRule, 'exact_normalized_phrase');
    assert.equal(ev.durationMs, 4.57);

    const exported = recorder.exportJson();
    assert.equal(exported.includes('private.example.com'), false);
    assert.equal(exported.includes('harmful phrase'), false);
    assert.equal(exported.includes('secret webpage paragraph'), false);
    assert.equal(exported.includes('leak.test'), false);
  });
});
