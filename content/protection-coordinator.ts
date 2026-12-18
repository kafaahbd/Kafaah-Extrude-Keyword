import type { BlockDecisionEngine } from '../engine/block-decision-engine';
import type { TextSafetyEngine } from '../engine/text-safety-engine';
import type { AudioPlaybackStatus } from '../intervention/intervention-types';
import { DEFAULT_SETTINGS } from '../shared/constants';
import type { DiagnosticRecorder } from '../shared/diagnostics';
import type {
  GoBackResponseData,
  MessageResponse,
  SoundStatusResponseData,
  VisualReminderResponseData,
} from '../shared/messages';
import type {
  DetectionResult,
  DetectionSource,
  ExtensionSettings,
  KeywordEntry,
} from '../shared/types';
import { isUrlWhitelisted } from '../storage/settings-repository';
import type { PageScanner } from './page-scanner';
import type { OverlayCallbacks, ProtectionOverlay } from './protection-overlay';

export const GO_BACK_URL_CHECK_MS = 450;

export interface ProtectionCoordinatorDeps {
  safetyEngine: TextSafetyEngine;
  decisionEngine: BlockDecisionEngine;
  pageScanner: PageScanner;
  overlay: ProtectionOverlay;
  diagnostics?: DiagnosticRecorder;
  getInitialUrl: () => string;
  getLiveUrl: () => string;
  getHistoryLength: () => number;
  isContextValid: () => boolean;
  setTimeoutFn: (fn: () => void, ms: number) => number;
  clearTimeoutFn: (id: number) => void;
  onSyncSearchMonitor: (enabled: boolean) => void;
  onNotifyDomReady: () => void;
  onDomSyncUrl?: (url: string) => void;
  onSendGoBack: (
    detection: DetectionResult,
    documentKey: string,
    url: string,
    navigationGeneration: number,
    traceId?: string
  ) => Promise<MessageResponse<GoBackResponseData> | null>;
  onReportDetection: (
    detection: DetectionResult,
    documentKey: string,
    url: string,
    traceId?: string
  ) => Promise<unknown>;
  onFetchVisualReminder: (
    traceId?: string
  ) => Promise<MessageResponse<VisualReminderResponseData> | null>;
  onTriggerAudio: (
    detection: DetectionResult,
    documentKey: string,
    traceId?: string
  ) => Promise<MessageResponse<SoundStatusResponseData> | null>;
  onPlaySound: () => Promise<AudioPlaybackStatus>;
  onStopSound: () => Promise<void>;
  onOpenSettings: () => void;
}

export class ProtectionCoordinator {
  private readonly deps: ProtectionCoordinatorDeps;
  private currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private currentKeywords: KeywordEntry[] = [];
  private currentUrl: string;
  private isInitialized = false;
  private isCleanedUp = false;
  private navigationGeneration = 1;
  private ruleVersion = 1;
  private goBackFallbackTimer: number | null = null;
  private activeTransitionGeneration: number | null = null;

  constructor(deps: ProtectionCoordinatorDeps) {
    this.deps = deps;
    this.currentUrl = deps.getInitialUrl();
  }

  getNavigationGeneration(): number {
    return this.navigationGeneration;
  }

  getRuleVersion(): number {
    return this.ruleVersion;
  }

  getCurrentUrl(): string {
    return this.currentUrl;
  }

  getDocumentKey(): string {
    return this.currentUrl;
  }

  getSettings(): ExtensionSettings {
    return this.currentSettings;
  }

  getKeywords(): KeywordEntry[] {
    return this.currentKeywords;
  }

  isSiteWhitelisted(): boolean {
    return isUrlWhitelisted(this.currentUrl, this.currentSettings.whitelist);
  }

  shouldMonitorSearch(): boolean {
    return (
      !this.isCleanedUp &&
      this.isInitialized &&
      this.currentSettings.protectionEnabled &&
      this.currentSettings.searchProtectionEnabled &&
      !this.isSiteWhitelisted() &&
      !this.deps.overlay.isActive()
    );
  }

  shouldMonitorPage(): boolean {
    return (
      !this.isCleanedUp &&
      this.isInitialized &&
      this.currentSettings.protectionEnabled &&
      this.currentSettings.pageProtectionEnabled &&
      !this.isSiteWhitelisted() &&
      !this.deps.overlay.isActive()
    );
  }

