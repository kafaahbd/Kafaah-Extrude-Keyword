import { EXTENSION_UI_ATTR, OVERLAY_HOST_ID } from '../shared/constants';

export interface ExtractedTextChunk {
  element: Element;
  text: string;
}

export type ScanRoot = Element | ShadowRoot;

export interface TextScanSession {
  root: ScanRoot;
  walker: TreeWalker;
  done: boolean;
  elementBuffers: Map<Element, string[]>;
  discoveredShadowRoots: ShadowRoot[];
  seenShadowRoots: WeakSet<ShadowRoot>;
}

export interface TextScanStepResult {
  chunks: ExtractedTextChunk[];
  discoveredShadowRoots: ShadowRoot[];
  done: boolean;
}

const IGNORED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SELECT',
  'OPTION',
  'TEXTAREA',
  'HEAD',
  'META',
  'LINK',
  'BASE',
]);

const PRIORITIZED_CONTAINER_SELECTOR = [
  'main',
  'article',
  '[role="main"]',
  '[role="article"]',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'a',
  'li',
  'blockquote',
  'figcaption',
  '[role="heading"]',
  'ytd-video-renderer',
  'ytd-rich-item-renderer',
].join(',');

const INLINE_TAGS = new Set([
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

function isHtmlInput(el: Element): el is HTMLInputElement {
  return typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement;
}

function isHtmlElement(el: Element): el is HTMLElement {
  return typeof HTMLElement !== 'undefined' && el instanceof HTMLElement;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function isInlineElement(el: Element): boolean {
  return INLINE_TAGS.has(el.tagName);
}

/**
 * Resolves a node or inline element to its nearest coherent block container
 * without crossing document/shadow boundaries or merging sibling paragraphs.
 */
export function resolveNearestBlockContainer(
  node: Node,
  boundary?: ScanRoot | null
): Element | null {
  let current: Element | null =
    node.nodeType === 1 ? (node as Element) : node.parentElement;

  while (current && current !== boundary) {
    if (!isInlineElement(current)) {
      return current;
    }
    const parent = current.parentElement;
    if (!parent || parent.tagName === 'HTML') {
      return current;
    }
    current = parent;
  }

  return current && current.nodeType === 1 ? (current as Element) : null;
}

/**
 * Determines if an element belongs to extension UI or non-content tags that must never be scanned.
 */
export function isIgnoredElement(el: Element): boolean {
  if (el.id === OVERLAY_HOST_ID || el.hasAttribute(EXTENSION_UI_ATTR)) {
    return true;
  }

  if (IGNORED_TAGS.has(el.tagName)) {
    return true;
  }

  if (isHtmlInput(el) || el.tagName === 'INPUT') {
    // Never inspect input values during page DOM scanning (SearchMonitor handles search inputs).
    return true;
  }

  if ((isHtmlElement(el) && el.isContentEditable) || el.getAttribute('contenteditable') === 'true') {
    return true;
  }

  return false;
}

/**
 * Visibility check using native Element.checkVisibility when supported,
 * explicitly handling display: contents containers whose CSS box is transparent
 * while their visible descendants remain rendered.
 */
export function isElementVisible(el: Element): boolean {
  if (el.hasAttribute('hidden')) {
    return false;
  }

  if (el.getAttribute('aria-hidden') === 'true') {
    return false;
  }

  const maybeCheckVisibility = (
    el as Element & {
      checkVisibility?: (options?: {
        checkOpacity?: boolean;
        checkVisibilityCSS?: boolean;
      }) => boolean;
    }
  ).checkVisibility;

  if (typeof maybeCheckVisibility === 'function') {
    try {
      const visible = maybeCheckVisibility.call(el, {
        checkOpacity: true,
        checkVisibilityCSS: true,
      });
      if (visible) {
        return true;
      }

      // checkVisibility() returns false for `display: contents` because it has no layout box,
      // even when its children are fully visible on screen.
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const computed = window.getComputedStyle(el);
        if (
          computed.display === 'contents' &&
          computed.visibility !== 'hidden' &&
          computed.opacity !== '0'
        ) {
          return true;
        }
      }
      return false;
    } catch {
      // Fallback to computed style inspection below.
    }
  }

  if (isHtmlElement(el)) {
    if (
      el.style.display === 'none' ||
      el.style.visibility === 'hidden' ||
      el.style.opacity === '0'
    ) {
      return false;
    }
  }

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'contents') {
        return style.visibility !== 'hidden' && style.opacity !== '0';
      }
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0'
      ) {
        return false;
      }
    } catch {
      return true;
    }
  }

  return true;
}

export function extractPageTitle(): string {
  return typeof document !== 'undefined' && typeof document.title === 'string'
    ? document.title.trim()
    : '';
}

