import {
  APP_NAME,
  EXTENSION_UI_ATTR,
  OVERLAY_HOST_ID,
} from '../shared/constants';
import type { DetectionResult, DetectionSource } from '../shared/types';

export interface OverlayCallbacks {
  onGoBack: () => Promise<{ navigated: boolean; reason: string }>;
  onOpenSettings: () => void;
}

const SOURCE_LABELS: Record<DetectionSource, string> = {
  search_input: 'Search query input',
  search_submit: 'Search submission',
  page_title: 'Page title',
  page_content: 'Webpage content',
  dynamic_mutation: 'Loaded page content',
};

const OVERLAY_STYLES = `
  :host {
    all: initial !important;
    position: fixed !important;
    inset: 0 !important;
    z-index: 2147483647 !important;
    display: block !important;
    width: 100vw !important;
    height: 100vh !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  .kafaah-backdrop {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: rgba(15, 23, 42, 0.94);
    backdrop-filter: blur(8px);
    color: #0f172a;
    overflow-y: auto;
  }

  .kafaah-card {
    width: 100%;
    max-width: 480px;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 12px;
    padding: 28px;
    box-shadow: 0 24px 48px -12px rgba(2, 6, 23, 0.45);
  }

  .kafaah-brand {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 20px;
  }

  .kafaah-brand-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    background: #0f766e;
    color: #ffffff;
    flex-shrink: 0;
  }

  .kafaah-brand-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: #0f172a;
    letter-spacing: -0.01em;
  }

  .kafaah-heading {
    margin: 0 0 8px 0;
    font-size: 22px;
    font-weight: 700;
    line-height: 1.25;
    color: #0f172a;
  }

  .kafaah-description {
    margin: 0 0 20px 0;
    font-size: 14px;
    line-height: 1.6;
    color: #475569;
  }

  .kafaah-details {
    margin: 0 0 20px 0;
    padding: 14px 16px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    display: grid;
    gap: 8px;
    font-size: 13px;
  }

  .kafaah-detail-row {
    display: flex;
    justify-content: space-between;
    gap: 16px;
  }

  .kafaah-detail-label {
    color: #64748b;
    font-weight: 500;
  }

  .kafaah-detail-value {
    color: #0f172a;
    font-weight: 600;
    text-align: right;
  }

  .kafaah-feedback {
    margin: 0 0 16px 0;
    font-size: 13px;
    line-height: 1.5;
    color: #b45309;
    background: #fffbeb;
    border: 1px solid #fde68a;
    border-radius: 8px;
    padding: 10px 12px;
  }

  .kafaah-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  .kafaah-btn-primary {
    appearance: none;
    border: 1px solid #0f766e;
    background: #0f766e;
    color: #ffffff;
    font-size: 14px;
    font-weight: 600;
    padding: 10px 18px;
    border-radius: 8px;
    cursor: pointer;
    transition: background-color 150ms ease;
  }

  .kafaah-btn-primary:hover:not(:disabled) {
    background: #115e59;
  }

  .kafaah-btn-primary:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .kafaah-btn-secondary {
    appearance: none;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a;
    font-size: 14px;
    font-weight: 500;
    padding: 10px 16px;
    border-radius: 8px;
    cursor: pointer;
    transition: background-color 150ms ease;
  }

  .kafaah-btn-secondary:hover {
    background: #f1f5f9;
  }

  .kafaah-btn-primary:focus-visible,
  .kafaah-btn-secondary:focus-visible {
    outline: 2px solid #0d9488;
    outline-offset: 2px;
  }
`;

export class ProtectionOverlay {
  private hostElement: HTMLElement | null = null;
  private shadowRoot: ShadowRoot | null = null;
  private previousOverflow: string | null = null;
  private interactionGuardActive = false;

  isActive(): boolean {
    return Boolean(this.hostElement && this.hostElement.isConnected);
  }