  initializeState(settings: ExtensionSettings, keywords: KeywordEntry[]): void {
    if (this.isCleanedUp) {
      return;
    }
    this.currentSettings = settings;
    this.currentKeywords = keywords;
    this.isInitialized = true;
    this.ruleVersion += 1;
    this.applyConfiguration({ reason: 'initial_load' });
  }

  updateConfiguration(
    nextSettings: ExtensionSettings,
    nextKeywords: KeywordEntry[],
    options: { coreChanged: boolean }
  ): void {
    if (this.isCleanedUp) {
      return;
    }
    this.currentSettings = nextSettings;
    this.currentKeywords = nextKeywords;

    if (!options.coreChanged) {
      return;
    }

    this.ruleVersion += 1;
    this.applyConfiguration({ reason: 'config_changed' });
  }

  handleUrlChange(newUrl: string): void {
    if (this.isCleanedUp || !newUrl || newUrl === this.currentUrl) {
      return;
    }

    const previousUrl = this.currentUrl;
    this.clearGoBackFallbackTimer();
    this.deps.decisionEngine.resetDocument(previousUrl);
    this.deps.decisionEngine.resetDocument(newUrl);

    this.currentUrl = newUrl;
    this.navigationGeneration += 1;
    this.activeTransitionGeneration = null;
    this.deps.pageScanner.clearCache();

    if (this.deps.overlay.isActive()) {
      this.deps.overlay.remove();
    }

    this.applyConfiguration({ reason: 'navigation' });
  }

  handleSameUrlRouteTransition(): void {
    if (this.isCleanedUp) {
      return;
    }

    this.clearGoBackFallbackTimer();
    this.deps.decisionEngine.resetDocument(this.currentUrl);
    this.navigationGeneration += 1;
    this.activeTransitionGeneration = null;
    this.deps.pageScanner.clearCache();

    if (this.deps.overlay.isActive()) {
      this.deps.overlay.remove();
    }

    this.applyConfiguration({ reason: 'navigation' });
  }

  applyConfiguration(context: {
    reason: 'initial_load' | 'config_changed' | 'navigation';
  }): void {
    if (this.isCleanedUp) {
      return;
    }

    this.deps.safetyEngine.setBuiltInProtectionEnabled(
      this.currentSettings.protectionEnabled
    );
    this.deps.safetyEngine.updateKeywords(this.currentKeywords);
    this.deps.pageScanner.clearCache();

    if (!this.currentSettings.protectionEnabled || this.isSiteWhitelisted()) {
      this.clearGoBackFallbackTimer();
      this.activeTransitionGeneration = null;
      if (this.deps.overlay.isActive()) {
        this.deps.overlay.remove();
      }
      this.deps.decisionEngine.resetDocument(this.getDocumentKey());
      this.syncSearchMonitor();
      return;
    }

    if (context.reason === 'config_changed' && this.deps.overlay.isActive()) {
      if (this.deps.overlay.isTransitionCoverActive()) {
        this.clearGoBackFallbackTimer();
        this.activeTransitionGeneration = null;
        this.deps.overlay.remove();
        this.deps.decisionEngine.resetDocument(this.getDocumentKey());
      } else {
        const activeDetection = this.deps.overlay.getActiveDetection();
        const activeKeyword = activeDetection
          ? this.currentKeywords.find((k) => k.id === activeDetection.matchedKeywordId)
          : undefined;
        const stillValid = this.deps.decisionEngine.isDetectionStillValid({
          detection: activeDetection,
          settings: this.currentSettings,
          keywordEntry: activeKeyword,
        });

        if (stillValid) {
          this.syncSearchMonitor();
          return;
        }

        // Triggering rule/setting is no longer valid — check whether another active rule
        // still justifies keeping this document blocked before uncovering the page.
        const documentKey = this.getDocumentKey();
        this.deps.decisionEngine.resetDocument(documentKey);

        const replacementMatch = this.currentSettings.pageProtectionEnabled
          ? this.deps.pageScanner.scanDocument()
          : null;

        if (replacementMatch) {
          const stampedReplacement: DetectionResult = {
            ...replacementMatch,
            documentGeneration: this.navigationGeneration,
          };
          const replacementKeyword = this.currentKeywords.find(
            (k) => k.id === stampedReplacement.matchedKeywordId
          );
          if (
            this.deps.decisionEngine.isDetectionStillValid({
              detection: stampedReplacement,
              settings: this.currentSettings,
              keywordEntry: replacementKeyword,
              documentGeneration: stampedReplacement.documentGeneration,
              currentGeneration: this.navigationGeneration,
            })
          ) {
            this.showProtectionScreen(stampedReplacement, undefined, {
              updateExisting: true,
              triggerAudio: false,
              skipReport: true,
            });
            this.syncSearchMonitor();
            return;
          }
        }

        this.deps.overlay.remove();
      }
    }

    this.syncSearchMonitor();
    this.deps.onNotifyDomReady();
  }

