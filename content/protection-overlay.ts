import type {
  AudioPlaybackStatus,
  VisualReminderPayload,
} from '../intervention/intervention-types';
import {
  APP_NAME,
  EXTENSION_UI_ATTR,
  LIMITS,
  OVERLAY_HOST_ID,
} from '../shared/constants';
import type { DetectionResult, DetectionSource } from '../shared/types';

export interface OverlayCallbacks {
  onGoBack: () => Promise<{ navigated: boolean; reason: string }>;
  onOpenSettings: () => void;
  onPlaySound?: () => Promise<AudioPlaybackStatus>;
  onStopSound?: () => Promise<void>;
}

const SOURCE_LABELS: Record<DetectionSource, string> = {
  search_input: 'Search query input',
  search_submit: 'Search submission',
  page_title: 'Page title',
  page_content: 'Webpage content',
  dynamic_mutation: 'Loaded page content',
};

function formatRuleSourceLabel(detection: DetectionResult): string {
  return detection.ruleSource === 'built_in'
    ? 'Built-in Adult Protection'
    : 'My Custom Keywords';
}

function formatDisplayMatchedPhrase(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return 'Unspecified rule';
  }
  const maxLen = LIMITS.MAX_OVERLAY_PHRASE_LENGTH;
  if (collapsed.length <= maxLen) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLen).trimEnd()}...`;
}

function formatOverlayExplanation(detection: DetectionResult): string {
  const sourceLabel = (SOURCE_LABELS[detection.detectionSource] ?? 'webpage').toLowerCase();
  if (detection.ruleSource === 'built_in') {
    return `Built-in Adult Protection matched this phrase in the ${sourceLabel}. Access to the underlying page is paused.`;
  }
  return `A rule from My Custom Keywords matched in the ${sourceLabel}. Access to the underlying page is paused.`;
}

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
    padding: 20px;
    background: rgba(15, 23, 42, 0.94);
    backdrop-filter: blur(8px);
    color: #0f172a;
    overflow-y: auto;
  }

  .kafaah-card {
    width: 100%;
    max-width: 560px;
    max-height: calc(100vh - 40px);
    overflow-y: auto;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 12px;
    padding: 26px;
    box-shadow: 0 24px 48px -12px rgba(2, 6, 23, 0.45);
  }

  .kafaah-brand {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 18px;
  }

  .kafaah-brand-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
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
    font-size: 21px;
    font-weight: 700;
    line-height: 1.25;
    color: #0f172a;
  }

  .kafaah-description {
    margin: 0 0 18px 0;
    font-size: 14px;
    line-height: 1.6;
    color: #475569;
  }

  .kafaah-reminder-slot {
    display: grid;
    gap: 14px;
    margin-bottom: 18px;
  }

  .kafaah-reminder-slot:empty {
    display: none;
  }

  .kafaah-image-frame {
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    background: #f8fafc;
    padding: 10px;
    display: flex;
    justify-content: center;
    align-items: center;
  }

  .kafaah-reminder-img {
    display: block;
    max-width: 100%;
    max-height: 220px;
    width: auto;
    height: auto;
    object-fit: contain;
    border-radius: 6px;
  }

  .kafaah-quran-card {
    border: 1px solid #ccfbf1;
    border-radius: 10px;
    background: #f0fdfa;
    padding: 18px;
    display: grid;
    gap: 12px;
  }

  .kafaah-quran-arabic {
    margin: 0;
    direction: rtl;
    text-align: right;
    font-family: "Amiri", "Scheherazade New", "Noto Naskh Arabic", "Traditional Arabic", serif;
    font-size: 22px;
    line-height: 2.0;
    color: #0f172a;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .kafaah-quran-bengali {
    margin: 0;
    font-family: "Noto Sans Bengali", "Hind Siliguri", "SolaimanLipi", -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: 14px;
    line-height: 1.75;
    color: #1e293b;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .kafaah-quran-meta {
    margin: 0;
    padding-top: 8px;
    border-top: 1px solid #99f6e4;
    font-size: 12px;
    font-weight: 600;
    color: #115e59;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 8px;
  }

  .kafaah-reminder-warning {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #e2e8f0;
    background: #f8fafc;
    font-size: 12px;
    color: #475569;
  }

  .kafaah-details {
    margin: 0 0 16px 0;
    padding: 12px 14px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    display: grid;
    gap: 6px;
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
    overflow-wrap: anywhere;
    word-break: break-word;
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

  .kafaah-audio-bar {
    display: none;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 16px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #e2e8f0;
    background: #f8fafc;
  }

  .kafaah-audio-status {
    margin: 0;
    font-size: 12px;
    color: #334155;
  }

  .kafaah-audio-buttons {
    display: flex;
    gap: 8px;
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

  .kafaah-btn-secondary:hover:not(:disabled) {
    background: #f1f5f9;
  }

  .kafaah-btn-compact {
    appearance: none;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a;
    font-size: 12px;
    font-weight: 500;
    padding: 6px 12px;
    border-radius: 6px;
    cursor: pointer;
  }

  .kafaah-btn-compact:hover:not(:disabled) {
    background: #f1f5f9;
  }

  .kafaah-btn-primary:focus-visible,
  .kafaah-btn-secondary:focus-visible,
  .kafaah-btn-compact:focus-visible {
    outline: 2px solid #0d9488;
    outline-offset: 2px;
  }
`;

