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
  'url',
]);

const EXPLICIT_SEARCH_FIELD_NAMES = new Set([
  'search',
  'search_query',
  'search-query',
  'searchword',
  'field-keywords',
  'twotabsearchtextbox',
  'searchbox',
  'search-input',
  'searchinput',
]);

const AMBIGUOUS_SEARCH_FIELD_NAMES = new Set([
  'q',
  'query',
  's',
  'term',
  'keyword',
  'keywords',
]);

// Prevent false positives on login, contact, comment, checkout, reporting, and filter forms.
const EXCLUDED_FORM_FIELD_RE =
  /\b(comment|comments|reply|message|body|bio|description|feedback|report|reporting|abuse|complaint|contact|login|signin|sign-in|signup|sign-up|register|auth|username|user_name|password|passcode|otp|address|street|city|postal|zip|card|cvv|cvc|coupon|promo|email|billing|payment|checkout|shipping|subject|reason|filter|filters)\b/i;

const EXCLUDED_FORM_CONTEXT_RE =
  /\b(login|signin|sign-in|signup|sign-up|register|auth|comment|comments|reply|contact|feedback|support|report|reporting|abuse|complaint|checkout|billing|payment|shipping|account|profile|settings|password|passcode|otp|subscribe|newsletter|filter|filters)\b/i;