  async handleDetection(detection: DetectionResult, traceId?: string): Promise<void> {
    if (
      this.isCleanedUp ||
      !this.isInitialized ||
      !this.deps.isContextValid() ||
      this.isSiteWhitelisted()
    ) {
      return;
    }

    const liveUrlBefore = this.deps.getLiveUrl();
    if (liveUrlBefore && liveUrlBefore !== this.currentUrl) {
      this.deps.onDomSyncUrl?.(liveUrlBefore);
      this.handleUrlChange(liveUrlBefore);
      return;
    }

    const capturedGeneration = this.navigationGeneration;
    const capturedRuleVersion = this.ruleVersion;
    const capturedUrl = this.currentUrl;
    const documentKey = this.getDocumentKey();
    const activeTraceId = traceId || this.deps.diagnostics?.createTraceId('det');

    if (
      detection.documentGeneration !== undefined &&
      detection.documentGeneration !== capturedGeneration
    ) {
      return;
    }

    const stampedDetection: DetectionResult = {
      ...detection,
      documentGeneration: capturedGeneration,
    };

    const matchedEntry = this.currentKeywords.find(
      (entry) => entry.id === stampedDetection.matchedKeywordId
    );

    const decision = this.deps.decisionEngine.evaluate({
      detection: stampedDetection,
      settings: this.currentSettings,
      keywordEntry: matchedEntry,
      documentKey,
      documentGeneration: stampedDetection.documentGeneration,
      currentGeneration: this.navigationGeneration,
    });

    this.deps.diagnostics?.record('block_decision_completed', {
      traceId: activeTraceId,
      action: decision.action,
      reason: decision.reason,
      ok: decision.shouldBlock,
    });

    if (!decision.shouldBlock || !decision.detection) {
      return;
    }

    const resolvedDetection = decision.detection;

    const isAttemptStillValid = (): boolean => {
      if (this.isCleanedUp || !this.isInitialized || !this.deps.isContextValid()) {
        return false;
      }
      if (
        this.navigationGeneration !== capturedGeneration ||
        this.ruleVersion !== capturedRuleVersion ||
        this.currentUrl !== capturedUrl
      ) {
        return false;
      }
      const liveUrlNow = this.deps.getLiveUrl();
      if (liveUrlNow && liveUrlNow !== capturedUrl) {
        return false;
      }
      if (!this.currentSettings.protectionEnabled || this.isSiteWhitelisted()) {
        return false;
      }
      const currentEntry = this.currentKeywords.find(
        (entry) => entry.id === resolvedDetection.matchedKeywordId
      );
      return this.deps.decisionEngine.isDetectionStillValid({
        detection: resolvedDetection,
        settings: this.currentSettings,
        keywordEntry: currentEntry,
        documentGeneration: capturedGeneration,
        currentGeneration: this.navigationGeneration,
      });
    };

    if (decision.action === 'go_back') {
      if (this.deps.getHistoryLength() <= 1) {
        this.deps.decisionEngine.markGoBackFailed(documentKey);
        this.showProtectionScreen(
          resolvedDetection,
          'Previous page history was unavailable, so this page was blocked instead.',
          { triggerAudio: true, traceId: activeTraceId }
        );
        return;
      }

      const covered = this.deps.overlay.showTransitionCover();
      if (covered) {
        this.activeTransitionGeneration = capturedGeneration;
        this.syncSearchMonitor();
      }
      this.deps.diagnostics?.record('overlay_mounted', {
        traceId: activeTraceId,
        ok: covered,
        reason: covered ? 'transition_cover' : 'transition_cover_failed',
      });

      const goBackResponse = await this.deps.onSendGoBack(
        resolvedDetection,
        documentKey,
        capturedUrl,
        capturedGeneration,
        activeTraceId
      );

      if (this.isCleanedUp) {
        return;
      }

      const liveUrlAfterAwait = this.deps.getLiveUrl();
      if (liveUrlAfterAwait && liveUrlAfterAwait !== capturedUrl) {
        if (liveUrlAfterAwait !== this.currentUrl) {
          this.deps.onDomSyncUrl?.(liveUrlAfterAwait);
          this.handleUrlChange(liveUrlAfterAwait);
        } else {
          this.clearStaleTransitionCover(capturedGeneration);
        }
        return;
      }

      if (!isAttemptStillValid()) {
        this.clearStaleTransitionCover(capturedGeneration);
        this.deps.decisionEngine.resetDocument(documentKey);
        this.syncSearchMonitor();
        return;
      }

      if (!goBackResponse || !goBackResponse.ok || !goBackResponse.data.navigated) {
        this.activeTransitionGeneration = null;
        this.deps.decisionEngine.markGoBackFailed(documentKey);
        this.showProtectionScreen(
          resolvedDetection,
          'Unable to navigate back cleanly. The page has been blocked instead.',
          {
            triggerAudio: true,
            promoteExisting: covered,
            traceId: activeTraceId,
            skipReport: true,
          }
        );
        return;
      }

      this.clearGoBackFallbackTimer();
      this.goBackFallbackTimer = this.deps.setTimeoutFn(() => {
        this.goBackFallbackTimer = null;

        const liveUrlOnTimer = this.deps.getLiveUrl();
        if (liveUrlOnTimer && liveUrlOnTimer !== capturedUrl) {
          if (liveUrlOnTimer !== this.currentUrl) {
            this.deps.onDomSyncUrl?.(liveUrlOnTimer);
            this.handleUrlChange(liveUrlOnTimer);
          } else {
            this.clearStaleTransitionCover(capturedGeneration);
          }
          return;
        }

        if (!isAttemptStillValid()) {
          this.clearStaleTransitionCover(capturedGeneration);
          this.syncSearchMonitor();
          return;
        }

        if (
          !this.deps.overlay.isActive() ||
          this.deps.overlay.isTransitionCoverActive()
        ) {
          this.activeTransitionGeneration = null;
          this.deps.decisionEngine.markGoBackFailed(documentKey);
          this.showProtectionScreen(
            resolvedDetection,
            'Navigation remained on this page, so protection overlay was activated.',
            {
              triggerAudio: true,
              promoteExisting: true,
              traceId: activeTraceId,
              skipReport: true,
            }
          );
        }
      }, GO_BACK_URL_CHECK_MS);

      return;
    }

    this.showProtectionScreen(resolvedDetection, undefined, {
      triggerAudio: true,
      traceId: activeTraceId,
    });
  }

