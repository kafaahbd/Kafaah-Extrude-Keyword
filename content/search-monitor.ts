import type { TextSafetyEngine } from '../engine/text-safety-engine';
import { EXTENSION_UI_ATTR, OVERLAY_HOST_ID } from '../shared/constants';
import type { DetectionResult } from '../shared/types';

export type SearchMatchCallback = (detection: DetectionResult) => void;

const EXCLUDED_INPUT_TYPES = new Set([
  'password',
  'hidden',
  'email',
  'tel',
  'number',
  'checkbox',
  'radio',
  'file',
  'date',
  'datetime-local',
  'month',
  'week',
  'time',
  'color',
  'range',
]);

const SEARCH_FIELD_NAMES = new Set([
  'q',
  'query',
  'search',
  'search_query',
  'search-query',
  'keywords',
  'keyword',
  's',
  'term',
  'searchword',
  'field-keywords',
  'twotabsearchtextbox',
  'searchbox',
  'search-input',
  'searchinput',
]);

// Prevent false positives on login, contact, comment, checkout, and reporting forms.
const EXCLUDED_FORM_FIELD_RE =
  /\b(comment|reply|message|body|bio|description|feedback|report|contact|login|signin|username|user_name|password|passcode|otp|address|street|city|postal|zip|card|cvv|cvc|coupon|promo|email)\b/i;

// Multilingual search semantics (never relying exclusively on English).
const SEARCH_ATTR_HINT_RE =
  /(?:\bsearch(?:box|bar|input|field|query)?\b|খুঁজুন|অনুসন্ধান|بحث|recherch|busc|pesquis|suche|cari|ara\b|поиск|検索|搜索|검색)/i;

function isElementNode(value: unknown): value is Element {
  return Boolean(value && typeof value === 'object' && (value as Node).nodeType === 1);
}

function isHtmlInput(el: Element): el is HTMLInputElement {
  return (
    (typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement) ||
    el.tagName === 'INPUT'
  );
}

function isHtmlTextArea(el: Element): el is HTMLTextAreaElement {
  return (
    (typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement) ||
    el.tagName === 'TEXTAREA'
  );
}

function isHtmlForm(el: unknown): el is HTMLFormElement {
  return Boolean(
    el &&
      typeof el === 'object' &&
      ((typeof HTMLFormElement !== 'undefined' && el instanceof HTMLFormElement) ||
        (el as Element).tagName === 'FORM')
  );
}

function isEditableElement(el: Element): boolean {
  const attr = el.getAttribute?.('contenteditable');
  if (attr === '' || attr === 'true' || attr === 'plaintext-only') {
    return true;
  }
  return Boolean((el as HTMLElement).isContentEditable);
}

export class SearchMonitor {
  private readonly engine: TextSafetyEngine;
  private readonly onMatch: SearchMatchCallback;
  private enabled = true;
  private inputTimer: number | null = null;
  private active = false;

  constructor(engine: TextSafetyEngine, onMatch: SearchMatchCallback) {
    this.engine = engine;
    this.onMatch = onMatch;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  start(): void {
    if (this.active) {
      return;
    }
    this.active = true;

    // Window-level capture runs before document/element page handlers.
    window.addEventListener('input', this.handleInput, true);
    window.addEventListener('keydown', this.handleKeyDown, true);
    window.addEventListener('submit', this.handleSubmit, true);
    window.addEventListener('click', this.handleClick, true);
  }

  destroy(): void {
    if (!this.active) {
      return;
    }
    this.active = false;

    if (this.inputTimer !== null) {
      window.clearTimeout(this.inputTimer);
      this.inputTimer = null;
    }

    window.removeEventListener('input', this.handleInput, true);
    window.removeEventListener('keydown', this.handleKeyDown, true);
    window.removeEventListener('submit', this.handleSubmit, true);
    window.removeEventListener('click', this.handleClick, true);
  }

  /**
   * Exposed for tests that dispatch synthetic events directly.
   */
  handleDomEvent(event: Event): void {
    switch (event.type) {
      case 'input':
        this.handleInput(event);
        break;
      case 'keydown':
        this.handleKeyDown(event as KeyboardEvent);
        break;
      case 'submit':
        this.handleSubmit(event as SubmitEvent);
        break;
      case 'click':
        this.handleClick(event as MouseEvent);
        break;
      default:
        break;
    }
  }

  private isExtensionUiEvent(event: Event): boolean {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (isElementNode(node)) {
        if (node.id === OVERLAY_HOST_ID || node.hasAttribute(EXTENSION_UI_ATTR)) {
          return true;
        }
      }
    }
    if (isElementNode(event.target)) {
      return Boolean(
        event.target.closest?.(`#${OVERLAY_HOST_ID}, [${EXTENSION_UI_ATTR}="true"]`)
      );
    }
    return false;
  }

