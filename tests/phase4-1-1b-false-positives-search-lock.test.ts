import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { PageScanner } from '../content/page-scanner';
import { SearchMonitor } from '../content/search-monitor';
import {
  createTextScanSession,
  extractVisibleTextChunks,
  isElementVisible,
  stepTextScanSession,
} from '../content/text-extractor';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import { formatInvalidationReason } from '../protection-lock/countdown-format';
import { foregroundLockRepository } from '../protection-lock/foreground-lock-repository';
import { ProtectionLockController } from '../protection-lock/protection-lock-controller';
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
import { DEFAULT_SETTINGS, FOREGROUND_LOCK_LIMITS } from '../shared/constants';
import { DiagnosticRecorder } from '../shared/diagnostics';
import type { DetectionResult, ExtensionSettings, KeywordEntry } from '../shared/types';
import { keywordRepository } from '../storage/keyword-repository';
import { settingsRepository } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

// ===========================================================================
// Rich Deterministic DOM + Style + Rect + Clock + Storage Harnesses
// ===========================================================================

interface MockRectInit {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  width?: number;
  height?: number;
}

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

const DEFAULT_INLINE_TAGS = new Set([
  'A',
  'ABBR',
  'B',
  'BDI',
  'BDO',
  'CITE',
  'CODE',
  'DATA',
  'DEL',
  'DFN',
  'EM',
  'FONT',
  'I',
  'INS',
  'KBD',
  'LABEL',
  'MARK',
  'Q',
  'S',
  'SAMP',
  'SMALL',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'TIME',
  'U',
  'VAR',
]);