function getOpenShadowRoot(el: Element): ShadowRoot | null {
  try {
    const sr = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (sr && sr.mode === 'open') {
      return sr;
    }
  } catch {
    // Closed or inaccessible shadow root.
  }
  return null;
}

function isScanRootConnected(root: ScanRoot): boolean {
  if ('isConnected' in root && typeof root.isConnected === 'boolean') {
    if (!root.isConnected) {
      return false;
    }
  }
  if (root.nodeType === 1) {
    const el = root as Element;
    return !isIgnoredElement(el) && isElementVisible(el);
  }
  // ShadowRoot (nodeType === 11): ensure host is visible and not extension UI.
  const host = (root as ShadowRoot).host;
  if (host) {
    return !isIgnoredElement(host) && isElementVisible(host);
  }
  return true;
}

/**
 * Creates a resumable TreeWalker session for incremental, non-truncating DOM extraction.
 */
export function createTextScanSession(root: ScanRoot): TextScanSession | null {
  if (!root || !isScanRootConnected(root)) {
    return null;
  }

  const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createTreeWalker !== 'function') {
    return null;
  }

  const seenShadowRoots = new WeakSet<ShadowRoot>();
  const discoveredShadowRoots: ShadowRoot[] = [];

  if (root.nodeType === 1) {
    const initialSr = getOpenShadowRoot(root as Element);
    if (initialSr) {
      seenShadowRoots.add(initialSr);
      discoveredShadowRoots.push(initialSr);
    }
  }

  const showElement = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_ELEMENT : 1;
  const showText = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
  const filterAccept = typeof NodeFilter !== 'undefined' ? NodeFilter.FILTER_ACCEPT : 1;
  const filterReject = typeof NodeFilter !== 'undefined' ? NodeFilter.FILTER_REJECT : 2;
  const filterSkip = typeof NodeFilter !== 'undefined' ? NodeFilter.FILTER_SKIP : 3;

  const walker = doc.createTreeWalker(root, showElement | showText, {
    acceptNode(node) {
      if (node.nodeType === 1) {
        const el = node as Element;
        if (isIgnoredElement(el) || !isElementVisible(el)) {
          return filterReject;
        }
        const openSr = getOpenShadowRoot(el);
        if (openSr && !seenShadowRoots.has(openSr)) {
          seenShadowRoots.add(openSr);
          discoveredShadowRoots.push(openSr);
        }
        return filterSkip;
      }

      if (node.nodeType === 3) {
        const value = node.nodeValue;
        if (!value || value.trim().length === 0) {
          return filterReject;
        }
        return filterAccept;
      }

      return filterSkip;
    },
  });

  return {
    root,
    walker,
    done: false,
    elementBuffers: new Map<Element, string[]>(),
    discoveredShadowRoots,
    seenShadowRoots,
  };
}