export class ProtectionOverlay {
  private hostElement: HTMLElement | null = null;
  private shadowRoot: ShadowRoot | null = null;
  private backdropElement: HTMLDivElement | null = null;
  private reminderSlot: HTMLDivElement | null = null;
  private audioBar: HTMLDivElement | null = null;
  private audioStatusEl: HTMLParagraphElement | null = null;
  private playSoundBtn: HTMLButtonElement | null = null;
  private stopSoundBtn: HTMLButtonElement | null = null;
  private previousOverflow: string | null = null;
  private interactionGuardActive = false;
  private activeCallbacks: OverlayCallbacks | null = null;
  private activeDetection: DetectionResult | null = null;
  private transitionCoverMode = false;

  isActive(): boolean {
    return Boolean(this.hostElement && this.hostElement.isConnected);
  }

  isTransitionCoverActive(): boolean {
    return this.isActive() && this.transitionCoverMode;
  }

  getActiveDetection(): DetectionResult | null {
    return this.isActive() && !this.transitionCoverMode ? this.activeDetection : null;
  }

  /**
   * Immediately covers the viewport while Go Back navigation executes so no
   * harmful content remains exposed during browser navigation IPC.
   */
  showTransitionCover(): boolean {
    if (this.isActive()) {
      return true;
    }

    const mountTarget = document.documentElement;
    if (!mountTarget) {
      return false;
    }

    const existing = document.getElementById(OVERLAY_HOST_ID);
    if (existing) {
      existing.parentNode?.removeChild(existing);
    }

    this.pauseVisibleMedia();

    const host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.setAttribute(EXTENSION_UI_ATTR, 'true');

    const shadow = host.attachShadow({ mode: 'closed' });
    const styleEl = document.createElement('style');
    styleEl.textContent = OVERLAY_STYLES;

    const backdrop = document.createElement('div');
    backdrop.className = 'kafaah-backdrop';
    backdrop.setAttribute('role', 'status');
    backdrop.setAttribute('aria-live', 'polite');

    const card = document.createElement('div');
    card.className = 'kafaah-card';

    const brand = document.createElement('div');
    brand.className = 'kafaah-brand';
    const brandTitle = document.createElement('p');
    brandTitle.className = 'kafaah-brand-title';
    brandTitle.textContent = APP_NAME;
    brand.appendChild(brandTitle);

    const heading = document.createElement('h1');
    heading.className = 'kafaah-heading';
    heading.textContent = 'Returning to previous page...';

    const description = document.createElement('p');
    description.className = 'kafaah-description';
    description.textContent =
      'Protected content was detected. Access to this page is paused while navigating back.';

    card.appendChild(brand);
    card.appendChild(heading);
    card.appendChild(description);
    backdrop.appendChild(card);

    shadow.appendChild(styleEl);
    shadow.appendChild(backdrop);

    this.lockPageInteractions();
    mountTarget.appendChild(host);

    if (!host.isConnected) {
      this.unlockPageInteractions();
      return false;
    }

    this.hostElement = host;
    this.shadowRoot = shadow;
    this.backdropElement = backdrop;
    this.activeDetection = null;
    this.transitionCoverMode = true;
    return true;
  }