class MockElement extends MockNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  disabled = false;
  isContentEditable = false;
  computedStyleOverride: Partial<Record<string, string>> | null = null;
  rectOverride: MockRectInit | null = null;
  checkVisibilityOverride: (() => boolean) | null = null;
  private _shadowRoot: MockShadowRoot | null = null;
  private listeners = new Map<string, Array<(e: unknown) => void>>();

  constructor(tagName: string) {
    super(1);
    this.tagName = tagName.toUpperCase();
  }

  get children(): MockElement[] {
    return this.childNodes.filter((n): n is MockElement => n.nodeType === 1);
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

  getBoundingClientRect(): DOMRect {
    const ov = this.rectOverride;
    const width = ov?.width ?? 120;
    const height = ov?.height ?? 24;
    const left = ov?.left ?? 10;
    const top = ov?.top ?? 10;
    const right = ov?.right ?? left + width;
    const bottom = ov?.bottom ?? top + height;
    return {
      left,
      top,
      right,
      bottom,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    } as DOMRect;
  }

  checkVisibility(options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }): boolean {
    if (this.checkVisibilityOverride) {
      return this.checkVisibilityOverride();
    }
    if (this.hasAttribute('hidden') || this.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    const disp = this.computedStyleOverride?.display ?? this.style.display;
    if (disp === 'none' || disp === 'contents') {
      return false;
    }
    const vis = this.computedStyleOverride?.visibility ?? this.style.visibility;
    if (options?.checkVisibilityCSS && (vis === 'hidden' || vis === 'collapse')) {
      return false;
    }
    const op = this.computedStyleOverride?.opacity ?? this.style.opacity;
    if (options?.checkOpacity && op === '0') {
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

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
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

  get name(): string {
    return this.getAttribute('name') ?? '';
  }

  set name(val: string) {
    this.setAttribute('name', val);
  }
}

class MockFormElement extends MockHtmlElement {
  constructor() {
    super('form');
  }

  get action(): string {
    return this.getAttribute('action') ?? '';
  }

  set action(val: string) {
    this.setAttribute('action', val);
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
  if (!expr || expr === '*') return true;

  if (expr.includes(':not(')) {
    const notMatch = expr.match(/^(.*):not\(\[([^\]]+)\]\)$/);
    if (notMatch) {
      const base = notMatch[1]!.trim();
      const forbiddenAttr = notMatch[2]!.trim().toLowerCase();
      if (el.hasAttribute(forbiddenAttr)) return false;
      expr = base || '*';
    }
  }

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

  const idMatch = expr.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    expr = expr.replace(/#[a-zA-Z0-9_-]+/g, '');
  }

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
  if (!matchesSimpleSelector(el, leaf)) return false;
  if (parts.length === 1) return true;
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

      if (!next) return null;

      curr = next;
      const showMask = curr.nodeType === 1 ? 1 : curr.nodeType === 3 ? 4 : 0;
      if ((this.whatToShow & showMask) === 0) continue;

      const decision = this.acceptNode(curr);
      if (decision === 1) {
        this.currentNode = curr;
        return curr;
      }
      if (decision === 2) {
        while (curr && curr !== this.root) {
          const parent: MockNode | null = curr.parentNode;
          if (!parent) {
            curr = null;
            break;
          }
          const idx: number = parent.childNodes.indexOf(curr);
          if (idx !== -1 && idx + 1 < parent.childNodes.length) {
            curr = parent.childNodes[idx + 1]!;
            break;
          }
          curr = parent;
        }
        if (curr && curr !== this.root) {
          const jumped = this.evaluateAndMaybeReturn(curr);
          if (jumped !== undefined) return jumped;
          continue;
        }
        return null;
      }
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
  readyState: 'loading' | 'interactive' | 'complete' = 'complete';
  visibilityState: 'visible' | 'hidden' = 'visible';
  title = '';
  documentElement: MockElement | null = null;
  body: MockElement | null = null;
  activeElement: MockElement | null = null;
  private listeners = new Map<string, Array<{ cb: (e: unknown) => void; once: boolean }>>();

  createElement(tag: string): MockElement {
    const lower = tag.toLowerCase();
    let el: MockElement;
    if (lower === 'input') el = new MockInputElement();
    else if (lower === 'textarea') el = new MockTextAreaElement();
    else if (lower === 'form') el = new MockFormElement();
    else el = new MockHtmlElement(lower);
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
}

interface ScheduledTimer {
  id: number;
  at: number;
  fn: () => void;
}

class VirtualWindowClock {
  now = 1_700_000_000_000;
  mono = 10_000;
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
    const startNow = this.now;
    while (true) {
      let earliest: ScheduledTimer | null = null;
      for (const t of this.timers.values()) {
        if (t.at <= targetTime && (!earliest || t.at < earliest.at)) {
          earliest = t;
        }
      }
      if (!earliest) break;
      this.timers.delete(earliest.id);
      const step = Math.max(0, earliest.at - this.now);
      this.now = earliest.at;
      this.mono += step;
      earliest.fn();
      this.flushRafs();
    }
    const remaining = Math.max(0, targetTime - this.now);
    this.now = targetTime;
    this.mono += Math.max(remaining, ms - (this.now - startNow));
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

const GLOBAL_KEYS = [
  'window',
  'document',
  'NodeFilter',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLFormElement',
];

let savedGlobals: Record<string, unknown> = {};
let mockDoc: MockDocument;
let clock: VirtualWindowClock;
let getComputedStyleCalls: WeakMap<MockElement, number>;

function createComputedStyle(el: MockElement): CSSStyleDeclaration {
  const defaultDisplay = DEFAULT_INLINE_TAGS.has(el.tagName) ? 'inline' : 'block';
  const merged: Record<string, string> = {
    display: el.computedStyleOverride?.display ?? el.style.display ?? defaultDisplay,
    visibility: el.computedStyleOverride?.visibility ?? el.style.visibility ?? 'visible',
    opacity: el.computedStyleOverride?.opacity ?? el.style.opacity ?? '1',
    clip: el.computedStyleOverride?.clip ?? el.style.clip ?? 'auto',
    clipPath: el.computedStyleOverride?.clipPath ?? el.style.clipPath ?? 'none',
    overflow: el.computedStyleOverride?.overflow ?? el.style.overflow ?? 'visible',
    overflowX: el.computedStyleOverride?.overflowX ?? el.style.overflowX ?? 'visible',
    overflowY: el.computedStyleOverride?.overflowY ?? el.style.overflowY ?? 'visible',
    height: el.computedStyleOverride?.height ?? el.style.height ?? 'auto',
    maxHeight: el.computedStyleOverride?.maxHeight ?? el.style.maxHeight ?? 'none',
    width: el.computedStyleOverride?.width ?? el.style.width ?? 'auto',
    maxWidth: el.computedStyleOverride?.maxWidth ?? el.style.maxWidth ?? 'none',
    position: el.computedStyleOverride?.position ?? el.style.position ?? 'static',
    left: el.computedStyleOverride?.left ?? el.style.left ?? 'auto',
    top: el.computedStyleOverride?.top ?? el.style.top ?? 'auto',
    right: el.computedStyleOverride?.right ?? el.style.right ?? 'auto',
    bottom: el.computedStyleOverride?.bottom ?? el.style.bottom ?? 'auto',
    fontSize: el.computedStyleOverride?.fontSize ?? el.style.fontSize ?? '16px',
    textIndent: el.computedStyleOverride?.textIndent ?? el.style.textIndent ?? '0px',
  };

  return {
    ...merged,
    getPropertyValue(prop: string): string {
      const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      return merged[camel] ?? merged[prop] ?? '';
    },
  } as unknown as CSSStyleDeclaration;
}

function setupRichDom(): void {
  savedGlobals = {};
  for (const key of GLOBAL_KEYS) {
    if (key in globalThis) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    }
  }

  mockDoc = new MockDocument();
  clock = new VirtualWindowClock();
  getComputedStyleCalls = new WeakMap();

  const html = mockDoc.createElement('html');
  const body = mockDoc.createElement('body');
  html.appendChild(body);
  mockDoc.documentElement = html;
  mockDoc.body = body;

  const mockWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { href: 'https://example.com/' },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    getComputedStyle(el: MockElement) {
      getComputedStyleCalls.set(el, (getComputedStyleCalls.get(el) ?? 0) + 1);
      return createComputedStyle(el);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  Object.assign(globalThis, {
    window: mockWindow,
    document: mockDoc,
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
  });
}

function teardownRichDom(): void {
  for (const key of GLOBAL_KEYS) {
    if (key in savedGlobals) {
      (globalThis as Record<string, unknown>)[key] = savedGlobals[key];
    } else {
      delete (globalThis as Record<string, unknown>)[key];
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

// ===========================================================================
// PART A — WEBPAGE TEXT EXTRACTION & FALSE-POSITIVE PREVENTION (12 tests)
// ===========================================================================

describe('Phase 4.1.1b Part A: Webpage Visibility & Chunk Extraction', () => {
  beforeEach(() => setupRichDom());
  afterEach(() => teardownRichDom());

  it('1. Extracts visible text inside display: contents containers while blocking hidden/visibility-hidden ancestors', () => {
    const visibleWrapper = mockDoc.createElement('div');
    visibleWrapper.style.display = 'contents';
    const visibleP = mockDoc.createElement('p');
    visibleP.textContent = 'Visible contents paragraph';
    visibleWrapper.appendChild(visibleP);
    mockDoc.body!.appendChild(visibleWrapper);

    const hiddenParent = mockDoc.createElement('div');
    hiddenParent.style.display = 'none';
    const innerContents = mockDoc.createElement('div');
    innerContents.style.display = 'contents';
    const hiddenP = mockDoc.createElement('p');
    hiddenP.textContent = 'Hidden inside display contents';
    innerContents.appendChild(hiddenP);
    hiddenParent.appendChild(innerContents);
    mockDoc.body!.appendChild(hiddenParent);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    const joined = chunks.map((c) => c.text).join(' | ');
    assert.ok(joined.includes('Visible contents paragraph'));
    assert.equal(joined.includes('Hidden inside display contents'), false);
    assert.equal(isElementVisible(visibleP as unknown as Element), true);
    assert.equal(isElementVisible(hiddenP as unknown as Element), false);
  });

  it('2. Excludes collapsed max-height: 0 overflow: hidden accordions', () => {
    const accordion = mockDoc.createElement('div');
    accordion.style.maxHeight = '0px';
    accordion.style.overflow = 'hidden';
    accordion.rectOverride = { width: 300, height: 0 };
    const p = mockDoc.createElement('p');
    p.textContent = 'Collapsed secret accordion text';
    accordion.appendChild(p);
    mockDoc.body!.appendChild(accordion);

    const visible = mockDoc.createElement('p');
    visible.textContent = 'Expanded normal copy';
    mockDoc.body!.appendChild(visible);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['Expanded normal copy']
    );
  });

  it('3. Excludes CSS clip: rect(0,0,0,0) and clip-path: inset(50%) elements', () => {
    const clipped = mockDoc.createElement('div');
    clipped.style.position = 'absolute';
    clipped.style.clip = 'rect(0px, 0px, 0px, 0px)';
    clipped.textContent = 'Legacy clipped text';
    mockDoc.body!.appendChild(clipped);

    const clipPathEl = mockDoc.createElement('span');
    clipPathEl.style.clipPath = 'inset(50%)';
    clipPathEl.textContent = 'Inset clipped text';
    mockDoc.body!.appendChild(clipPathEl);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.equal(chunks.length, 0);
  });

  it('4. Excludes .sr-only 1x1 visually hidden accessibility elements', () => {
    const srOnly = mockDoc.createElement('span');
    srOnly.className = 'sr-only';
    srOnly.style.position = 'absolute';
    srOnly.style.width = '1px';
    srOnly.style.height = '1px';
    srOnly.style.overflow = 'hidden';
    srOnly.rectOverride = { width: 1, height: 1, left: 0, top: 0 };
    srOnly.textContent = 'Screen reader hidden phrase';
    mockDoc.body!.appendChild(srOnly);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.equal(chunks.length, 0);
  });

  it('5. Excludes font-size: 0 direct text while preserving visible child list items with explicit font-size', () => {
    const zeroSpan = mockDoc.createElement('span');
    zeroSpan.style.fontSize = '0px';
    zeroSpan.textContent = 'Invisible zero font text';
    mockDoc.body!.appendChild(zeroSpan);

    const list = mockDoc.createElement('ul');
    list.style.fontSize = '0px';
    const item = mockDoc.createElement('li');
    item.style.fontSize = '16px';
    item.textContent = 'Readable list item';
    list.appendChild(item);
    mockDoc.body!.appendChild(list);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['Readable list item']
    );
  });

  it('6. Excludes offscreen negative-positioned elements (-9999px) while preserving below-fold static content', () => {
    const offscreen = mockDoc.createElement('div');
    offscreen.style.position = 'absolute';
    offscreen.style.left = '-9999px';
    offscreen.rectOverride = { left: -9999, top: 10, width: 100, height: 20 };
    offscreen.textContent = 'Offscreen hidden trap';
    mockDoc.body!.appendChild(offscreen);

    const scrolledStatic = mockDoc.createElement('p');
    scrolledStatic.style.position = 'static';
    scrolledStatic.rectOverride = { left: 16, top: 2400, width: 600, height: 40 };
    scrolledStatic.textContent = 'Long scrolled article paragraph';
    mockDoc.body!.appendChild(scrolledStatic);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['Long scrolled article paragraph']
    );
  });

  it('7. Keeps sibling spans inside flex or grid containers separate instead of artificially concatenating them', () => {
    const flex = mockDoc.createElement('div');
    flex.style.display = 'flex';
    const s1 = mockDoc.createElement('span');
    s1.textContent = 'not safe';
    const s2 = mockDoc.createElement('span');
    s2.textContent = 'for work';
    flex.appendChild(s1);
    flex.appendChild(s2);
    mockDoc.body!.appendChild(flex);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['not safe', 'for work']
    );
  });

  it('8. Keeps nav link pills separate while preserving inline formatting spans inside prose paragraphs', () => {
    const nav = mockDoc.createElement('nav');
    const a1 = mockDoc.createElement('a');
    a1.textContent = 'may not';
    const a2 = mockDoc.createElement('a');
    a2.textContent = 'affect';
    nav.appendChild(a1);
    nav.appendChild(a2);
    mockDoc.body!.appendChild(nav);

    const p = mockDoc.createElement('p');
    p.appendChild(mockDoc.createTextNode('This rule '));
    const strong = mockDoc.createElement('strong');
    strong.textContent = 'strictly protects';
    p.appendChild(strong);
    p.appendChild(mockDoc.createTextNode(' users.'));
    mockDoc.body!.appendChild(p);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['may not', 'affect', 'This rule strictly protects users.']
    );
  });

  it('9. Flushes parent inline segment before child block so surrounding inline words never glue across a child block', () => {
    const container = mockDoc.createElement('div');
    container.appendChild(mockDoc.createTextNode('not safe'));
    const childBlock = mockDoc.createElement('div');
    childBlock.textContent = 'unrelated heading';
    container.appendChild(childBlock);
    container.appendChild(mockDoc.createTextNode('for work'));
    mockDoc.body!.appendChild(container);

    const chunks = extractVisibleTextChunks(mockDoc.body as unknown as Element);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['not safe', 'unrelated heading', 'for work']
    );
  });

  it('10. Separate flex/grid UI badges ("watch free" + "porn") do NOT trigger exact built-in phrase "watch free porn"', () => {
    const grid = mockDoc.createElement('div');
    grid.style.display = 'grid';
    const badge1 = mockDoc.createElement('span');
    badge1.textContent = 'You can watch free';
    const badge2 = mockDoc.createElement('span');
    badge2.textContent = 'porn prevention seminar';
    grid.appendChild(badge1);
    grid.appendChild(badge2);
    mockDoc.body!.appendChild(grid);

    const engine = new TextSafetyEngine();
    const scanner = new PageScanner(engine);
    const detection = scanner.scanDocument();
    assert.equal(detection, null);
  });

  it('11. Per-scan DOM style cache bounds getComputedStyle calls per element', () => {
    const wrapper = mockDoc.createElement('div');
    const nested = mockDoc.createElement('p');
    const em = mockDoc.createElement('em');
    em.textContent = 'Clean educational text';
    nested.appendChild(em);
    wrapper.appendChild(nested);
    mockDoc.body!.appendChild(wrapper);

    const session = createTextScanSession(mockDoc.body as unknown as Element);
    assert.ok(session);
    let step = stepTextScanSession(session, { maxChunks: 100 });
    while (!step.done) {
      step = stepTextScanSession(session, { maxChunks: 100 });
    }

    assert.ok((getComputedStyleCalls.get(wrapper) ?? 0) <= 2);
    assert.ok((getComputedStyleCalls.get(nested) ?? 0) <= 2);
    assert.ok((getComputedStyleCalls.get(em) ?? 0) <= 2);
  });

  it('12. PageScanner ignores hidden sr-only/accordion traps even when they contain blocked phrases', () => {
    const srOnly = mockDoc.createElement('span');
    srOnly.className = 'sr-only';
    srOnly.style.position = 'absolute';
    srOnly.style.width = '1px';
    srOnly.style.height = '1px';
    srOnly.style.overflow = 'hidden';
    srOnly.textContent = 'hardcore porn video';
    mockDoc.body!.appendChild(srOnly);

    const accordion = mockDoc.createElement('div');
    accordion.style.maxHeight = '0px';
    accordion.style.overflow = 'hidden';
    accordion.textContent = 'adult webcam girls';
    mockDoc.body!.appendChild(accordion);

    const visible = mockDoc.createElement('p');
    visible.textContent = 'Mathematics lesson for secondary school.';
    mockDoc.body!.appendChild(visible);

    const engine = new TextSafetyEngine();
    const scanner = new PageScanner(engine);
    const detection = scanner.scanDocument();
    assert.equal(detection, null);
  });
});

// ===========================================================================
// PART B — SEARCH MONITOR PRECISION & DEBOUNCE CANCELLATION (15 tests)
// ===========================================================================

describe('Phase 4.1.1b Part B: Search Monitor Precision & Debounce Control', () => {
  beforeEach(() => setupRichDom());
  afterEach(() => teardownRichDom());

  function setupSearchMonitor(keywords: KeywordEntry[] = []): {
    monitor: SearchMonitor;
    matches: DetectionResult[];
  } {
    const engine = new TextSafetyEngine(keywords);
    const matches: DetectionResult[] = [];
    const monitor = new SearchMonitor(engine, (det) => matches.push(det));
    return { monitor, matches };
  }

  function createVerifiedSearchForm(options?: {
    fieldName?: string;
    inputType?: string;
    action?: string;
  }): { form: MockFormElement; input: MockInputElement } {
    const form = mockDoc.createElement('form') as MockFormElement;
    if (options?.action) {
      form.action = options.action;
    } else {
      form.setAttribute('role', 'search');
    }
    const input = mockDoc.createElement('input') as MockInputElement;
    input.type = options?.inputType ?? 'search';
    if (options?.fieldName) {
      input.name = options.fieldName;
    }
    input.form = form;
    form.appendChild(input);
    mockDoc.body!.appendChild(form);
    return { form, input };
  }

  it('13. Benign real-world queries are never false-positively blocked', () => {
    const benignQueries = [
      'weather tomorrow',
      'Bangladesh history',
      'Islamic education',
      'how to report abuse',
      'what is hijab',
      'best laptop for programming',
      'physics second paper formulas',
      'how to write a complaint',
      'how to report inappropriate content',
    ];

    const { monitor, matches } = setupSearchMonitor([
      makeKeyword('kw_1', 'restricted phrase'),
    ]);
    const { form, input } = createVerifiedSearchForm({ fieldName: 'q' });

    for (const query of benignQueries) {
      input.value = query;
      monitor.handleDomEvent({
        type: 'submit',
        target: form as unknown as EventTarget,
        composedPath: () => [form as unknown as EventTarget],
      } as unknown as Event);
    }

    assert.equal(matches.length, 0);
  });

  it('14. Blocks verified search form submission containing an explicit built-in adult phrase', () => {
    const { monitor, matches } = setupSearchMonitor();
    const { form, input } = createVerifiedSearchForm({ fieldName: 'q' });
    input.value = 'how to watch free porn online';

    let prevented = false;
    monitor.handleDomEvent({
      type: 'submit',
      target: form as unknown as EventTarget,
      composedPath: () => [form as unknown as EventTarget],
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    } as unknown as Event);

    assert.equal(prevented, true);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]!.detectionSource, 'search_submit');
    assert.equal(matches[0]!.ruleSource, 'built_in');
    assert.equal(matches[0]!.matchedPhrase, 'watch free porn');
  });

  it('15. Ignores login forms containing password inputs even if another field is named query', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'secret login')]);
    const form = mockDoc.createElement('form') as MockFormElement;
    form.action = '/login';
    const userInput = mockDoc.createElement('input') as MockInputElement;
    userInput.name = 'q';
    userInput.value = 'secret login';
    userInput.form = form;
    const passInput = mockDoc.createElement('input') as MockInputElement;
    passInput.type = 'password';
    passInput.form = form;
    form.appendChild(userInput);
    form.appendChild(passInput);
    mockDoc.body!.appendChild(form);

    monitor.handleDomEvent({
      type: 'submit',
      target: form as unknown as EventTarget,
      composedPath: () => [form as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('16. Ignores signup forms', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'blocked phrase')]);
    const form = mockDoc.createElement('form') as MockFormElement;
    form.id = 'signup-form';
    const input = mockDoc.createElement('input') as MockInputElement;
    input.name = 'term';
    input.value = 'blocked phrase';
    input.form = form;
    form.appendChild(input);
    mockDoc.body!.appendChild(form);

    monitor.handleDomEvent({
      type: 'submit',
      target: form as unknown as EventTarget,
      composedPath: () => [form as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('17. Ignores comment and contact forms even with contenteditable or ambiguous field names', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'blocked phrase')]);

    const commentForm = mockDoc.createElement('form') as MockFormElement;
    commentForm.className = 'comment-form';
    const commentArea = mockDoc.createElement('textarea') as MockTextAreaElement;
    commentArea.name = 'comment';
    commentArea.value = 'blocked phrase';
    commentForm.appendChild(commentArea);
    mockDoc.body!.appendChild(commentForm);

    const contactForm = mockDoc.createElement('form') as MockFormElement;
    contactForm.action = '/contact';
    const subjectInput = mockDoc.createElement('input') as MockInputElement;
    subjectInput.name = 'q';
    subjectInput.value = 'blocked phrase';
    subjectInput.form = contactForm;
    contactForm.appendChild(subjectInput);
    mockDoc.body!.appendChild(contactForm);

    monitor.handleDomEvent({
      type: 'input',
      target: commentArea as unknown as EventTarget,
      composedPath: () => [commentArea as unknown as EventTarget],
    } as unknown as Event);
    monitor.handleDomEvent({
      type: 'submit',
      target: contactForm as unknown as EventTarget,
      composedPath: () => [contactForm as unknown as EventTarget],
    } as unknown as Event);
    clock.advanceBy(500);

    assert.equal(matches.length, 0);
  });

  it('18. Ignores abuse-report, complaint, and feedback forms', () => {
    const { monitor, matches } = setupSearchMonitor();

    for (const action of ['/report-abuse', '/submit-complaint', '/feedback']) {
      const form = mockDoc.createElement('form') as MockFormElement;
      form.action = action;
      const input = mockDoc.createElement('input') as MockInputElement;
      input.name = 'q';
      input.value = 'watch free porn';
      input.form = form;
      form.appendChild(input);
      mockDoc.body!.appendChild(form);

      monitor.handleDomEvent({
        type: 'submit',
        target: form as unknown as EventTarget,
        composedPath: () => [form as unknown as EventTarget],
      } as unknown as Event);
    }

    assert.equal(matches.length, 0);
  });

  it('19. Ignores checkout/billing and product-filter forms', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'blocked phrase')]);

    const checkout = mockDoc.createElement('form') as MockFormElement;
    checkout.id = 'checkout-form';
    const addr = mockDoc.createElement('input') as MockInputElement;
    addr.name = 'q';
    addr.value = 'blocked phrase';
    addr.form = checkout;
    checkout.appendChild(addr);
    mockDoc.body!.appendChild(checkout);

    const filters = mockDoc.createElement('form') as MockFormElement;
    filters.className = 'product-filters';
    const filterInput = mockDoc.createElement('input') as MockInputElement;
    filterInput.name = 'q';
    filterInput.value = 'blocked phrase';
    filterInput.form = filters;
    filters.appendChild(filterInput);
    mockDoc.body!.appendChild(filters);

    monitor.handleDomEvent({
      type: 'submit',
      target: checkout as unknown as EventTarget,
      composedPath: () => [checkout as unknown as EventTarget],
    } as unknown as Event);
    monitor.handleDomEvent({
      type: 'submit',
      target: filters as unknown as EventTarget,
      composedPath: () => [filters as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('20. Does NOT treat a generic <form> or unverified <input name="s"> as a search context', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'blocked phrase')]);
    const genericForm = mockDoc.createElement('form') as MockFormElement;
    genericForm.action = '/newsletter';
    const input = mockDoc.createElement('input') as MockInputElement;
    input.name = 's';
    input.value = 'blocked phrase';
    input.form = genericForm;
    genericForm.appendChild(input);
    mockDoc.body!.appendChild(genericForm);

    monitor.handleDomEvent({
      type: 'submit',
      target: genericForm as unknown as EventTarget,
      composedPath: () => [genericForm as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('21. Does NOT treat non-search [aria-selected] tabs or unlinked [role="listbox"] options as search suggestions', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'blocked phrase')]);
    const tab = mockDoc.createElement('button');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', 'true');
    tab.textContent = 'blocked phrase';
    mockDoc.body!.appendChild(tab);

    const countrySelect = mockDoc.createElement('div');
    countrySelect.setAttribute('role', 'listbox');
    const option = mockDoc.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = 'blocked phrase';
    countrySelect.appendChild(option);
    mockDoc.body!.appendChild(countrySelect);

    monitor.handleDomEvent({
      type: 'click',
      target: tab as unknown as EventTarget,
      composedPath: () => [tab as unknown as EventTarget],
    } as unknown as Event);
    monitor.handleDomEvent({
      type: 'click',
      target: option as unknown as EventTarget,
      composedPath: () => [option as unknown as EventTarget, countrySelect as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('22. Detects blocked queries inside form[action="/search"], <search>, and non-English localized search boxes', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'bad query')]);

    // 1) form[action="/search"] + name="q"
    const { input: qInput } = createVerifiedSearchForm({
      action: '/search',
      inputType: 'text',
      fieldName: 'q',
    });
    qInput.value = 'bad query';
    monitor.handleDomEvent({
      type: 'keydown',
      key: 'Enter',
      target: qInput as unknown as EventTarget,
      composedPath: () => [qInput as unknown as EventTarget],
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    } as unknown as Event);

    // 2) <search> landmark + Bangla aria-label ("অনুসন্ধান")
    const landmark = mockDoc.createElement('search');
    const bnInput = mockDoc.createElement('input') as MockInputElement;
    bnInput.setAttribute('aria-label', 'অনুসন্ধান করুন');
    bnInput.value = 'bad query';
    landmark.appendChild(bnInput);
    mockDoc.body!.appendChild(landmark);

    monitor.handleDomEvent({
      type: 'keydown',
      key: 'Enter',
      target: bnInput as unknown as EventTarget,
      composedPath: () => [bnInput as unknown as EventTarget, landmark as unknown as EventTarget],
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    } as unknown as Event);

    assert.equal(matches.length, 2);
    assert.ok(matches.every((m) => m.detectionSource === 'search_submit'));
  });

  it('23. Detects verified search inputs inside open Shadow DOM and ARIA-linked combobox suggestions', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'blocked phrase')]);

    // Shadow DOM search input
    const host = mockDoc.createElement('div');
    mockDoc.body!.appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });
    const shadowSearch = mockDoc.createElement('input') as MockInputElement;
    shadowSearch.type = 'search';
    shadowSearch.value = 'blocked phrase';
    sr.appendChild(shadowSearch);

    monitor.handleDomEvent({
      type: 'keydown',
      key: 'Enter',
      target: shadowSearch as unknown as EventTarget,
      composedPath: () => [shadowSearch as unknown as EventTarget, sr as unknown as EventTarget, host as unknown as EventTarget],
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    } as unknown as Event);

    // ARIA-linked suggestion option
    const searchInput = mockDoc.createElement('input') as MockInputElement;
    searchInput.type = 'search';
    searchInput.setAttribute('role', 'combobox');
    searchInput.setAttribute('aria-controls', 'search-popup-list');
    mockDoc.body!.appendChild(searchInput);

    const popup = mockDoc.createElement('ul');
    popup.id = 'search-popup-list';
    popup.setAttribute('role', 'listbox');
    const option = mockDoc.createElement('li');
    option.setAttribute('role', 'option');
    option.textContent = 'blocked phrase';
    popup.appendChild(option);
    mockDoc.body!.appendChild(popup);

    monitor.handleDomEvent({
      type: 'click',
      target: option as unknown as EventTarget,
      composedPath: () => [option as unknown as EventTarget, popup as unknown as EventTarget],
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    } as unknown as Event);

    assert.equal(matches.length, 2);
  });

  it('24. setEnabled(false) and rapid disable/re-enable cancel queued debounce timers cleanly', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'bad query')]);
    const { input } = createVerifiedSearchForm({ fieldName: 'search_query' });
    input.value = 'bad query';

    monitor.handleDomEvent({
      type: 'input',
      target: input as unknown as EventTarget,
      composedPath: () => [input as unknown as EventTarget],
    } as unknown as Event);

    monitor.setEnabled(false);
    // Even if re-enabled immediately before debounce window elapses, stale timer must not fire!
    input.value = 'clean value';
    monitor.setEnabled(true);
    clock.advanceBy(500);

    assert.equal(matches.length, 0);
  });

  it('25. destroy() cancels queued debounce timers and stops any subsequent events', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'bad query')]);
    const { form, input } = createVerifiedSearchForm({ fieldName: 'q' });
    input.value = 'bad query';

    monitor.handleDomEvent({
      type: 'input',
      target: input as unknown as EventTarget,
      composedPath: () => [input as unknown as EventTarget],
    } as unknown as Event);

    monitor.destroy();
    clock.advanceBy(500);

    monitor.handleDomEvent({
      type: 'submit',
      target: form as unknown as EventTarget,
      composedPath: () => [form as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('26. Built-in phrase detection respects exact complete phrase boundaries in search', () => {
    const { monitor, matches } = setupSearchMonitor();
    const { form, input } = createVerifiedSearchForm({ fieldName: 'q' });

    input.value = 'watch free educational courses online';
    monitor.handleDomEvent({
      type: 'submit',
      target: form as unknown as EventTarget,
      composedPath: () => [form as unknown as EventTarget],
    } as unknown as Event);

    assert.equal(matches.length, 0);
  });

  it('27. Safe custom keyword editing input inside extension UI is never treated as search', () => {
    const { monitor, matches } = setupSearchMonitor([makeKeyword('kw_1', 'bad query')]);
    const uiInput = mockDoc.createElement('input') as MockInputElement;
    uiInput.type = 'search';
    uiInput.setAttribute('data-kafaah-extension-ui', 'true');
    uiInput.value = 'bad query';
    mockDoc.body!.appendChild(uiInput);

    monitor.handleDomEvent({
      type: 'input',
      target: uiInput as unknown as EventTarget,
      composedPath: () => [uiInput as unknown as EventTarget],
    } as unknown as Event);
    clock.advanceBy(500);

    assert.equal(matches.length, 0);
  });
});

// ===========================================================================
// PART C — FOREGROUND LOCK STABILITY, FOCUS CHECKS & DIAGNOSTICS (12 tests)
// ===========================================================================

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
    storageService.get = async <T>(key: string, fallback: T): Promise<T> =>
      this.store.has(key) ? (structuredClone(this.store.get(key)) as T) : fallback;
    storageService.getMany = async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (this.store.has(k)) out[k] = structuredClone(this.store.get(k));
      }
      return out;
    };
    storageService.set = async <T>(key: string, value: T) => {
      this.store.set(key, structuredClone(value));
      return true;
    };
    storageService.setMany = async (entries: Record<string, unknown>) => {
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
  isSupported = () => true;
  async create(name: string, options: AlarmCreateOptions) {
    this.alarms.set(name, { name, scheduledTime: options.when ?? Date.now() + 60_000 });
  }
  async clear(name: string) {
    return this.alarms.delete(name);
  }
  async getAll() {
    return Array.from(this.alarms.values());
  }
}

