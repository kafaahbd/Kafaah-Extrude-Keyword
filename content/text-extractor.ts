import { EXTENSION_UI_ATTR, OVERLAY_HOST_ID } from '../shared/constants';

export interface ExtractedTextChunk {
  element: Element;
  text: string;
}

export type ScanRoot = Element | ShadowRoot;

interface ScanDomCache {
  styles: WeakMap<Element, CSSStyleDeclaration | null>;
  rects: WeakMap<Element, DOMRect | null>;
  selfVisible: WeakMap<Element, boolean>;
  treeVisible: WeakMap<Element, boolean>;
}

export interface TextScanSession {
  root: ScanRoot;
  walker: TreeWalker;
  done: boolean;
  elementBuffers: Map<Element, string[]>;
  pendingChunks: ExtractedTextChunk[];
  discoveredShadowRoots: ShadowRoot[];
  seenShadowRoots: WeakSet<ShadowRoot>;
  cache: ScanDomCache;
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

const INTERACTIVE_BOUNDARY_ROLES = new Set([
  'button',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'switch',
  'chip',
]);

const NAV_BOUNDARY_SELECTOR =
  'nav, menu, [role="navigation"], [role="menubar"], [role="menu"], [role="toolbar"], [role="tablist"], [role="listbox"]';

const PROSE_ANCESTOR_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'LI',
  'TD',
  'TH',
  'DT',
  'DD',
]);

const ITEMIFYING_DISPLAY_TYPES = new Set([
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
  'table-row',
]);

const NON_INLINE_DISPLAY_TYPES = new Set([
  'block',
  'inline-block',
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
  'table',
  'inline-table',
  'table-row',
  'table-cell',
  'table-caption',
  'list-item',
  'flow-root',
  'ruby',
  'none',
]);

function createScanDomCache(): ScanDomCache {
  return {
    styles: new WeakMap(),
    rects: new WeakMap(),
    selfVisible: new WeakMap(),
    treeVisible: new WeakMap(),
  };
}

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

function getCachedStyle(
  el: Element,
  cache?: ScanDomCache
): CSSStyleDeclaration | null {
  if (cache?.styles.has(el)) {
    return cache.styles.get(el) ?? null;
  }

  let computed: CSSStyleDeclaration | null = null;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      computed = window.getComputedStyle(el) ?? null;
    } catch {
      computed = null;
    }
  }

  if (cache) {
    cache.styles.set(el, computed);
  }
  return computed;
}

function getCachedRect(el: Element, cache?: ScanDomCache): DOMRect | null {
  if (cache?.rects.has(el)) {
    return cache.rects.get(el) ?? null;
  }

  let rect: DOMRect | null = null;
  const maybeRectFn = (el as Element & { getBoundingClientRect?: () => DOMRect })
    .getBoundingClientRect;
  if (typeof maybeRectFn === 'function') {
    try {
      rect = maybeRectFn.call(el) ?? null;
    } catch {
      rect = null;
    }
  }

  if (cache) {
    cache.rects.set(el, rect);
  }
  return rect;
}

function hasDetailedCssStyle(el: Element, style: CSSStyleDeclaration | null): boolean {
  if (!style) {
    return false;
  }
  if (typeof style.getPropertyValue === 'function') {
    return true;
  }
  if ((el as Element & { computedStyleOverride?: unknown }).computedStyleOverride) {
    return true;
  }
  return false;
}

function parsePxValue(raw: string | undefined | null): number | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  if (trimmed === '0') {
    return 0;
  }
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)px$/);
  if (!match) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function parseLengthOrPercent(raw: string): { value: number; unit: '%' | 'px' | 'other' } | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '0') {
    return { value: 0, unit: 'px' };
  }
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)(%|px|em|rem|vw|vh)?$/);
  if (!match) {
    return null;
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value)) {
    return null;
  }
  const unit = match[2] === '%' ? '%' : match[2] === 'px' || !match[2] ? 'px' : 'other';
  return { value, unit };
}

