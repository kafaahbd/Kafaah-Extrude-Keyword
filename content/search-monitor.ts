import type { TextSafetyEngine } from '../engine/text-safety-engine';
import { EXTENSION_UI_ATTR } from '../shared/constants';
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
]);

const SEARCH_ATTR_HINT_RE = /\bsearch\b/i;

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

    // Capture phase ensures interception happens before custom site JS handlers run.
    document.addEventListener('input', this.handleInput, true);
    document.addEventListener('keydown', this.handleKeyDown, true);
    document.addEventListener('submit', this.handleSubmit, true);
    document.addEventListener('click', this.handleClick, true);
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

    document.removeEventListener('input', this.handleInput, true);
    document.removeEventListener('keydown', this.handleKeyDown, true);
    document.removeEventListener('submit', this.handleSubmit, true);
    document.removeEventListener('click', this.handleClick, true);
  }

  private readonly handleInput = (event: Event): void => {
    if (!this.enabled || this.engine.getActiveRuleCount() === 0) {
      return;
    }

    const searchField = this.resolveSearchField(event.target);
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
    if (!this.enabled || event.key !== 'Enter' || this.engine.getActiveRuleCount() === 0) {
      return;
    }

    const searchField = this.resolveSearchField(event.target);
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
      // Preserve user input without erasing it; display protection immediately.
      this.onMatch(detection);
    }
  };

  private readonly handleSubmit = (event: SubmitEvent): void => {
    if (!this.enabled || this.engine.getActiveRuleCount() === 0) {
      return;
    }

    const form = event.target;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }

    const searchField = this.findSearchFieldInContainer(form);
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
    if (!this.enabled || this.engine.getActiveRuleCount() === 0) {
      return;
    }

    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    if (target.closest(`[${EXTENSION_UI_ATTR}="true"]`)) {
      return;
    }

    const button = target.closest(
      'button[type="submit"], input[type="submit"], button:not([type]), [role="button"][aria-label*="search" i]'
    );
    if (!button) {
      return;
    }

    const searchContainer =
      button.closest('form') ?? button.closest('search, [role="search"]');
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

  private resolveSearchField(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof HTMLElement)) {
      return null;
    }

    if (target.closest(`[${EXTENSION_UI_ATTR}="true"]`)) {
      return null;
    }

    if (target instanceof HTMLInputElement) {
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

      if (this.hasSearchSemantics(target)) {
        return target;
      }

      return null;
    }

    if (target instanceof HTMLTextAreaElement || target.isContentEditable) {
      if (target.getAttribute('role') === 'searchbox') {
        return target;
      }
      if (target.closest('form[role="search"], search, [role="search"]')) {
        return target;
      }
    }

    return null;
  }

  private hasSearchSemantics(input: HTMLInputElement): boolean {
    const name = input.name.trim().toLowerCase();
    const id = input.id.trim().toLowerCase();

    if (SEARCH_FIELD_NAMES.has(name) || SEARCH_FIELD_NAMES.has(id)) {
      return true;
    }

    if (input.closest('form[role="search"], search, [role="search"]')) {
      return true;
    }

    const form = input.form;
    if (form && SEARCH_ATTR_HINT_RE.test(`${form.action} ${form.className} ${form.id}`)) {
      const ariaLabel = input.getAttribute('aria-label') ?? '';
      const placeholder = input.getAttribute('placeholder') ?? '';
      if (SEARCH_ATTR_HINT_RE.test(`${ariaLabel} ${placeholder}`)) {
        return true;
      }
    }

    const ariaLabel = input.getAttribute('aria-label') ?? '';
    const placeholder = input.getAttribute('placeholder') ?? '';
    return SEARCH_ATTR_HINT_RE.test(ariaLabel) || SEARCH_ATTR_HINT_RE.test(placeholder);
  }

  private findSearchFieldInContainer(container: Element): HTMLElement | null {
    const candidates = container.querySelectorAll(
      'input, textarea, [role="searchbox"][contenteditable="true"]'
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
    if (field instanceof HTMLInputElement) {
      if (field.type.toLowerCase() === 'password') {
        return '';
      }
      return field.value;
    }
    if (field instanceof HTMLTextAreaElement) {
      return field.value;
    }
    return field.textContent ?? '';
  }
}