class MemoryTabWindowAdapter implements TabWindowMonitorAdapter {
  tabs = new Map<number, TabStateInfo>();
  windows = new Map<number, WindowStateInfo>([
    [1, { id: 1, focused: true }],
    [2, { id: 2, focused: false }],
  ]);
  nextTabId = 500;
  supported = true;

  isSupported = () => this.supported;
  getLockPageUrl = (attemptId: string) =>
    `chrome-extension://ext-id${FOREGROUND_LOCK_LIMITS.LOCK_PAGE_PATH}?attemptId=${encodeURIComponent(attemptId)}`;

  async createLockTab(url: string) {
    const id = this.nextTabId++;
    for (const t of this.tabs.values()) t.active = false;
    const tab: TabStateInfo = { id, windowId: 1, active: true, url };
    this.tabs.set(id, tab);
    this.windows.set(1, { id: 1, focused: true });
    return { ...tab };
  }

  async updateLockTab(tabId: number, url: string) {
    const tab = this.tabs.get(tabId);
    if (!tab) return null;
    for (const t of this.tabs.values()) t.active = false;
    tab.active = true;
    tab.url = url;
    this.windows.set(tab.windowId, { id: tab.windowId, focused: true });
    return { ...tab };
  }

  async focusTabAndWindow(tabId: number, windowId = 1) {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    for (const t of this.tabs.values()) t.active = false;
    tab.active = true;
    this.windows.set(windowId, { id: windowId, focused: true });
    return true;
  }