function isCollapsedClipRect(clipValue: string | undefined | null): boolean {
  if (!clipValue || typeof clipValue !== 'string') {
    return false;
  }
  const trimmed = clipValue.trim().toLowerCase();
  if (!trimmed || trimmed === 'auto' || trimmed === 'none') {
    return false;
  }
  const rectMatch = trimmed.match(/^rect\(([^)]+)\)$/);
  if (!rectMatch) {
    return false;
  }
  const parts = rectMatch[1]!
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length !== 4) {
    return false;
  }
  const nums = parts.map(parsePxValue);
  if (nums.some((v) => v === null)) {
    return false;
  }
  const [top, right, bottom, left] = nums as [number, number, number, number];
  if (bottom <= top || right <= left) {
    return true;
  }
  // Standard .sr-only pattern: rect(0, 0, 0, 0) or rect(1px, 1px, 1px, 1px)
  if (bottom - top <= 1 && right - left <= 1 && top <= 1 && left <= 1) {
    return true;
  }
  return false;
}

function isCollapsedClipPath(clipPathValue: string | undefined | null): boolean {
  if (!clipPathValue || typeof clipPathValue !== 'string') {
    return false;
  }
  const trimmed = clipPathValue.trim().toLowerCase();
  if (!trimmed || trimmed === 'none') {
    return false;
  }

  const insetMatch = trimmed.match(/^inset\(([^)]+)\)$/);
  if (insetMatch) {
    const rawArgs = insetMatch[1]!.split(/\bround\b/i)[0]!.trim();
    const tokens = rawArgs.split(/\s+/).filter(Boolean);
    const parsed = tokens.map(parseLengthOrPercent);
    if (parsed.length > 0 && parsed.every((p) => p !== null)) {
      const vals = parsed as Array<{ value: number; unit: '%' | 'px' | 'other' }>;
      type ParsedVal = { value: number; unit: '%' | 'px' | 'other' };
      const toFour = (): [ParsedVal, ParsedVal, ParsedVal, ParsedVal] => {
        if (vals.length === 1) return [vals[0]!, vals[0]!, vals[0]!, vals[0]!];
        if (vals.length === 2) return [vals[0]!, vals[1]!, vals[0]!, vals[1]!];
        if (vals.length === 3) return [vals[0]!, vals[1]!, vals[2]!, vals[1]!];
        return [vals[0]!, vals[1]!, vals[2]!, vals[3]!];
      };
      const [t, r, b, l] = toFour();
      if (t.unit === '%' && b.unit === '%' && t.value + b.value >= 100) {
        return true;
      }
      if (l.unit === '%' && r.unit === '%' && l.value + r.value >= 100) {
        return true;
      }
    }
  }

  if (/^circle\(\s*0(?:px|%|em|rem)?(?:\s|$)/.test(trimmed)) {
    return true;
  }

  if (
    /^ellipse\(\s*0(?:px|%|em|rem)?\b/.test(trimmed) ||
    /^ellipse\([^)]*\s+0(?:px|%|em|rem)?(?:\s|\))/.test(trimmed)
  ) {
    return true;
  }

  const polyMatch = trimmed.match(/^polygon\(([^)]+)\)$/);
  if (polyMatch) {
    const vertices = polyMatch[1]!
      .split(',')
      .map((pair) => pair.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    if (vertices.length > 0 && new Set(vertices).size <= 1) {
      return true;
    }
  }

  return false;
}

function getInlineStyleRecord(el: Element): Partial<Record<string, string>> | null {
  const candidate = (el as Element & { style?: Partial<Record<string, string>> }).style;
  return candidate && typeof candidate === 'object' ? candidate : null;
}