  show(
    detection: DetectionResult,
    callbacks: OverlayCallbacks,
    fallbackNotice?: string
  ): void {
    // Prevent duplicate overlay injection.
    if (this.isActive() || document.getElementById(OVERLAY_HOST_ID)) {
      return;
    }

    const mountTarget = document.documentElement;
    if (!mountTarget) {
      return;
    }

    this.pauseVisibleMedia();

    const host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.setAttribute(EXTENSION_UI_ATTR, 'true');

    // Closed shadow root prevents webpage scripts from mutating or reading overlay internals.
    const shadow = host.attachShadow({ mode: 'closed' });

    const styleEl = document.createElement('style');
    styleEl.textContent = OVERLAY_STYLES;

    const backdrop = document.createElement('div');
    backdrop.className = 'kafaah-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'kafaah-overlay-title');

    const card = document.createElement('div');
    card.className = 'kafaah-card';

    // Brand row
    const brand = document.createElement('div');
    brand.className = 'kafaah-brand';
    brand.innerHTML = `
      <span class="kafaah-brand-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
          <path d="m9 12 2 2 4-4"></path>
        </svg>
      </span>
    `;
    const brandTitle = document.createElement('p');
    brandTitle.className = 'kafaah-brand-title';
    brandTitle.textContent = APP_NAME;
    brand.appendChild(brandTitle);

    const heading = document.createElement('h1');
    heading.id = 'kafaah-overlay-title';
    heading.className = 'kafaah-heading';
    heading.textContent = 'Protected content blocked';

    const description = document.createElement('p');
    description.className = 'kafaah-description';
    description.textContent =
      'A keyword or phrase from your local protection list was detected on this page. Access to the underlying page is paused.';

    const details = document.createElement('div');
    details.className = 'kafaah-details';
    details.appendChild(
      this.createDetailRow('Detected in', SOURCE_LABELS[detection.detectionSource])
    );
    details.appendChild(
      this.createDetailRow('Category', detection.keywordCategory || 'General')
    );

    const feedbackEl = document.createElement('p');
    feedbackEl.className = 'kafaah-feedback';
    if (fallbackNotice) {
      feedbackEl.textContent = fallbackNotice;
    } else {
      feedbackEl.style.display = 'none';
    }

    const actions = document.createElement('div');
    actions.className = 'kafaah-actions';

    const goBackBtn = document.createElement('button');
    goBackBtn.type = 'button';
    goBackBtn.className = 'kafaah-btn-primary';
    goBackBtn.textContent = 'Go back';
    goBackBtn.addEventListener('click', async () => {
      goBackBtn.disabled = true;
      goBackBtn.textContent = 'Navigating...';
      const result = await callbacks.onGoBack();
      if (!result.navigated) {
        goBackBtn.disabled = false;
        goBackBtn.textContent = 'Go back';
        feedbackEl.textContent =
          'No previous history entry is available in this tab. Close this tab or manage your rules in settings.';
        feedbackEl.style.display = 'block';
      }
    });

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'kafaah-btn-secondary';
    settingsBtn.textContent = 'Manage keywords';
    settingsBtn.addEventListener('click', () => {
      callbacks.onOpenSettings();
    });

    actions.appendChild(goBackBtn);
    actions.appendChild(settingsBtn);

    card.appendChild(brand);
    card.appendChild(heading);
    card.appendChild(description);
    card.appendChild(details);
    card.appendChild(feedbackEl);
    card.appendChild(actions);
    backdrop.appendChild(card);

    shadow.appendChild(styleEl);
    shadow.appendChild(backdrop);

    this.lockPageInteractions();
    mountTarget.appendChild(host);

    this.hostElement = host;
    this.shadowRoot = shadow;

    // Move focus into the dialog so keyboard navigation stays trapped in the protection UI.
    goBackBtn.focus({ preventScroll: true });
  }

  remove(): void {
    if (this.hostElement && this.hostElement.parentNode) {
      this.hostElement.parentNode.removeChild(this.hostElement);
    }
    this.hostElement = null;
    this.shadowRoot = null;
    this.unlockPageInteractions();
  }

  private createDetailRow(label: string, value: string): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'kafaah-detail-row';

    const labelSpan = document.createElement('span');
    labelSpan.className = 'kafaah-detail-label';
    labelSpan.textContent = label;

    const valueSpan = document.createElement('span');
    valueSpan.className = 'kafaah-detail-value';
    valueSpan.textContent = value;

    row.appendChild(labelSpan);
    row.appendChild(valueSpan);
    return row;
  }

  private pauseVisibleMedia(): void {
    try {
      const mediaElements = document.querySelectorAll('video, audio');
      for (const el of mediaElements) {
        if (el instanceof HTMLMediaElement && !el.paused) {
          el.pause();
        }
      }
    } catch {
      // Ignore media pause failures on restricted media elements.
    }
  }

  private lockPageInteractions(): void {
    if (document.documentElement) {
      this.previousOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = 'hidden';
    }

    if (!this.interactionGuardActive) {
      this.interactionGuardActive = true;
      window.addEventListener('keydown', this.handleBlockedKeyEvent, true);
      window.addEventListener('keyup', this.handleBlockedKeyEvent, true);
      window.addEventListener('keypress', this.handleBlockedKeyEvent, true);
      window.addEventListener('wheel', this.handleBlockedScrollEvent, {
        capture: true,
        passive: false,
      });
    }
  }

  private unlockPageInteractions(): void {
    if (document.documentElement && this.previousOverflow !== null) {
      document.documentElement.style.overflow = this.previousOverflow;
      this.previousOverflow = null;
    }

    if (this.interactionGuardActive) {
      this.interactionGuardActive = false;
      window.removeEventListener('keydown', this.handleBlockedKeyEvent, true);
      window.removeEventListener('keyup', this.handleBlockedKeyEvent, true);
      window.removeEventListener('keypress', this.handleBlockedKeyEvent, true);
      window.removeEventListener('wheel', this.handleBlockedScrollEvent, true);
    }
  }

  private readonly handleBlockedKeyEvent = (event: KeyboardEvent): void => {
    if (!this.hostElement || !this.shadowRoot) {
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const insideOverlay =
      path.includes(this.hostElement) || path.includes(this.shadowRoot);
    if (!insideOverlay) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };

  private readonly handleBlockedScrollEvent = (event: WheelEvent): void => {
    if (!this.hostElement) {
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (!path.includes(this.hostElement)) {
      event.preventDefault();
    }
  };
}