  destroy(): void {
    if (this.isCleanedUp) {
      return;
    }
    this.isCleanedUp = true;
    this.clearGoBackFallbackTimer();
    this.activeTransitionGeneration = null;
    this.deps.overlay.remove();
    this.deps.decisionEngine.clearAll();
  }

  isSourceEnabled(source: DetectionSource): boolean {
    if (!this.currentSettings.protectionEnabled) {
      return false;
    }
    if (source === 'search_input' || source === 'search_submit') {
      return this.currentSettings.searchProtectionEnabled;
    }
    return this.currentSettings.pageProtectionEnabled;
  }

  private clearGoBackFallbackTimer(): void {
    if (this.goBackFallbackTimer !== null) {
      this.deps.clearTimeoutFn(this.goBackFallbackTimer);
      this.goBackFallbackTimer = null;
    }
  }

  private clearStaleTransitionCover(generation: number): void {
    if (
      this.activeTransitionGeneration === generation &&
      this.deps.overlay.isTransitionCoverActive()
    ) {
      this.activeTransitionGeneration = null;
      this.deps.overlay.remove();
      this.syncSearchMonitor();
    }
  }

  private syncSearchMonitor(): void {
    this.deps.onSyncSearchMonitor(this.shouldMonitorSearch());
  }

  private createOverlayCallbacks(
    detection: DetectionResult,
    documentKey: string
  ): OverlayCallbacks {
    const capturedGeneration = this.navigationGeneration;
    const capturedUrl = this.currentUrl;
    return {
      onGoBack: async () => {
        void this.deps.onStopSound();
        const response = await this.deps.onSendGoBack(
          detection,
          documentKey,
          capturedUrl,
          capturedGeneration
        );
        if (response?.ok && response.data.navigated) {
          return { navigated: true, reason: response.data.reason };
        }
        return {
          navigated: false,
          reason: response?.ok ? response.data.reason : 'navigation_failed',
        };
      },
      onOpenSettings: () => {
        this.deps.onOpenSettings();
      },
      onPlaySound: () => this.deps.onPlaySound(),
      onStopSound: () => this.deps.onStopSound(),
    };
  }