  async closeTab(tabId: number) {
    this.tabs.delete(tabId);
  }

  async getTab(tabId: number) {
    const tab = this.tabs.get(tabId);
    return tab ? { ...tab } : null;
  }

  async getWindow(windowId: number) {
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

describe('Phase 4.1.1b Part C: Foreground Lock Stability, Focus Verification & Diagnostics', () => {
  const memoryStorage = new MemoryStorageHarness();
  let alarmAdapter: MemoryAlarmAdapter;
  let tabWindowAdapter: MemoryTabWindowAdapter;
  let sessionAdapter: MemorySessionAdapter;
  let diagnostics: DiagnosticRecorder;
  let vClock: VirtualWindowClock;
  let controller: ProtectionLockController;

  beforeEach(async () => {
    memoryStorage.install();
    alarmAdapter = new MemoryAlarmAdapter();
    tabWindowAdapter = new MemoryTabWindowAdapter();
    sessionAdapter = new MemorySessionAdapter();
    diagnostics = new DiagnosticRecorder(100);
    vClock = new VirtualWindowClock();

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
      diagnostics,
    });
    await controller.initialize();
  });

  afterEach(() => {
    controller.dispose();
    memoryStorage.uninstall();
  });

  const flushMicrotasks = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it('28. In-window DOM blur (pageVisible: true, windowHasFocus: false) is ignored when tab.active && window.focused', async () => {
    diagnostics.setEnabled(true);
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;

    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    vClock.advanceBy(1000);
    const blurHb = await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: false, // Simulate Omnibox / Find bar / extension popup focus
    });

    assert.equal(blurHb.state.attempt?.status, 'active');
    assert.equal(blurHb.state.attempt?.verifiedElapsedMs, 1000);
    const events = diagnostics.getSnapshot().events;
    assert.ok(events.some((e) => e.stage === 'lock_blur_ignored_same_window'));
  });

  it('29. DOM blur invalidates when owning window is unfocused/minimized or tabWindowAdapter cannot verify focus', async () => {
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    vClock.advanceBy(5000);
    await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    tabWindowAdapter.windows.set(1, { id: 1, focused: false });
    const unfocusedRes = await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: false,
    });

    assert.equal(unfocusedRes.state.attempt?.status, 'invalidated');
    assert.equal(unfocusedRes.state.attempt?.invalidationReason, 'window_unfocused');
    assert.equal(unfocusedRes.state.attempt?.verifiedElapsedMs, 0);

    const retry = await controller.retryForegroundAttempt({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    tabWindowAdapter.windows.set(1, { id: 1, focused: true });
    tabWindowAdapter.supported = false;
    vClock.advanceBy(2000);
    const blurredRes = await controller.processHeartbeat({
      attemptId: retry.state.attempt!.attemptId,
      senderTabId: retry.state.attempt!.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: false,
    });
    assert.equal(blurredRes.state.attempt?.status, 'invalidated');
    assert.equal(blurredRes.state.attempt?.invalidationReason, 'window_blurred');
    assert.equal(blurredRes.state.attempt?.verifiedElapsedMs, 0);
  });

  it('30. Transient WINDOW_ID_NONE does not invalidate if owning window refocuses within bounded grace window', async () => {
    diagnostics.setEnabled(true);
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    vClock.advanceBy(5000);
    await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    await controller.handleWindowFocusChanged(FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE);
    vClock.advanceBy(150);
    let mid = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(mid.state.attempt?.status, 'active');

    // Focus returns to window 1 before 400ms grace elapses
    await controller.handleWindowFocusChanged(1);
    vClock.advanceBy(400);
    await flushMicrotasks();

    mid = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(mid.state.attempt?.status, 'active');
    assert.equal(mid.state.attempt?.verifiedElapsedMs, 5000);
    const stages = diagnostics.getSnapshot().events.map((e) => e.stage);
    assert.ok(stages.includes('lock_focus_verification_started'));
    assert.ok(stages.includes('lock_focus_restored'));
  });

  it('31. Confirmed WINDOW_ID_NONE after 400ms grace expires invalidates with window_unfocused and resets progress to 0', async () => {
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    vClock.advanceBy(6000);
    await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    tabWindowAdapter.windows.set(1, { id: 1, focused: false });
    await controller.handleWindowFocusChanged(FOREGROUND_LOCK_LIMITS.WINDOW_ID_NONE);
    vClock.advanceBy(FOREGROUND_LOCK_LIMITS.WINDOW_FOCUS_GRACE_MS + 10);
    await flushMicrotasks();

    const after = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(after.state.attempt?.status, 'invalidated');
    assert.equal(after.state.attempt?.invalidationReason, 'window_unfocused');
    assert.equal(after.state.attempt?.verifiedElapsedMs, 0);
  });

  it('32. Switching directly to another browser window immediately invalidates without grace wait', async () => {
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    vClock.advanceBy(4000);
    await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    tabWindowAdapter.windows.set(1, { id: 1, focused: false });
    tabWindowAdapter.windows.set(2, { id: 2, focused: true });
    await controller.handleWindowFocusChanged(2);

    const after = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(after.state.attempt?.status, 'invalidated');
    assert.equal(after.state.attempt?.invalidationReason, 'window_unfocused');
    assert.equal(after.state.attempt?.verifiedElapsedMs, 0);
  });

  it('33. Tab switch, tab close, and tab navigation genuinely reset attempt progress to 0', async () => {
    const req1 = await controller.requestProtectionToggle(false);
    const a1 = req1.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: a1.attemptId,
      senderTabId: a1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    vClock.advanceBy(2000);
    await controller.processHeartbeat({
      attemptId: a1.attemptId,
      senderTabId: a1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    await controller.handleTabActivated({ tabId: 9999, windowId: 1 });
    let check = await controller.getForegroundLockState(a1.attemptId);
    assert.equal(check.state.attempt?.status, 'invalidated');
    assert.equal(check.state.attempt?.invalidationReason, 'tab_switched');
    assert.equal(check.state.attempt?.verifiedElapsedMs, 0);

    const r2 = await controller.retryForegroundAttempt({
      attemptId: a1.attemptId,
      senderTabId: a1.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    await controller.handleTabUpdated(r2.state.attempt!.tabId!, { url: 'https://example.com/' });
    check = await controller.getForegroundLockState(r2.state.attempt!.attemptId);
    assert.equal(check.state.attempt?.invalidationReason, 'tab_navigated');

    const r3 = await controller.retryForegroundAttempt({
      attemptId: r2.state.attempt!.attemptId,
      senderTabId: r2.state.attempt!.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    await controller.handleTabRemoved(r3.state.attempt!.tabId!);
    check = await controller.getForegroundLockState(r3.state.attempt!.attemptId);
    assert.equal(check.state.attempt?.invalidationReason, 'tab_closed');
    assert.equal(check.settings.protectionEnabled, true);
  });

  it('34. Tolerates 5s background timer jitter while still catching genuine >7.5s stale heartbeat gaps', async () => {
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    // 5000ms timer jitter is within 7500ms MAX_HEARTBEAT_GAP_MS
    vClock.advanceBy(5000);
    const jittered = await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(jittered.state.attempt?.status, 'active');
    assert.equal(jittered.state.attempt?.verifiedElapsedMs, 5000);

    // 8000ms gap exceeds 7500ms MAX_HEARTBEAT_GAP_MS -> invalidated
    vClock.advanceBy(8000);
    const stale = await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    assert.equal(stale.state.attempt?.status, 'invalidated');
    assert.equal(stale.state.attempt?.invalidationReason, 'heartbeat_stale');
    assert.equal(stale.state.attempt?.verifiedElapsedMs, 0);
  });

  it('35. Continuous 60s foreground verification completes cleanly and disables protection only at 100% completion', async () => {
    diagnostics.setEnabled(true);
    const req = await controller.requestProtectionToggle(false);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    for (let i = 0; i < 60; i += 1) {
      vClock.advanceBy(1000);
      await controller.processHeartbeat({
        attemptId: attempt.attemptId,
        senderTabId: attempt.tabId,
        senderWindowId: 1,
        pageVisible: true,
        windowHasFocus: true,
      });
    }

    const done = await controller.getForegroundLockState(attempt.attemptId);
    assert.equal(done.state.attempt?.status, 'completed');
    assert.equal(done.settings.protectionEnabled, false);
    assert.ok(
      diagnostics.getSnapshot().events.some((e) => e.stage === 'lock_completed')
    );
  });

  it('36. Lock diagnostics remain disabled by default with zero events recorded', async () => {
    assert.equal(diagnostics.isEnabled(), false);
    await controller.requestProtectionToggle(false);
    const snap = controller.getLockDiagnosticsSnapshot();
    assert.equal(snap.enabled, false);
    assert.equal(snap.totalRecorded, 0);
    assert.equal(snap.events.length, 0);
  });

  it('37. Enabled lock diagnostics emit lifecycle events without ever leaking keywords, target labels, or URLs', async () => {
    const res = await keywordRepository.add('sensitive custom phrase', 'Test', true);
    assert.equal(res.ok, true);
    const kwId = res.keywords.find((k) => k.phrase === 'sensitive custom phrase')!.id;

    diagnostics.setEnabled(true);
    const req = await controller.requestRemoveCustomKeyword(kwId);
    const attempt = req.foregroundAttempt!;
    await controller.registerLockView({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });
    vClock.advanceBy(1000);
    await controller.processHeartbeat({
      attemptId: attempt.attemptId,
      senderTabId: attempt.tabId,
      senderWindowId: 1,
      pageVisible: true,
      windowHasFocus: true,
    });

    const serialized = JSON.stringify(controller.getLockDiagnosticsSnapshot());
    assert.equal(serialized.includes('sensitive custom phrase'), false);
    assert.equal(serialized.includes('chrome-extension://'), false);
    assert.ok(serialized.includes('lock_attempt_started'));
    assert.ok(serialized.includes('lock_view_registered'));
    assert.ok(serialized.includes('lock_heartbeat_received'));
  });

  it('38. formatInvalidationReason produces accurate clear explanations across interruption causes', () => {
    assert.match(formatInvalidationReason('window_unfocused'), /lost focus or was minimized/i);
    assert.match(formatInvalidationReason('window_blurred'), /focus left/i);
    assert.match(formatInvalidationReason('heartbeat_stale'), /continuous foreground activity stopped/i);
    assert.match(formatInvalidationReason('tab_switched'), /switched to another tab/i);
    assert.match(formatInvalidationReason('page_hidden'), /became hidden/i);
  });
});