const SEARCH_FORM_ACTION_RE =
  /(?:^|\/)(?:search|find|results|query|explore|lookup)(?:[/?#.]|$)|[?&](?:q|query|search|search_query|s)=/i;

// Multilingual search semantics (never relying exclusively on English).
const SEARCH_ATTR_HINT_RE =
  /(?:\bsearch(?:box|bar|input|field|query|site)?\b|খুঁজুন|অনুসন্ধান|بحث|recherch|busc|pesquis|suche|cari|ara\b|поиск|検索|搜索|검색)/i;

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

function normalizeTokenText(raw: string): string {
  return raw.replace(/[_-]+/g, ' ').trim();
}

export class SearchMonitor {
  private readonly engine: TextSafetyEngine;
  private readonly onMatch: SearchMatchCallback;
  private enabled = true;
  private inputTimer: number | null = null;
  private timerGeneration = 0;
  private pendingSearchField: HTMLElement | null = null;
  private active = false;
  private destroyed = false;

  constructor(engine: TextSafetyEngine, onMatch: SearchMatchCallback) {
    this.engine = engine;
    this.onMatch = onMatch;
  }

  private clearPendingInputTimer(): void {
    this.timerGeneration += 1;
    this.pendingSearchField = null;
    if (this.inputTimer !== null) {
      window.clearTimeout(this.inputTimer);
      this.inputTimer = null;
    }
  }

  setEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (!next || this.enabled !== next) {
      this.clearPendingInputTimer();
    }
    this.enabled = next;
  }

  start(): void {
    if (this.active) {
      return;
    }
    this.active = true;
    this.destroyed = false;

    // Window-level capture runs before document/element page handlers.
    window.addEventListener('input', this.handleInput, true);
    window.addEventListener('keydown', this.handleKeyDown, true);
    window.addEventListener('submit', this.handleSubmit, true);
    window.addEventListener('click', this.handleClick, true);
  }

  destroy(): void {
    this.destroyed = true;
    this.clearPendingInputTimer();

    if (!this.active) {
      return;
    }
    this.active = false;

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
    if (
      this.destroyed ||
      !this.enabled ||
      this.engine.getActiveRuleCount() === 0 ||
      this.isExtensionUiEvent(event)
    ) {
      return;
    }

    const searchField = this.resolveSearchField(this.getResolvedEventTarget(event), event);
    if (!searchField) {
      return;
    }

    this.clearPendingInputTimer();
    const scheduledGeneration = this.timerGeneration;
    this.pendingSearchField = searchField;

    this.inputTimer = window.setTimeout(() => {
      this.inputTimer = null;
      const targetField = this.pendingSearchField;
      this.pendingSearchField = null;
      if (
        this.destroyed ||
        !this.enabled ||
        scheduledGeneration !== this.timerGeneration ||
        !targetField
      ) {
        return;
      }
      const query = this.readFieldValue(targetField);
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
      this.destroyed ||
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
    if (
      this.destroyed ||
      !this.enabled ||
      this.engine.getActiveRuleCount() === 0 ||
      this.isExtensionUiEvent(event)
    ) {
      return;
    }

    const target = this.getResolvedEventTarget(event);
    if (!isHtmlForm(target) || !this.isVerifiedSearchForm(target)) {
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
    if (
      this.destroyed ||
      !this.enabled ||
      this.engine.getActiveRuleCount() === 0 ||
      this.isExtensionUiEvent(event)
    ) {
      return;
    }

    const rawTarget = this.getResolvedEventTarget(event);
    if (!isElementNode(rawTarget)) {
      return;
    }

    // 1. Check search autocomplete/suggestion clicks strictly bound to a verified search box/context.
    const suggestionEl = rawTarget.closest?.(
      '[role="option"], [role="listbox"] a, [role="listbox"] li, [role="listbox"] button'
    );
    if (suggestionEl) {
      const linkedField = this.resolveSuggestionLinkedSearchField(suggestionEl, event);
      if (linkedField) {
        const optionText = (suggestionEl.textContent ?? '').trim();
        const fieldQuery = this.readFieldValue(linkedField);
        const candidateText = optionText || fieldQuery;
        const detection =
          (candidateText ? this.engine.detectFirst(candidateText, 'search_submit') : null) ??
          (fieldQuery ? this.engine.detectFirst(fieldQuery, 'search_submit') : null);

        if (detection) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          this.onMatch(detection);
          return;
        }
      }
    }

    // 2. Check submit buttons and custom search buttons inside verified search containers.
    const button = rawTarget.closest?.(
      'button[type="submit"], input[type="submit"], button:not([type]), [role="button"][aria-label], [role="button"][title], search button, [role="search"] button, form[role="search"] button'
    );
    if (!button) {
      return;
    }

    const buttonLabel = `${button.getAttribute?.('aria-label') ?? ''} ${button.getAttribute?.('title') ?? ''}`;
    const hasSearchButtonHint = SEARCH_ATTR_HINT_RE.test(buttonLabel);

    if (
      button.getAttribute?.('role') === 'button' &&
      !button.closest?.('search, [role="search"], form[role="search"]') &&
      !hasSearchButtonHint
    ) {
      return;
    }

    const candidateContainer =
      this.findVerifiedSearchContextFromPath(event) ??
      button.closest?.('search, [role="search"]') ??
      button.closest?.('form') ??
      null;

    if (!candidateContainer) {
      return;
    }

    const containerVerified =
      this.isVerifiedSearchContainer(candidateContainer) || hasSearchButtonHint;
    if (!containerVerified) {
      return;
    }

    const searchField = this.findSearchFieldInContainer(candidateContainer);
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

  private resolveSuggestionLinkedSearchField(
    suggestionEl: Element,
    event: Event
  ): HTMLElement | null {
    const directContext =
      suggestionEl.closest?.('search, [role="search"], form[role="search"]') ??
      this.findVerifiedSearchContextFromPath(event);
    if (directContext) {
      const containedField = this.findSearchFieldInContainer(directContext);
      if (containedField) {
        return containedField;
      }
    }

    // Detached autocomplete popups (e.g. body-level listbox) linked via aria-controls/aria-owns
    // or actively driven by a verified combobox/search input.
    const listbox = suggestionEl.closest?.('[role="listbox"]');
    const listboxId = listbox?.id;

    if (listboxId && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      try {
        const controllers = document.querySelectorAll('[aria-controls], [aria-owns]');
        for (let i = 0; i < controllers.length; i += 1) {
          const ctrl = controllers[i];
          if (!ctrl) continue;
          const ids = `${ctrl.getAttribute('aria-controls') ?? ''} ${ctrl.getAttribute('aria-owns') ?? ''}`.trim();
          if (ids && ids.split(/\s+/).includes(listboxId)) {
            const linked = this.resolveSearchField(ctrl);
            if (linked) {
              return linked;
            }
          }
        }
      } catch {
        // Ignore malformed DOM queries.
      }
    }

    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as Element | null) : null;
    if (!activeEl) {
      return null;
    }
    const activeSearchField = this.resolveSearchField(activeEl);
    if (!activeSearchField) {
      return null;
    }

    const controlledIds = `${activeSearchField.getAttribute('aria-controls') ?? ''} ${activeSearchField.getAttribute('aria-owns') ?? ''}`.trim();

    if (listboxId && controlledIds && controlledIds.split(/\s+/).includes(listboxId)) {
      return activeSearchField;
    }

    const isComboboxInput =
      activeSearchField.getAttribute('role') === 'combobox' ||
      activeSearchField.hasAttribute('aria-autocomplete') ||
      Boolean(
        activeSearchField.closest?.('search, [role="search"], form[role="search"]')
      );

    return isComboboxInput ? activeSearchField : null;
  }

  private findVerifiedSearchContextFromPath(event: Event): Element | null {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (!isElementNode(node)) {
        continue;
      }
      if (this.isVerifiedSearchContainer(node)) {
        return node;
      }
    }
    return null;
  }

  private isExcludedForm(form: Element): boolean {
    if (form.getAttribute?.('role')?.toLowerCase() === 'search') {
      return false;
    }

    try {
      const hasPassword = form.querySelectorAll?.('input[type="password"]')?.length > 0;
      if (hasPassword) {
        return true;
      }
    } catch {
      // Ignore querySelectorAll errors on custom elements.
    }

    const action = (form as HTMLFormElement).action ?? form.getAttribute?.('action') ?? '';
    const descriptor = normalizeTokenText(
      `${action} ${form.id ?? ''} ${form.className ?? ''} ${form.getAttribute?.('name') ?? ''} ${form.getAttribute?.('aria-label') ?? ''} ${form.getAttribute?.('data-testid') ?? ''}`
    );

    if (descriptor && EXCLUDED_FORM_CONTEXT_RE.test(descriptor)) {
      return true;
    }

    return false;
  }

  private isVerifiedSearchForm(form: HTMLFormElement): boolean {
    if (form.getAttribute?.('role')?.toLowerCase() === 'search') {
      return true;
    }

    if (this.isExcludedForm(form)) {
      return false;
    }

    const action = form.action ?? form.getAttribute?.('action') ?? '';
    const descriptor = normalizeTokenText(
      `${form.id ?? ''} ${form.className ?? ''} ${form.getAttribute?.('name') ?? ''} ${form.getAttribute?.('aria-label') ?? ''}`
    );

    if (SEARCH_FORM_ACTION_RE.test(action) || SEARCH_ATTR_HINT_RE.test(descriptor)) {
      return true;
    }

    try {
      const dedicatedInputs = form.querySelectorAll?.(
        'input[type="search"], [role="searchbox"], input[enterkeyhint="search"], input[inputmode="search"]'
      );
      if (dedicatedInputs && dedicatedInputs.length > 0) {
        return true;
      }
    } catch {
      // Ignore querySelectorAll issues on synthetic form mocks.
    }

    return false;
  }

  private isVerifiedSearchContainer(el: Element): boolean {
    const tag = el.tagName;
    const role = el.getAttribute?.('role')?.toLowerCase();
    if (tag === 'SEARCH' || role === 'search') {
      return true;
    }
    if (isHtmlForm(el)) {
      return this.isVerifiedSearchForm(el);
    }
    return false;
  }

  private hasExcludedFieldIdentity(el: Element): boolean {
    const name = (el.getAttribute?.('name') ?? (el as HTMLInputElement).name ?? '').trim();
    const id = (el.id ?? '').trim();
    const autocomplete = (el.getAttribute?.('autocomplete') ?? '').trim();
    const ariaLabel = (el.getAttribute?.('aria-label') ?? '').trim();
    const tokens = normalizeTokenText(`${name} ${id} ${autocomplete} ${ariaLabel}`);
    return Boolean(tokens && EXCLUDED_FORM_FIELD_RE.test(tokens));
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

      if (type === 'search' || target.getAttribute('role') === 'searchbox') {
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
      const role = target.getAttribute('role')?.toLowerCase();
      if (role === 'searchbox') {
        return target as HTMLElement;
      }
      if (this.hasExcludedFieldIdentity(target)) {
        return null;
      }
      const owningForm = target.closest?.('form');
      if (owningForm && isHtmlForm(owningForm) && this.isExcludedForm(owningForm)) {
        return null;
      }
      if (target.closest?.('form[role="search"], search, [role="search"]')) {
        return target as HTMLElement;
      }
      if (event && this.findVerifiedSearchContextFromPath(event)) {
        return target as HTMLElement;
      }
      if (
        role === 'combobox' &&
        SEARCH_ATTR_HINT_RE.test(
          `${target.getAttribute('aria-label') ?? ''} ${target.getAttribute('placeholder') ?? ''}`
        )
      ) {
        return target as HTMLElement;
      }
    }

    return null;
  }

  private hasSearchSemantics(input: HTMLInputElement, event?: Event): boolean {
    if (this.hasExcludedFieldIdentity(input)) {
      return false;
    }

    const enclosingForm =
      input.form ?? (input.closest?.('form') as HTMLFormElement | null | undefined) ?? null;
    if (enclosingForm && this.isExcludedForm(enclosingForm)) {
      return false;
    }

    if (input.closest?.('form[role="search"], search, [role="search"]')) {
      return true;
    }

    if (event && this.findVerifiedSearchContextFromPath(event)) {
      return true;
    }

    const name = (input.name ?? '').trim().toLowerCase();
    const id = (input.id ?? '').trim().toLowerCase();
    const ariaLabel = input.getAttribute('aria-label') ?? '';
    const placeholder = input.getAttribute('placeholder') ?? '';
    const title = input.getAttribute('title') ?? '';

    const hasExplicitName =
      EXPLICIT_SEARCH_FIELD_NAMES.has(name) || EXPLICIT_SEARCH_FIELD_NAMES.has(id);
    if (hasExplicitName) {
      return true;
    }

    const hasAttributeSearchHint =
      SEARCH_ATTR_HINT_RE.test(ariaLabel) ||
      SEARCH_ATTR_HINT_RE.test(placeholder) ||
      SEARCH_ATTR_HINT_RE.test(title);

    const hasComboboxHint =
      input.getAttribute('role') === 'combobox' || input.hasAttribute('aria-autocomplete');

    const verifiedFormContext = Boolean(enclosingForm && this.isVerifiedSearchForm(enclosingForm));

    if (
      AMBIGUOUS_SEARCH_FIELD_NAMES.has(name) ||
      AMBIGUOUS_SEARCH_FIELD_NAMES.has(id)
    ) {
      return verifiedFormContext || hasAttributeSearchHint || hasComboboxHint;
    }

    if (hasAttributeSearchHint) {
      return true;
    }

    if (verifiedFormContext && hasComboboxHint) {
      return true;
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
