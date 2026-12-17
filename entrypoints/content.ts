import { browser } from 'wxt/browser';
import { isExtensionContextValid, logDevWarning } from '../browser/browser-adapter';
import { DomMonitor } from '../content/dom-monitor';
import { PageScanner } from '../content/page-scanner';
import { ProtectionOverlay } from '../content/protection-overlay';
import { SearchMonitor } from '../content/search-monitor';
import { BlockDecisionEngine } from '../engine/block-decision-engine';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import type { AudioPlaybackStatus } from '../intervention/intervention-types';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import { DiagnosticRecorder } from '../shared/diagnostics';
import type {
  ExtensionMessage,
  GoBackResponseData,
  MessageResponse,
  ProtectionStateResponseData,
  SoundStatusResponseData,
  VisualReminderResponseData,
} from '../shared/messages';
import type {
  DetectionResult,
  ExtensionSettings,
  KeywordEntry,
} from '../shared/types';
import { validateKeywordList } from '../storage/keyword-repository';
import { isUrlWhitelisted, validateSettings } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

const GO_BACK_IPC_TIMEOUT_MS = 1200;
const GO_BACK_URL_CHECK_MS = 450;

function hasCoreProtectionSettingsChanged(
  prev: ExtensionSettings,
  next: ExtensionSettings
): boolean {
  if (
    prev.protectionEnabled !== next.protectionEnabled ||
    prev.searchProtectionEnabled !== next.searchProtectionEnabled ||
    prev.pageProtectionEnabled !== next.pageProtectionEnabled ||
    prev.defaultBlockingMode !== next.defaultBlockingMode ||
    prev.whitelist.length !== next.whitelist.length
  ) {
    return true;
  }

  for (let i = 0; i < prev.whitelist.length; i += 1) {
    if (prev.whitelist[i] !== next.whitelist[i]) {
      return true;
    }
  }

  return false;
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_start',

  main(ctx) {
    const diagnostics = new DiagnosticRecorder(100);
    const safetyEngine = new TextSafetyEngine();
    const decisionEngine = new BlockDecisionEngine();
    const pageScanner = new PageScanner(safetyEngine);
    const overlay = new ProtectionOverlay();

    let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
    let currentKeywords: KeywordEntry[] = [];
    let currentUrl = window.location.href;
    let isInitialized = false;
    let isCleanedUp = false;
    let goBackFallbackTimer: number | null = null;
    let detachRetryTimer: number | null = null;
    let recentDetachCount = 0;
    let lastDetachWindowStart = 0;

    const getDocumentKey = (): string => currentUrl;

    const isSiteWhitelisted = (): boolean =>
      isUrlWhitelisted(currentUrl, currentSettings.whitelist);

    const shouldMonitorSearch = (): boolean =>
      !isCleanedUp &&
      isInitialized &&
      currentSettings.protectionEnabled &&
      currentSettings.searchProtectionEnabled &&
      !isSiteWhitelisted() &&
      !overlay.isActive();

    const shouldMonitorPage = (): boolean =>
      !isCleanedUp &&
      isInitialized &&
      currentSettings.protectionEnabled &&
      currentSettings.pageProtectionEnabled &&
      !isSiteWhitelisted() &&
      !overlay.isActive();

    const clearGoBackFallbackTimer = (): void => {
      if (goBackFallbackTimer !== null) {
        window.clearTimeout(goBackFallbackTimer);
        goBackFallbackTimer = null;
      }
    };

    const sendRuntimeMessage = async <T>(
      message: ExtensionMessage,
      traceId?: string
    ): Promise<MessageResponse<T> | null> => {
      if (!isExtensionContextValid()) {
        return null;
      }
      diagnostics.record('bg_message_sent', {
        traceId,
        messageType: message.type,
      });
      try {
        const res = (await browser.runtime.sendMessage(message)) as MessageResponse<T>;
        diagnostics.record('bg_response_received', {
          traceId,
          messageType: message.type,
          ok: Boolean(res?.ok),
        });
        return res;
      } catch (error) {
        diagnostics.record('bg_response_received', {
          traceId,
          messageType: message.type,
          ok: false,
          reason: 'send_failed',
        });
        logDevWarning(
          'Background message failed',
          error instanceof Error ? error.message : 'unknown_error'
        );
        return null;
      }
    };

    const sendBoundedGoBackRequest = async (
      detection: DetectionResult,
      documentKey: string,
      traceId?: string
    ): Promise<MessageResponse<GoBackResponseData> | null> => {
      let timeoutId: number | null = null;
      try {
        const ipcPromise = sendRuntimeMessage<GoBackResponseData>(
          {
            type: 'REQUEST_GO_BACK',
            payload: {
              detection,
              url: currentUrl,
              documentKey,
            },
          },
          traceId
        );
        const timeoutPromise = new Promise<null>((resolve) => {
          timeoutId = ctx.setTimeout(() => resolve(null), GO_BACK_IPC_TIMEOUT_MS);
        });
        return await Promise.race([ipcPromise, timeoutPromise]);
      } finally {
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }
      }
    };

    const createOverlayCallbacks = (
      detection: DetectionResult,
      documentKey: string
    ) => ({
      onGoBack: async () => {
        void sendRuntimeMessage({ type: 'REQUEST_STOP_SOUND' });
        const response = await sendBoundedGoBackRequest(detection, documentKey);
        if (response?.ok && response.data.navigated) {
          return { navigated: true, reason: response.data.reason };
        }
        return {
          navigated: false,
          reason: response?.ok ? response.data.reason : 'navigation_failed',
        };
      },
      onOpenSettings: () => {
        void sendRuntimeMessage({
          type: 'OPEN_OPTIONS_PAGE',
          payload: { section: 'keywords' },
        });
      },
      onPlaySound: async (): Promise<AudioPlaybackStatus> => {
        const response = await sendRuntimeMessage<SoundStatusResponseData>({
          type: 'REQUEST_PLAY_SOUND',
          payload: { forceBypassCooldown: true },
        });
        if (response?.ok) {
          return response.data;
        }
        return {
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled: currentSettings.intervention.soundEnabled,
          soundType: currentSettings.intervention.soundType,
          reason: 'sound_request_failed',
        };
      },
      onStopSound: async () => {
        await sendRuntimeMessage({ type: 'REQUEST_STOP_SOUND' });
      },
    });

    const showProtectionScreen = (
      detection: DetectionResult,
      fallbackNotice?: string,
      options: {
        triggerAudio?: boolean;
        promoteExisting?: boolean;
        traceId?: string;
        skipReport?: boolean;
      } = {}
    ): void => {
      const documentKey = getDocumentKey();
      const callbacks = createOverlayCallbacks(detection, documentKey);

      const mounted = options.promoteExisting
        ? overlay.promoteTransitionCover(detection, callbacks, fallbackNotice)
        : overlay.show(detection, callbacks, fallbackNotice);

      if (!mounted) {
        decisionEngine.markMountFailed(documentKey);
        diagnostics.record('overlay_mounted', {
          traceId: options.traceId,
          ok: false,
          reason: 'mount_failed',
        });
        return;
      }

      decisionEngine.markBlocked(documentKey);
      diagnostics.record('overlay_mounted', {
        traceId: options.traceId,
        ok: true,
        source: detection.detectionSource,
      });

      // Hydrate visual reminder independently so audio setup never delays visual display.
      void sendRuntimeMessage<VisualReminderResponseData>(
        { type: 'GET_VISUAL_REMINDER' },
        options.traceId
      ).then((response) => {
        if (!isCleanedUp && response?.ok) {
          overlay.updateVisualReminder(response.data);
          diagnostics.record('visual_reminder_hydrated', {
            traceId: options.traceId,
            ok: true,
            reason: response.data.type,
          });
        } else if (!isCleanedUp) {
          diagnostics.record('visual_reminder_hydrated', {
            traceId: options.traceId,
            ok: false,
            reason: 'visual_fetch_failed',
          });
        }
      });

      const soundConfigured =
        currentSettings.intervention.soundEnabled &&
        currentSettings.intervention.soundType !== 'none';

      if (options.triggerAudio !== false && soundConfigured) {
        void sendRuntimeMessage<SoundStatusResponseData>(
          {
            type: 'TRIGGER_INTERVENTION_AUDIO',
            payload: {
              detection,
              action: 'block_page',
              documentKey,
            },
          },
          options.traceId
        ).then((response) => {
          if (!isCleanedUp && response?.ok) {
            overlay.updateAudioStatus(response.data);
            diagnostics.record('audio_status_settled', {
              traceId: options.traceId,
              ok: response.data.started,
              reason: response.data.reason,
            });
          } else if (!isCleanedUp) {
            diagnostics.record('audio_status_settled', {
              traceId: options.traceId,
              ok: false,
              reason: 'audio_ipc_failed',
            });
          }
        });
      } else {
        if (soundConfigured) {
          overlay.updateAudioStatus({
            started: false,
            playing: false,
            blockedByAutoplay: false,
            soundEnabled: true,
            soundType: currentSettings.intervention.soundType,
            reason: 'ready',
          });
        }
        if (!options.skipReport) {
          void sendRuntimeMessage(
            {
              type: 'REPORT_DETECTION',
              payload: {
                detection,
                url: currentUrl,
                documentKey,
              },
            },
            options.traceId
          );
        }
      }
    };

    const handleDetection = async (
      detection: DetectionResult,
      traceId?: string
    ): Promise<void> => {
      if (isCleanedUp || !isExtensionContextValid() || isSiteWhitelisted()) {
        return;
      }

      const activeTraceId = traceId || diagnostics.createTraceId('det');
      const documentKey = getDocumentKey();
      const matchedEntry = currentKeywords.find(
        (entry) => entry.id === detection.matchedKeywordId
      );

      const decision = decisionEngine.evaluate({
        detection,
        settings: currentSettings,
        keywordEntry: matchedEntry,
        documentKey,
      });

      diagnostics.record('block_decision_completed', {
        traceId: activeTraceId,
        action: decision.action,
        reason: decision.reason,
        ok: decision.shouldBlock,
      });

      if (!decision.shouldBlock || !decision.detection) {
        return;
      }

      if (decision.action === 'go_back') {
        if (window.history.length <= 1) {
          decisionEngine.markGoBackFailed(documentKey);
          showProtectionScreen(
            decision.detection,
            'Previous page history was unavailable, so this page was blocked instead.',
            { triggerAudio: true, traceId: activeTraceId }
          );
          return;
        }

        // Cover the viewport immediately so harmful content is not exposed during IPC.
        const covered = overlay.showTransitionCover();
        diagnostics.record('overlay_mounted', {
          traceId: activeTraceId,
          ok: covered,
          reason: covered ? 'transition_cover' : 'transition_cover_failed',
        });

        const goBackResponse = await sendBoundedGoBackRequest(
          decision.detection,
          documentKey,
          activeTraceId
        );

        if (isCleanedUp) {
          return;
        }

        // URL might have already changed while awaiting Go Back.
        if (window.location.href !== currentUrl) {
          domMonitor.syncUrl(window.location.href);
          return;
        }

        if (!goBackResponse || !goBackResponse.ok || !goBackResponse.data.navigated) {
          decisionEngine.markGoBackFailed(documentKey);
          showProtectionScreen(
            decision.detection,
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

        clearGoBackFallbackTimer();
        goBackFallbackTimer = ctx.setTimeout(() => {
          goBackFallbackTimer = null;
          if (
            !isCleanedUp &&
            window.location.href === currentUrl &&
            (!overlay.isActive() || overlay.isTransitionCoverActive())
          ) {
            decisionEngine.markGoBackFailed(documentKey);
            showProtectionScreen(
              decision.detection!,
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

      showProtectionScreen(decision.detection, undefined, {
        triggerAudio: true,
        traceId: activeTraceId,
      });
    };

    const searchMonitor = new SearchMonitor(safetyEngine, (detection) => {
      const traceId = diagnostics.createTraceId('search');
      diagnostics.record('match_found', {
        traceId,
        source: detection.detectionSource,
        matchRule: detection.matchRule,
      });
      void handleDetection(detection, traceId);
    });

    const domMonitor = new DomMonitor(pageScanner, {
      onDetection: (detection, traceId) => {
        void handleDetection(detection, traceId);
      },
      onUrlChanged: (newUrl) => {
        clearGoBackFallbackTimer();
        decisionEngine.resetDocument(currentUrl);
        currentUrl = newUrl;
        if (overlay.isActive()) {
          overlay.remove();
        }
        applyConfiguration();
      },
      onOverlayDetached: () => {
        if (isCleanedUp || !isInitialized || isSiteWhitelisted()) {
          return;
        }
        const documentKey = getDocumentKey();
        if (!decisionEngine.isDocumentBlocked(documentKey)) {
          return;
        }

        // Clean overlay internal references without breaking loop-prevention history.
        if (!overlay.isActive()) {
          overlay.remove();
        }
        decisionEngine.markOverlayDetached(documentKey);
        pageScanner.clearCache();

        const now = Date.now();
        if (now - lastDetachWindowStart > 1000) {
          lastDetachWindowStart = now;
          recentDetachCount = 0;
        }
        recentDetachCount += 1;

        if (recentDetachCount <= 3) {
          domMonitor.notifyConfigurationReady();
        } else if (detachRetryTimer === null) {
          // Guard against hostile removal loops while keeping protection active.
          detachRetryTimer = ctx.setTimeout(() => {
            detachRetryTimer = null;
            if (!isCleanedUp) {
              domMonitor.notifyConfigurationReady();
            }
          }, 80);
        }
      },
      isConfigReady: () => isInitialized,
      shouldScan: () => shouldMonitorPage(),
      diagnostics,
    });

    const applyConfiguration = (): void => {
      if (isCleanedUp) {
        return;
      }

      safetyEngine.setBuiltInProtectionEnabled(currentSettings.protectionEnabled);
      safetyEngine.updateKeywords(currentKeywords);
      pageScanner.clearCache();
      searchMonitor.setEnabled(shouldMonitorSearch());

      if (!currentSettings.protectionEnabled || isSiteWhitelisted()) {
        clearGoBackFallbackTimer();
        if (overlay.isActive()) {
          overlay.remove();
        }
        decisionEngine.resetDocument(getDocumentKey());
        return;
      }

      domMonitor.notifyConfigurationReady();
    };

    const loadInitialState = async (): Promise<void> => {
      // Fast local read directly from storage with background fallback.
      const stored = await storageService.getMany([
        STORAGE_KEYS.SETTINGS,
        STORAGE_KEYS.KEYWORDS,
      ]);

      if (
        Object.prototype.hasOwnProperty.call(stored, STORAGE_KEYS.SETTINGS) ||
        Object.prototype.hasOwnProperty.call(stored, STORAGE_KEYS.KEYWORDS)
      ) {
        currentSettings = validateSettings(stored[STORAGE_KEYS.SETTINGS]);
        currentKeywords = validateKeywordList(stored[STORAGE_KEYS.KEYWORDS]);
      } else {
        const response = await sendRuntimeMessage<ProtectionStateResponseData>({
          type: 'GET_PROTECTION_STATE',
        });
        if (response?.ok) {
          currentSettings = validateSettings(response.data.settings);
          currentKeywords = validateKeywordList(response.data.keywords);
        }
      }

      diagnostics.setEnabled(currentSettings.diagnosticsEnabled);
      diagnostics.record('content_init', {
        reason: document.readyState,
        count: currentKeywords.length,
        ok: true,
      });

      isInitialized = true;
      applyConfiguration();
    };

    const unsubscribeStorage = storageService.subscribe((changes) => {
      if (isCleanedUp) {
        return;
      }

      let shouldReapply = false;

      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        const nextSettings = validateSettings(changes[STORAGE_KEYS.SETTINGS]);
        diagnostics.setEnabled(nextSettings.diagnosticsEnabled);
        if (hasCoreProtectionSettingsChanged(currentSettings, nextSettings)) {
          shouldReapply = true;
        }
        currentSettings = nextSettings;
      }

      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        currentKeywords = validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]);
        shouldReapply = true;
      }

      if (shouldReapply) {
        decisionEngine.resetDocument(getDocumentKey());
        applyConfiguration();
      }
    });

    const handleRuntimeMessage = (
      rawMessage: unknown,
      _sender: unknown,
      sendResponse: (response?: unknown) => void
    ): boolean | void => {
      if (isCleanedUp || !rawMessage || typeof rawMessage !== 'object') {
        return false;
      }

      const message = rawMessage as ExtensionMessage;
      if (message.type === 'TAB_URL_CHANGED' && message.payload?.url) {
        domMonitor.syncUrl(message.payload.url);
        sendResponse({ ok: true, data: undefined });
        return false;
      }

      if (message.type === 'GET_CONTENT_DIAGNOSTICS') {
        if (!diagnostics.isEnabled()) {
          sendResponse({
            ok: false,
            error: 'Diagnostics mode is disabled. Enable it in Data & Reset settings first.',
          });
          return false;
        }
        sendResponse({
          ok: true,
          data: diagnostics.getSnapshot(),
        });
        return false;
      }

      return false;
    };

    if (browser?.runtime?.onMessage) {
      browser.runtime.onMessage.addListener(handleRuntimeMessage);
    }

    const cleanup = (): void => {
      if (isCleanedUp) {
        return;
      }
      isCleanedUp = true;
      clearGoBackFallbackTimer();
      if (detachRetryTimer !== null) {
        window.clearTimeout(detachRetryTimer);
        detachRetryTimer = null;
      }
      try {
        if (isExtensionContextValid() && browser?.runtime?.onMessage) {
          browser.runtime.onMessage.removeListener(handleRuntimeMessage);
        }
      } catch {
        // Ignore teardown errors if context already invalidated.
      }
      searchMonitor.destroy();
      domMonitor.destroy();
      unsubscribeStorage();
      overlay.remove();
      decisionEngine.clearAll();
    };

    ctx.onInvalidated(cleanup);

    searchMonitor.start();
    domMonitor.start();
    void loadInitialState();
  },
});