function isAncestorOfNode(candidate: Element, target: Node | null): boolean {
  let current: Node | null = target;
  while (current) {
    if (current === candidate) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

/**
 * Advances an active TextScanSession by up to `maxChunks` blocks or `maxDurationMs`
 * without splitting in-progress block containers or truncating the document.
 */
export function stepTextScanSession(
  session: TextScanSession,
  options: { maxChunks?: number; maxDurationMs?: number } = {}
): TextScanStepResult {
  const maxChunks = options.maxChunks ?? 250;
  const maxDurationMs = options.maxDurationMs ?? 12;

  if (session.done) {
    const shadowRoots = session.discoveredShadowRoots.splice(0);
    return { chunks: [], discoveredShadowRoots: shadowRoots, done: true };
  }

  const startedAt = nowMs();
  let currentNode: Node | null = null;
  let reachedEnd = false;

  while (true) {
    if (
      session.elementBuffers.size >= maxChunks ||
      (session.elementBuffers.size > 0 && nowMs() - startedAt >= maxDurationMs)
    ) {
      break;
    }

    currentNode = session.walker.nextNode();
    if (currentNode === null) {
      reachedEnd = true;
      break;
    }

    if (currentNode.nodeType !== 3) {
      continue;
    }

    const parent = currentNode.parentElement;
    if (!parent) {
      continue;
    }

    const blockOwner = findNearestBlockContainer(parent, session.root);
    if (!blockOwner) {
      continue;
    }

    let buffer = session.elementBuffers.get(blockOwner);
    if (!buffer) {
      buffer = [];
      session.elementBuffers.set(blockOwner, buffer);
    }

    const text = currentNode.nodeValue?.trim();
    if (text) {
      buffer.push(text);
    }
  }

  const chunks: ExtractedTextChunk[] = [];
  if (reachedEnd) {
    session.done = true;
    for (const [element, parts] of session.elementBuffers.entries()) {
      const combined = parts.join(' ').trim();
      if (combined.length > 0) {
        chunks.push({ element, text: combined });
      }
    }
    session.elementBuffers.clear();
  } else {
    // Only yield completed block containers that cannot receive additional inline text nodes.
    const anchor = session.walker.currentNode ?? currentNode;
    for (const [element, parts] of session.elementBuffers.entries()) {
      if (element === (session.root as Node) || isAncestorOfNode(element, anchor)) {
        continue;
      }
      session.elementBuffers.delete(element);
      const combined = parts.join(' ').trim();
      if (combined.length > 0) {
        chunks.push({ element, text: combined });
      }
    }

    // Safety guarantee: if all buffered blocks were open ancestors (e.g., giant single wrapper),
    // continue finishing the walker rather than returning empty non-done progress.
    if (chunks.length === 0 && session.elementBuffers.size >= maxChunks) {
      while ((currentNode = session.walker.nextNode()) !== null) {
        if (currentNode.nodeType !== 3 || !currentNode.parentElement) {
          continue;
        }
        const blockOwner = findNearestBlockContainer(currentNode.parentElement, session.root);
        if (!blockOwner) {
          continue;
        }
        let buffer = session.elementBuffers.get(blockOwner);
        if (!buffer) {
          buffer = [];
          session.elementBuffers.set(blockOwner, buffer);
        }
        const text = currentNode.nodeValue?.trim();
        if (text) {
          buffer.push(text);
        }
      }
      session.done = true;
      for (const [element, parts] of session.elementBuffers.entries()) {
        const combined = parts.join(' ').trim();
        if (combined.length > 0) {
          chunks.push({ element, text: combined });
        }
      }
      session.elementBuffers.clear();
    }
  }

  const discoveredShadowRoots = session.discoveredShadowRoots.splice(0);
  return {
    chunks,
    discoveredShadowRoots,
    done: session.done,
  };
}

/**
 * Extracts visible text chunks from a root subtree using TreeWalker while rejecting
 * hidden subtrees, scripts, styles, password inputs, and extension-owned UI.
 */
export function extractVisibleTextChunks(
  root: ScanRoot,
  maxChunks = 500
): ExtractedTextChunk[] {
  const session = createTextScanSession(root);
  if (!session) {
    return [];
  }

  if (!Number.isFinite(maxChunks)) {
    const allChunks: ExtractedTextChunk[] = [];
    while (!session.done) {
      const step = stepTextScanSession(session, {
        maxChunks: 500,
        maxDurationMs: Number.POSITIVE_INFINITY,
      });
      allChunks.push(...step.chunks);
    }
    return allChunks;
  }

  const chunks: ExtractedTextChunk[] = [];
  while (!session.done && chunks.length < maxChunks) {
    const step = stepTextScanSession(session, {
      maxChunks: Math.max(1, maxChunks - chunks.length),
      maxDurationMs: Number.POSITIVE_INFINITY,
    });
    for (const chunk of step.chunks) {
      chunks.push(chunk);
      if (chunks.length >= maxChunks) {
        return chunks;
      }
    }
  }

  return chunks;
}

/**
 * Selects prioritized semantic regions on initial full-page scans before scanning remaining body content.
 */
export function getPrioritizedContentRoots(doc: Document): Element[] {
  const body = doc.body;
  if (!body) {
    return [];
  }

  const prioritized: Element[] = [];
  const seen = new Set<Element>();

  const candidates = body.querySelectorAll(PRIORITIZED_CONTAINER_SELECTOR);
  for (const el of candidates) {
    if (isIgnoredElement(el) || !isElementVisible(el)) {
      continue;
    }

    // Skip elements whose ancestor is already queued in the prioritized set.
    let hasQueuedAncestor = false;
    let parent = el.parentElement;
    while (parent && parent !== body) {
      if (seen.has(parent)) {
        hasQueuedAncestor = true;
        break;
      }
      parent = parent.parentElement;
    }

    if (!hasQueuedAncestor) {
      seen.add(el);
      prioritized.push(el);
    }
  }

  return prioritized;
}

function findNearestBlockContainer(el: Element, boundary: ScanRoot): Element | null {
  let current: Element | null = el;
  while (current && current !== (boundary as Node)) {
    if (!isInlineElement(current)) {
      return current;
    }
    current = current.parentElement;
  }
  if (boundary.nodeType === 1) {
    return boundary as Element;
  }
  // When boundary is a ShadowRoot and the text node is inside an inline child directly
  // under the ShadowRoot, fall back to the top inline element inside the shadow tree.
  return el;
}