  /**
   * Promotes an active transition cover in-place to the complete protection overlay
   * without flicker, or mounts the overlay directly if not active.
   */
  promoteTransitionCover(
    detection: DetectionResult,
    callbacks: OverlayCallbacks,
    fallbackNotice?: string
  ): boolean {
    if (this.isActive() && this.transitionCoverMode && this.shadowRoot) {
      this.transitionCoverMode = false;
      this.activeCallbacks = callbacks;
      this.renderFullCardIntoBackdrop(detection, callbacks, fallbackNotice);
      return this.isActive();
    }
    return this.show(detection, callbacks, fallbackNotice);
  }

  /**
   * Updates the currently mounted protection overlay in-place when rules change and a
   * different valid match remains active, preventing any unmounted flash of underlying content.
   */
  updateDisplayedDetection(
    detection: DetectionResult,
    callbacks: OverlayCallbacks,
    fallbackNotice?: string
  ): boolean {
    if (this.isActive() && this.shadowRoot && this.backdropElement) {
      this.transitionCoverMode = false;
      this.activeCallbacks = callbacks;
      this.renderFullCardIntoBackdrop(detection, callbacks, fallbackNotice);
      return this.isActive();
    }
    return this.show(detection, callbacks, fallbackNotice);
  }

  show(
    detection: DetectionResult,
    callbacks: OverlayCallbacks,
    fallbackNotice?: string
  ): boolean {
    if (this.isActive()) {
      if (this.transitionCoverMode) {
        return this.promoteTransitionCover(detection, callbacks, fallbackNotice);
      }
      return true;
    }

    // Remove any orphaned stale host owned by an invalidated context.
    const orphan = document.getElementById(OVERLAY_HOST_ID);
    if (orphan && orphan !== this.hostElement) {
      orphan.parentNode?.removeChild(orphan);
    }

    const mountTarget = document.documentElement;
    if (!mountTarget) {
      return false;
    }

    this.activeCallbacks = callbacks;
    this.transitionCoverMode = false;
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

    shadow.appendChild(styleEl);
    shadow.appendChild(backdrop);

    this.hostElement = host;
    this.shadowRoot = shadow;
    this.backdropElement = backdrop;

    this.lockPageInteractions();
    mountTarget.appendChild(host);

    if (!host.isConnected) {
      this.hostElement = null;
      this.shadowRoot = null;
      this.backdropElement = null;
      this.activeCallbacks = null;
      this.unlockPageInteractions();
      return false;
    }

    this.renderFullCardIntoBackdrop(detection, callbacks, fallbackNotice);
    return this.isActive();
  }

  private renderFullCardIntoBackdrop(
    detection: DetectionResult,
    callbacks: OverlayCallbacks,
    fallbackNotice?: string
  ): void {
    const backdrop = this.backdropElement;
    if (!backdrop) {
      return;
    }

    this.activeDetection = detection;
    backdrop.replaceChildren();
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'kafaah-overlay-title');

    const card = document.createElement('div');
    card.className = 'kafaah-card';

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
    description.textContent = formatOverlayExplanation(detection);