function isOverflowClipped(
  computed: CSSStyleDeclaration | null,
  inlineStyle: Partial<Record<string, string>> | null
): { clipX: boolean; clipY: boolean; clipAny: boolean } {
  const overflow = (computed?.overflow ?? inlineStyle?.overflow ?? '').toLowerCase();
  const overflowX = (
    computed?.overflowX ??
    inlineStyle?.overflowX ??
    overflow
  ).toLowerCase();
  const overflowY = (
    computed?.overflowY ??
    inlineStyle?.overflowY ??
    overflow
  ).toLowerCase();

  const clipX =
    overflowX === 'hidden' ||
    overflowX === 'clip' ||
    overflow === 'hidden' ||
    overflow === 'clip';
  const clipY =
    overflowY === 'hidden' ||
    overflowY === 'clip' ||
    overflow === 'hidden' ||
    overflow === 'clip';

  return { clipX, clipY, clipAny: clipX || clipY };
}

function isDirectChildOfProseBlock(el: Element): boolean {
  const parent = el.parentElement;
  return Boolean(parent && PROSE_ANCESTOR_TAGS.has(parent.tagName));
}

function isInlineElementWithCache(el: Element, cache?: ScanDomCache): boolean {
  if (!INLINE_TAGS.has(el.tagName)) {
    return false;
  }

  const role = el.getAttribute?.('role')?.toLowerCase();
  if (role && INTERACTIVE_BOUNDARY_ROLES.has(role)) {
    return false;
  }

  const computed = getCachedStyle(el, cache);
  const inlineStyle = getInlineStyleRecord(el);
  const explicitOrComputedDisplay = (
    inlineStyle?.display ||
    computed?.display ||
    ''
  ).toLowerCase();

  if (explicitOrComputedDisplay) {
    if (explicitOrComputedDisplay === 'contents') {
      // Transparent layout wrapper preserves inline flow only when parent is not a flex/grid/nav boundary.
    } else if (explicitOrComputedDisplay === 'block') {
      // Minimal test mocks default every unstyled element's getComputedStyle().display to 'block'.
      // Respect 'block' whenever inline style set it OR full CSSStyleDeclaration / explicit override is present.
      if (inlineStyle?.display === 'block' || hasDetailedCssStyle(el, computed)) {
        return false;
      }
    } else if (NON_INLINE_DISPLAY_TYPES.has(explicitOrComputedDisplay)) {
      return false;
    }
  }

  const parent = el.parentElement;
  if (parent) {
    const parentStyle = getCachedStyle(parent, cache);
    const parentInline = getInlineStyleRecord(parent);
    const parentDisplay = (
      parentInline?.display ||
      parentStyle?.display ||
      ''
    ).toLowerCase();
    if (ITEMIFYING_DISPLAY_TYPES.has(parentDisplay)) {
      // Flex and grid children are independent visual items rather than inline text flow.
      return false;
    }
  }

  if (el.tagName === 'A' && !isDirectChildOfProseBlock(el)) {
    if (el.closest?.(NAV_BOUNDARY_SELECTOR)) {
      return false;
    }
  }

  return true;
}

export function isInlineElement(el: Element): boolean {
  return isInlineElementWithCache(el);
}

/**
 * Resolves a node or inline element to its nearest coherent block or visual-item container
 * without crossing document/shadow boundaries or merging sibling UI/grid/flex blocks.
 */