  private getResolvedEventTarget(event: Event): EventTarget | null {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.length > 0 && path[0]) {
      return path[0];
    }
    return event.target;
  }

  private readonly handleInput = (event: Event): void => {
    if (!this.enabled || this.engine.getActiveRuleCount() === 0 || this.isExtensionUiEvent(event)) {
      return;
    }

    const searchField = this.resolveSearchField(this.getResolvedEventTarget(event), event);
    if (!searchField) {
      return;
    }

    if (this.inputTimer !== null) {
      window.clearTimeout(this.inputTimer);
    }

    this.inputTimer = window.setTimeout(() => {
      this.inputTimer = null;
      if (!this.enabled) {
        return;
      }
      const query = this.readFieldValue(searchField);
      if (!query) {
        return;
      }
      const detection = this.engine.detectFirst(query, 'search_input');
      if (detection) {
        this.onMatch(detection);
      }
    }, 160);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (
      !this.enabled ||
      event.key !== 'Enter' ||
      this.engine.getActiveRuleCount() === 0 ||
      this.isExtensionUiEvent(event)
    ) {
      return;
    }

    const searchField = this.resolveSearchField(this.getResolvedEventTarget(event), event);
    if (!searchField) {
      return;
    }

    const query = this.readFieldValue(searchField);
    if (!query) {
      return;
    }

    const detection = this.engine.detectFirst(query, 'search_submit');
    if (detection) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.onMatch(detection);
    }
  };

  private readonly handleSubmit = (event: SubmitEvent): void => {
    if (!this.enabled || this.engine.getActiveRuleCount() === 0 || this.isExtensionUiEvent(event)) {
      return;
    }

    const target = this.getResolvedEventTarget(event);
    if (!isHtmlForm(target)) {
      return;
    }

    const searchField = this.findSearchFieldInContainer(target);
    if (!searchField) {
      return;
    }

    const query = this.readFieldValue(searchField);
    if (!query) {
      return;
    }

    const detection = this.engine.detectFirst(query, 'search_submit');
    if (detection) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.onMatch(detection);
    }
  };

  private readonly handleClick = (event: MouseEvent): void => {
    if (!this.enabled || this.engine.getActiveRuleCount() === 0 || this.isExtensionUiEvent(event)) {
      return;
    }

    const rawTarget = this.getResolvedEventTarget(event);
    if (!isElementNode(rawTarget)) {
      return;
    }

    // 1. Check search autocomplete/suggestion clicks linked to a search box.
    const suggestionEl = rawTarget.closest?.(
      '[role="option"], [role="listbox"] a, [role="listbox"] li, [role="listbox"] button, [aria-selected]'
    );
    if (suggestionEl) {
      const searchContext =
        suggestionEl.closest?.('form[role="search"], search, [role="search"]') ??
        this.findNearestSearchContextFromPath(event);
      const activeEl =
        typeof document !== 'undefined' ? (document.activeElement as Element | null) : null;
      const linkedField =
        (searchContext ? this.findSearchFieldInContainer(searchContext) : null) ??
        (activeEl ? this.resolveSearchField(activeEl) : null);

      if (linkedField) {
        const candidateText =
          (suggestionEl.textContent ?? '').trim() || this.readFieldValue(linkedField);
        const queryText = this.readFieldValue(linkedField);
        const detection =
          (candidateText ? this.engine.detectFirst(candidateText, 'search_submit') : null) ??
          (queryText ? this.engine.detectFirst(queryText, 'search_submit') : null);

        if (detection) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          this.onMatch(detection);
          return;
        }
      }
    }

    // 2. Check submit buttons and custom search buttons inside search containers.
    const button = rawTarget.closest?.(
      'button[type="submit"], input[type="submit"], button:not([type]), [role="button"][aria-label], [role="button"][title], search button, [role="search"] button, form[role="search"] button'
    );
    if (!button) {
      return;
    }

    if (
      button.getAttribute('role') === 'button' &&
      !button.closest?.('search, [role="search"], form[role="search"]')
    ) {
      const label = `${button.getAttribute('aria-label') ?? ''} ${button.getAttribute('title') ?? ''}`;
      if (!SEARCH_ATTR_HINT_RE.test(label)) {
        return;
      }
    }

    const searchContainer =
      button.closest?.('form') ??
      button.closest?.('search, [role="search"]') ??
      this.findNearestSearchContextFromPath(event);
    if (!searchContainer) {
      return;
    }

    const searchField = this.findSearchFieldInContainer(searchContainer);
    if (!searchField) {
      return;
    }

    const query = this.readFieldValue(searchField);
    if (!query) {
      return;
    }

    const detection = this.engine.detectFirst(query, 'search_submit');
    if (detection) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.onMatch(detection);
    }
  };

  private findNearestSearchContextFromPath(event: Event): Element | null {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (!isElementNode(node)) {
        continue;
      }
      const tag = node.tagName;
      const role = node.getAttribute?.('role');
      if (tag === 'FORM' || tag === 'SEARCH' || role === 'search') {
        return node;
      }
    }
    return null;
  }

  private resolveSearchField(target: EventTarget | null, event?: Event): HTMLElement | null {
    if (!isElementNode(target)) {
      return null;
    }

    if (target.closest?.(`#${OVERLAY_HOST_ID}, [${EXTENSION_UI_ATTR}="true"]`)) {
      return null;
    }

    if (isHtmlInput(target)) {
      const type = (target.type || 'text').toLowerCase();
      if (EXCLUDED_INPUT_TYPES.has(type)) {
        return null;
      }

      if (type === 'search') {
        return target;
      }

      if (target.getAttribute('role') === 'searchbox') {
        return target;
      }

      if (
        target.getAttribute('enterkeyhint')?.toLowerCase() === 'search' ||
        target.getAttribute('inputmode')?.toLowerCase() === 'search'
      ) {
        return target;
      }

      if (this.hasSearchSemantics(target, event)) {
        return target;
      }

      return null;
    }

    if (isHtmlTextArea(target) || isEditableElement(target)) {
      const role = target.getAttribute('role');
      if (role === 'searchbox') {
        return target as HTMLElement;
      }
      if (target.closest?.('form[role="search"], search, [role="search"]')) {
        return target as HTMLElement;
      }
      if (event) {
        const ctx = this.findNearestSearchContextFromPath(event);
        if (ctx && (ctx.tagName === 'SEARCH' || ctx.getAttribute?.('role') === 'search')) {
          return target as HTMLElement;
        }
      }
    }

    return null;
  }

  private hasSearchSemantics(input: HTMLInputElement, event?: Event): boolean {
    const name = (input.name ?? '').trim().toLowerCase();
    const id = (input.id ?? '').trim().toLowerCase();

    if (SEARCH_FIELD_NAMES.has(name) || SEARCH_FIELD_NAMES.has(id)) {
      return true;
    }

    if (input.closest?.('form[role="search"], search, [role="search"]')) {
      return true;
    }

    if (event) {
      const pathContext = this.findNearestSearchContextFromPath(event);
      if (
        pathContext &&
        (pathContext.tagName === 'SEARCH' || pathContext.getAttribute?.('role') === 'search')
      ) {
        return true;
      }
    }

    // Never classify explicit login/contact/comment/checkout fields as search boxes.
    const identityTokens = `${name} ${id} ${input.getAttribute('autocomplete') ?? ''}`.replace(
      /[_-]+/g,
      ' '
    );
    if (EXCLUDED_FORM_FIELD_RE.test(identityTokens)) {
      return false;
    }

    const ariaLabel = input.getAttribute('aria-label') ?? '';
    const placeholder = input.getAttribute('placeholder') ?? '';
    const title = input.getAttribute('title') ?? '';

    if (
      SEARCH_ATTR_HINT_RE.test(ariaLabel) ||
      SEARCH_ATTR_HINT_RE.test(placeholder) ||
      SEARCH_ATTR_HINT_RE.test(title)
    ) {
      return true;
    }

    const form = input.form;
    if (
      form &&
      SEARCH_ATTR_HINT_RE.test(
        `${form.action ?? ''} ${form.className ?? ''} ${form.id ?? ''} ${form.getAttribute('aria-label') ?? ''}`
      )
    ) {
      // Avoid flagging hidden/auxiliary text inputs inside search forms unless it's a combobox/search input.
      if (
        input.getAttribute('role') === 'combobox' ||
        input.hasAttribute('aria-autocomplete')
      ) {
        return true;
      }
    }

    return false;
  }

  private findSearchFieldInContainer(container: Element): HTMLElement | null {
    const candidates = container.querySelectorAll(
      'input, textarea, [role="searchbox"][contenteditable="true"], [role="searchbox"][contenteditable=""], [role="searchbox"][contenteditable="plaintext-only"]'
    );
    for (const candidate of candidates) {
      const resolved = this.resolveSearchField(candidate);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }

  private readFieldValue(field: HTMLElement): string {
    if (isHtmlInput(field)) {
      if ((field.type || '').toLowerCase() === 'password') {
        return '';
      }
      return field.value ?? '';
    }
    if (isHtmlTextArea(field)) {
      return field.value ?? '';
    }
    return field.textContent ?? '';
  }
}