    const reminderSlot = document.createElement('div');
    reminderSlot.className = 'kafaah-reminder-slot';
    this.reminderSlot = reminderSlot;

    const details = document.createElement('div');
    details.className = 'kafaah-details';
    details.appendChild(
      this.createDetailRow(
        'Matched phrase',
        formatDisplayMatchedPhrase(detection.matchedKeyword || detection.matchedPhrase)
      )
    );
    details.appendChild(
      this.createDetailRow('Rule source', formatRuleSourceLabel(detection))
    );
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

    const audioBar = document.createElement('div');
    audioBar.className = 'kafaah-audio-bar';
    const audioStatusEl = document.createElement('p');
    audioStatusEl.className = 'kafaah-audio-status';
    audioStatusEl.textContent = 'Sound alert ready';

    const audioButtons = document.createElement('div');
    audioButtons.className = 'kafaah-audio-buttons';

    const playSoundBtn = document.createElement('button');
    playSoundBtn.type = 'button';
    playSoundBtn.className = 'kafaah-btn-compact';
    playSoundBtn.textContent = 'Play sound';
    playSoundBtn.addEventListener('click', async () => {
      if (!this.activeCallbacks?.onPlaySound) {
        return;
      }
      playSoundBtn.disabled = true;
      try {
        const status = await this.activeCallbacks.onPlaySound();
        this.applyAudioStatus(status);
      } finally {
        playSoundBtn.disabled = false;
      }
    });

    const stopSoundBtn = document.createElement('button');
    stopSoundBtn.type = 'button';
    stopSoundBtn.className = 'kafaah-btn-compact';
    stopSoundBtn.textContent = 'Stop sound';
    stopSoundBtn.addEventListener('click', async () => {
      if (!this.activeCallbacks?.onStopSound) {
        return;
      }
      await this.activeCallbacks.onStopSound();
      if (this.audioStatusEl) {
        this.audioStatusEl.textContent = 'Sound alert stopped.';
      }
    });

    audioButtons.appendChild(playSoundBtn);
    audioButtons.appendChild(stopSoundBtn);
    audioBar.appendChild(audioStatusEl);
    audioBar.appendChild(audioButtons);

    this.audioBar = audioBar;
    this.audioStatusEl = audioStatusEl;
    this.playSoundBtn = playSoundBtn;
    this.stopSoundBtn = stopSoundBtn;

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
    card.appendChild(reminderSlot);
    card.appendChild(details);
    card.appendChild(audioBar);
    card.appendChild(feedbackEl);
    card.appendChild(actions);
    backdrop.appendChild(card);

