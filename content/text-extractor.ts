import { EXTENSION_UI_ATTR, OVERLAY_HOST_ID } from '../shared/constants';

export interface ExtractedTextChunk {
  element: Element;
  text: string;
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

  if (el instanceof HTMLInputElement) {
    // Never inspect password or hidden inputs during page scanning.
    return true;
  }

  if (el instanceof HTMLElement && el.isContentEditable) {
    return true;
  }

  return false;
}

/**
 * Fast visibility check using native Element.checkVisibility when supported,
 * with safe style fallbacks for older engines.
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
      return maybeCheckVisibility.call(el, {
        checkOpacity: true,
        checkVisibilityCSS: true,
      });
    } catch {
      // Fallback to computed style inspection below.
    }
  }

  if (el instanceof HTMLElement) {
    if (el.style.display === 'none' || el.style.visibility === 'hidden') {
      return false;
    }
    try {
      const style = window.getComputedStyle(el);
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
  return typeof document.title === 'string' ? document.title.trim() : '';
}

/**
 * Extracts visible text chunks from a root subtree using TreeWalker while rejecting
 * hidden subtrees, scripts, styles, password inputs, and extension-owned UI.
 */
export function extractVisibleTextChunks(
  root: Element,
  maxChunks = 500
): ExtractedTextChunk[] {
  if (!root || !root.isConnected || isIgnoredElement(root) || !isElementVisible(root)) {
    return [];
  }

  const chunks: ExtractedTextChunk[] = [];
  const elementBuffers = new Map<Element, string[]>();

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (isIgnoredElement(el) || !isElementVisible(el)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      }

      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.nodeValue;
        if (!value || value.trim().length === 0) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }

      return NodeFilter.FILTER_SKIP;
    },
  });

  let currentNode: Node | null;
  while ((currentNode = walker.nextNode()) !== null) {
    if (currentNode.nodeType !== Node.TEXT_NODE) {
      continue;
    }

    const parent = currentNode.parentElement;
    if (!parent) {
      continue;
    }

    // Group inline child text under its nearest semantic block container so multi-word
    // phrases split across <strong>/<a>/<span> tags are still evaluated cleanly.
    const blockOwner = findNearestBlockContainer(parent, root);
    let buffer = elementBuffers.get(blockOwner);
    if (!buffer) {
      if (elementBuffers.size >= maxChunks) {
        break;
      }
      buffer = [];
      elementBuffers.set(blockOwner, buffer);
    }

    const text = currentNode.nodeValue?.trim();
    if (text) {
      buffer.push(text);
    }
  }

  for (const [element, parts] of elementBuffers.entries()) {
    const combined = parts.join(' ').trim();
    if (combined.length > 0) {
      chunks.push({ element, text: combined });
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

function findNearestBlockContainer(el: Element, boundary: Element): Element {
  let current: Element | null = el;
  while (current && current !== boundary) {
    if (!INLINE_TAGS.has(current.tagName)) {
      return current;
    }
    current = current.parentElement;
  }
  return boundary;
}