export function resolveNearestBlockContainer(
  node: Node,
  boundary?: ScanRoot | null
): Element | null {
  let current: Element | null =
    node.nodeType === 1 ? (node as Element) : node.parentElement;

  while (current && current !== boundary) {
    if (!isInlineElementWithCache(current)) {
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

function isSingleElementRendered(
  el: Element,
  cache: ScanDomCache | undefined,
  includeFontSizeZero: boolean
): boolean {
  if (cache?.selfVisible.has(el) && includeFontSizeZero) {
    return cache.selfVisible.get(el)!;
  }

  const checkCore = (): { visible: boolean; zeroFontOnly: boolean } => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
      return { visible: false, zeroFontOnly: false };
    }

    const inlineStyle = getInlineStyleRecord(el);
    if (inlineStyle) {
      if (
        inlineStyle.display === 'none' ||
        inlineStyle.visibility === 'hidden' ||
        inlineStyle.visibility === 'collapse' ||
        inlineStyle.opacity === '0'
      ) {
        return { visible: false, zeroFontOnly: false };
      }
      if (
        isCollapsedClipRect(inlineStyle.clip) ||
        isCollapsedClipPath(inlineStyle.clipPath)
      ) {
        return { visible: false, zeroFontOnly: false };
      }
    }

    const computed = getCachedStyle(el, cache);
    const display = (computed?.display || inlineStyle?.display || '').toLowerCase();
    const visibility = (computed?.visibility || inlineStyle?.visibility || '').toLowerCase();
    const opacityRaw = computed?.opacity ?? inlineStyle?.opacity;

    if (display === 'none' || visibility === 'hidden' || visibility === 'collapse') {
      return { visible: false, zeroFontOnly: false };
    }

    if (opacityRaw !== undefined && opacityRaw !== '') {
      const opacityNum = Number(opacityRaw);
      if (Number.isFinite(opacityNum) && opacityNum <= 0) {
        return { visible: false, zeroFontOnly: false };
      }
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
        const nativeVisible = maybeCheckVisibility.call(el, {
          checkOpacity: true,
          checkVisibilityCSS: true,
        });
        if (!nativeVisible && display !== 'contents') {
          return { visible: false, zeroFontOnly: false };
        }
      } catch {
        // Ignore mock checkVisibility failures and continue computed style checks.
      }
    }

    if (
      isCollapsedClipRect(computed?.clip) ||
      isCollapsedClipPath(computed?.clipPath)
    ) {
      return { visible: false, zeroFontOnly: false };
    }

    if (display === 'contents') {
      return { visible: true, zeroFontOnly: false };
    }

    const { clipX, clipY, clipAny } = isOverflowClipped(computed, inlineStyle);
    const h = parsePxValue(computed?.height ?? inlineStyle?.height);
    const maxH = parsePxValue(computed?.maxHeight ?? inlineStyle?.maxHeight);
    const w = parsePxValue(computed?.width ?? inlineStyle?.width);
    const maxW = parsePxValue(computed?.maxWidth ?? inlineStyle?.maxWidth);

    if (clipY && (h === 0 || maxH === 0)) {
      return { visible: false, zeroFontOnly: false };
    }
    if (clipX && (w === 0 || maxW === 0)) {
      return { visible: false, zeroFontOnly: false };
    }

    const position = (computed?.position || inlineStyle?.position || '').toLowerCase();
    if (
      clipAny &&
      w !== null &&
      w <= 1 &&
      h !== null &&
      h <= 1 &&
      (position === 'absolute' || position === 'fixed')
    ) {
      return { visible: false, zeroFontOnly: false };
    }

    if (position === 'absolute' || position === 'fixed') {
      const leftPx = parsePxValue(computed?.left ?? inlineStyle?.left);
      const rightPx = parsePxValue(computed?.right ?? inlineStyle?.right);
      const topPx = parsePxValue(computed?.top ?? inlineStyle?.top);
      if (
        (leftPx !== null && leftPx <= -1000) ||
        (rightPx !== null && rightPx >= 9999) ||
        (topPx !== null && topPx <= -1000)
      ) {
        return { visible: false, zeroFontOnly: false };
      }
    }

    const textIndentPx = parsePxValue(computed?.textIndent ?? inlineStyle?.textIndent);
    if (textIndentPx !== null && textIndentPx <= -1000) {
      return { visible: false, zeroFontOnly: false };
    }

    if (el.tagName !== 'HTML' && el.tagName !== 'BODY') {
      const rect = getCachedRect(el, cache);
      if (rect) {
        if (clipY && rect.height <= 0) {
          return { visible: false, zeroFontOnly: false };
        }
        if (clipX && rect.width <= 0) {
          return { visible: false, zeroFontOnly: false };
        }
        if (clipAny && rect.width <= 1 && rect.height <= 1) {
          return { visible: false, zeroFontOnly: false };
        }
        let hasElementChildren = false;
        const childrenProp = (el as Element & { children?: HTMLCollection }).children;
        if (childrenProp !== undefined) {
          hasElementChildren = childrenProp.length > 0;
        } else {
          for (let i = 0; i < el.childNodes.length; i += 1) {
            if (el.childNodes[i]?.nodeType === 1) {
              hasElementChildren = true;
              break;
            }
          }
        }
        if (rect.width <= 0 && rect.height <= 0 && (clipAny || !hasElementChildren)) {
          return { visible: false, zeroFontOnly: false };
        }

        if (position === 'fixed' || position === 'absolute') {
          if (rect.right <= -50) {
            return { visible: false, zeroFontOnly: false };
          }
          if (position === 'fixed') {
            const vw =
              typeof window !== 'undefined' && typeof window.innerWidth === 'number'
                ? window.innerWidth
                : 0;
            const vh =
              typeof window !== 'undefined' && typeof window.innerHeight === 'number'
                ? window.innerHeight
                : 0;
            if (rect.bottom <= 0 || rect.right <= 0) {
              return { visible: false, zeroFontOnly: false };
            }
            if ((vw > 0 && rect.left >= vw + 50) || (vh > 0 && rect.top >= vh + 50)) {
              return { visible: false, zeroFontOnly: false };
            }
          } else {
            const scrollY =
              typeof window !== 'undefined' && typeof window.scrollY === 'number'
                ? window.scrollY
                : 0;
            if (rect.bottom + scrollY <= -200) {
              return { visible: false, zeroFontOnly: false };
            }
          }
        }
      }
    }

    const fontSizePx = parsePxValue(computed?.fontSize ?? inlineStyle?.fontSize);
    if (fontSizePx === 0) {
      return { visible: false, zeroFontOnly: true };
    }

    return { visible: true, zeroFontOnly: false };
  };

  const result = checkCore();
  if (result.zeroFontOnly) {
    return !includeFontSizeZero;
  }

  if (cache) {
    cache.selfVisible.set(el, result.visible);
  }
  return result.visible;
}