    if (typeof goBackBtn.focus === 'function') {
      goBackBtn.focus({ preventScroll: true });
    }
  }

  updateVisualReminder(visual: VisualReminderPayload | null): void {
    if (!this.isActive() || this.transitionCoverMode) {
      return;
    }
    if (visual && this.reminderSlot) {
      this.renderVisualReminder(this.reminderSlot, visual);
    }
  }

  updateAudioStatus(audio: AudioPlaybackStatus | null): void {
    if (!this.isActive() || this.transitionCoverMode) {
      return;
    }
    if (audio) {
      this.applyAudioStatus(audio);
    }
  }

  /**
   * Hydrates optional visual reminder and audio status into an already-active overlay
   * without blocking initial page protection.
   */
  updateIntervention(
    visual: VisualReminderPayload | null,
    audio: AudioPlaybackStatus | null
  ): void {
    this.updateVisualReminder(visual);
    this.updateAudioStatus(audio);
  }

  remove(): void {
    if (this.hostElement && this.hostElement.parentNode) {
      this.hostElement.parentNode.removeChild(this.hostElement);
    }
    this.hostElement = null;
    this.shadowRoot = null;
    this.backdropElement = null;
    this.reminderSlot = null;
    this.audioBar = null;
    this.audioStatusEl = null;
    this.playSoundBtn = null;
    this.stopSoundBtn = null;
    this.activeCallbacks = null;
    this.activeDetection = null;
    this.transitionCoverMode = false;
    this.unlockPageInteractions();
  }

  private renderVisualReminder(
    slot: HTMLDivElement,
    visual: VisualReminderPayload
  ): void {
    slot.replaceChildren();

    if (!visual.enabled || visual.type === 'none') {
      return;
    }

    if (visual.image) {
      const frame = document.createElement('div');
      frame.className = 'kafaah-image-frame';

      const img = document.createElement('img');
      img.className = 'kafaah-reminder-img';
      img.src = visual.image.dataUrl;
      img.alt = visual.image.name || 'Visual reminder';
      img.addEventListener('error', () => {
        frame.replaceChildren();
        const fallback = document.createElement('p');
        fallback.className = 'kafaah-reminder-warning';
        fallback.textContent =
          'Reminder image could not be displayed on this website.';
        frame.appendChild(fallback);
      });

      frame.appendChild(img);
      slot.appendChild(frame);
    } else if (visual.imageMissingOrInvalid) {
      const warn = document.createElement('p');
      warn.className = 'kafaah-reminder-warning';
      warn.textContent =
        'Configured reminder image was missing or could not be loaded from local storage.';
      slot.appendChild(warn);
    }

    if (visual.ayah) {
      const ayah = visual.ayah.ayah;
      const card = document.createElement('div');
      card.className = 'kafaah-quran-card';

      const arabic = document.createElement('p');
      arabic.className = 'kafaah-quran-arabic';
      arabic.setAttribute('dir', 'rtl');
      arabic.setAttribute('lang', 'ar');
      arabic.textContent = ayah.arabicText;

      const bengali = document.createElement('p');
      bengali.className = 'kafaah-quran-bengali';
      bengali.setAttribute('lang', 'bn');
      bengali.textContent = ayah.bengaliTranslation;

      const meta = document.createElement('p');
      meta.className = 'kafaah-quran-meta';

      const surahLabel = document.createElement('span');
      surahLabel.textContent = `${ayah.surahName} (${ayah.surahNumber}:${ayah.ayahNumber})`;
      meta.appendChild(surahLabel);

      if (ayah.reference) {
        const refLabel = document.createElement('span');
        refLabel.textContent = ayah.reference;
        meta.appendChild(refLabel);
      }

      card.appendChild(arabic);
      card.appendChild(bengali);
      card.appendChild(meta);
      slot.appendChild(card);
    } else if (visual.ayahMissing) {
      const warn = document.createElement('p');
      warn.className = 'kafaah-reminder-warning';
      warn.textContent =
        'Configured Quran Ayah reminder was not found in local storage.';
      slot.appendChild(warn);
    }
  }

  private applyAudioStatus(status: AudioPlaybackStatus): void {
    if (!this.audioBar || !this.audioStatusEl) {
      return;
    }

    if (!status.soundEnabled || status.soundType === 'none') {
      this.audioBar.style.display = 'none';
      return;
    }

    this.audioBar.style.display = 'flex';

    if (status.blockedByAutoplay) {
      this.audioStatusEl.textContent =
        'Automatic sound playback was blocked by the browser. Click Play sound to listen.';
      if (this.playSoundBtn) {
        this.playSoundBtn.textContent = 'Play sound';
      }
      return;
    }

    if (status.started && status.playing) {
      this.audioStatusEl.textContent = 'Sound alert active.';
      return;
    }

    if (status.reason === 'cooldown_active') {
      this.audioStatusEl.textContent = 'Sound alert paused during cooldown.';
      return;
    }

    if (status.reason === 'custom_audio_missing') {
      this.audioStatusEl.textContent =
        'Configured custom alert audio is missing from local storage.';
      return;
    }

    if (!status.started) {
      this.audioStatusEl.textContent =
        'Sound playback unavailable automatically. You can test Play sound manually.';
    }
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