  private showProtectionScreen(
    detection: DetectionResult,
    fallbackNotice?: string,
    options: {
      triggerAudio?: boolean;
      promoteExisting?: boolean;
      updateExisting?: boolean;
      traceId?: string;
      skipReport?: boolean;
    } = {}
  ): void {
    const documentKey = this.getDocumentKey();
    const callbacks = this.createOverlayCallbacks(detection, documentKey);
    const activeGeneration = this.navigationGeneration;
    const activeRuleVersion = this.ruleVersion;

    const mounted = options.updateExisting
      ? this.deps.overlay.updateDisplayedDetection(detection, callbacks, fallbackNotice)
      : options.promoteExisting
        ? this.deps.overlay.promoteTransitionCover(detection, callbacks, fallbackNotice)
        : this.deps.overlay.show(detection, callbacks, fallbackNotice);

    if (!mounted) {
      this.deps.decisionEngine.markMountFailed(documentKey);
      this.deps.diagnostics?.record('overlay_mounted', {
        traceId: options.traceId,
        ok: false,
        reason: 'mount_failed',
      });
      this.syncSearchMonitor();
      return;
    }

    this.activeTransitionGeneration = null;
    this.deps.decisionEngine.markBlocked(documentKey);
    this.syncSearchMonitor();
    this.deps.diagnostics?.record('overlay_mounted', {
      traceId: options.traceId,
      ok: true,
      source: detection.detectionSource,
    });

    const isSameOverlayGeneration = (): boolean =>
      !this.isCleanedUp &&
      this.deps.overlay.isActive() &&
      !this.deps.overlay.isTransitionCoverActive() &&
      this.navigationGeneration === activeGeneration &&
      this.ruleVersion === activeRuleVersion;

    void this.deps.onFetchVisualReminder(options.traceId).then((response) => {
      if (!isSameOverlayGeneration()) {
        return;
      }
      if (response?.ok) {
        this.deps.overlay.updateVisualReminder(response.data);
        this.deps.diagnostics?.record('visual_reminder_hydrated', {
          traceId: options.traceId,
          ok: true,
          reason: response.data.type,
        });
      } else {
        this.deps.diagnostics?.record('visual_reminder_hydrated', {
          traceId: options.traceId,
          ok: false,
          reason: 'visual_fetch_failed',
        });
      }
    });

    const soundConfigured =
      this.currentSettings.intervention.soundEnabled &&
      this.currentSettings.intervention.soundType !== 'none';

    if (options.triggerAudio !== false && soundConfigured) {
      void this.deps
        .onTriggerAudio(detection, documentKey, options.traceId)
        .then((response) => {
          if (!isSameOverlayGeneration()) {
            return;
          }
          if (response?.ok) {
            this.deps.overlay.updateAudioStatus(response.data);
            this.deps.diagnostics?.record('audio_status_settled', {
              traceId: options.traceId,
              ok: response.data.started,
              reason: response.data.reason,
            });
          } else {
            this.deps.diagnostics?.record('audio_status_settled', {
              traceId: options.traceId,
              ok: false,
              reason: 'audio_ipc_failed',
            });
          }
        });
    } else {
      if (soundConfigured) {
        this.deps.overlay.updateAudioStatus({
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled: true,
          soundType: this.currentSettings.intervention.soundType,
          reason: 'ready',
        });
      }
      if (!options.skipReport) {
        void this.deps.onReportDetection(
          detection,
          documentKey,
          this.currentUrl,
          options.traceId
        );
      }
    }
  }
}