function isElementVisibleWithCache(
  el: Element,
  cache?: ScanDomCache,
  includeSelfFontSizeZero = true
): boolean {
  if (includeSelfFontSizeZero && cache?.treeVisible.has(el)) {
    return cache.treeVisible.get(el)!;
  }

  const chain: Element[] = [];
  let current: Element | null = el;
  let visible = true;

  while (current) {
    if (cache?.treeVisible.has(current)) {
      visible = cache.treeVisible.get(current)!;
      break;
    }
    chain.push(current);
    const checkFontZero = includeSelfFontSizeZero && current === el;
    if (!isSingleElementRendered(current, cache, checkFontZero)) {
      visible = false;
      break;
    }
    current = current.parentElement;
  }

  if (cache && includeSelfFontSizeZero) {
    if (!visible) {
      for (const item of chain) {
        cache.treeVisible.set(item, false);
      }
    } else {
      for (const item of chain) {
        if (item === el) {
          cache.treeVisible.set(item, true);
        }
      }
    }
  }

  return visible;
}

/**
 * Visibility check using native Element.checkVisibility plus CSS clipping,
 * overflow-collapsed boxes, sr-only patterns, offscreen positioning,
 * and ancestor visibility while preserving visible descendants inside display: contents.
 */
export function isElementVisible(el: Element): boolean {
  return isElementVisibleWithCache(el);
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

function isScanRootConnected(root: ScanRoot, cache?: ScanDomCache): boolean {
  if ('isConnected' in root && typeof root.isConnected === 'boolean') {
    if (!root.isConnected) {
      return false;
    }
  }
  if (root.nodeType === 1) {
    const el = root as Element;
    return !isIgnoredElement(el) && isElementVisibleWithCache(el, cache);
  }
  const host = (root as ShadowRoot).host;
  if (host) {
    return !isIgnoredElement(host) && isElementVisibleWithCache(host, cache);
  }
  return true;
}

/**
 * Creates a resumable TreeWalker session for incremental, non-truncating DOM extraction.
 */
export function createTextScanSession(root: ScanRoot): TextScanSession | null {
  const cache = createScanDomCache();
  if (!root || !isScanRootConnected(root, cache)) {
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
        if (isIgnoredElement(el) || !isElementVisibleWithCache(el, cache, false)) {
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
        const parent = node.parentElement;
        if (parent && !isSingleElementRendered(parent, cache, true)) {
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
    pendingChunks: [],
    discoveredShadowRoots,
    seenShadowRoots,
    cache,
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

function appendTextToSessionBuffers(
  session: TextScanSession,
  textNode: Node
): void {
  const parent = textNode.parentElement;
  if (!parent) {
    return;
  }

  const blockOwner = findNearestBlockContainer(parent, session.root, session.cache);
  if (!blockOwner) {
    return;
  }

  // If a child block starts inside an already-buffered ancestor container, flush the ancestor's
  // pre-block inline segment separately so text before and after the child block never merges.
  for (const [bufferedEl, parts] of session.elementBuffers.entries()) {
    if (bufferedEl !== blockOwner && isAncestorOfNode(bufferedEl, blockOwner)) {
      session.elementBuffers.delete(bufferedEl);
      const combined = parts.join(' ').trim();
      if (combined.length > 0) {
        session.pendingChunks.push({ element: bufferedEl, text: combined });
      }
    }
  }

  let buffer = session.elementBuffers.get(blockOwner);
  if (!buffer) {
    buffer = [];
    session.elementBuffers.set(blockOwner, buffer);
  }

  const text = textNode.nodeValue?.trim();
  if (text) {
    buffer.push(text);
  }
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

  if (session.done && session.pendingChunks.length === 0) {
    const shadowRoots = session.discoveredShadowRoots.splice(0);
    return { chunks: [], discoveredShadowRoots: shadowRoots, done: true };
  }

  const startedAt = nowMs();
  let currentNode: Node | null = null;
  let reachedEnd = session.done;

  while (!reachedEnd) {
    const bufferedCount = session.elementBuffers.size + session.pendingChunks.length;
    if (
      bufferedCount >= maxChunks ||
      (bufferedCount > 0 && nowMs() - startedAt >= maxDurationMs)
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

    appendTextToSessionBuffers(session, currentNode);
  }

  const chunks: ExtractedTextChunk[] = session.pendingChunks.splice(0);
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

    if (chunks.length === 0 && session.elementBuffers.size >= maxChunks) {
      while ((currentNode = session.walker.nextNode()) !== null) {
        if (currentNode.nodeType !== 3) {
          continue;
        }
        appendTextToSessionBuffers(session, currentNode);
      }
      chunks.push(...session.pendingChunks.splice(0));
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
    done: session.done && session.pendingChunks.length === 0,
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

  const cache = createScanDomCache();
  const prioritized: Element[] = [];
  const seen = new Set<Element>();

  const candidates = body.querySelectorAll(PRIORITIZED_CONTAINER_SELECTOR);
  for (const el of candidates) {
    if (isIgnoredElement(el) || !isElementVisibleWithCache(el, cache)) {
      continue;
    }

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

function findNearestBlockContainer(
  el: Element,
  boundary: ScanRoot,
  cache?: ScanDomCache
): Element | null {
  let current: Element | null = el;
  while (current && current !== (boundary as Node)) {
    if (!isInlineElementWithCache(current, cache)) {
      return current;
    }
    current = current.parentElement;
  }
  if (boundary.nodeType === 1) {
    return boundary as Element;
  }
  return el;
}
