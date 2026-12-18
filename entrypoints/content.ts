import { browser } from 'wxt/browser';
import { isExtensionContextValid, logDevWarning } from '../browser/browser-adapter';
import { DomMonitor } from '../content/dom-monitor';
import { PageScanner } from '../content/page-scanner';
import { ProtectionCoordinator } from '../content/protection-coordinator';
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
    let isInitialized = false;
    let isCleanedUp = false;
    let detachRetryTimer: number | null = null;
    let recentDetachCount = 0;
    let lastDetachWindowStart = 0;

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
      url: string,
      navigationGeneration: number,
      traceId?: string
    ): Promise<MessageResponse<GoBackResponseData> | null> => {
      let timeoutId: number | null = null;
      try {
        const ipcPromise = sendRuntimeMessage<GoBackResponseData>(
          {
            type: 'REQUEST_GO_BACK',
            payload: {
              detection,
              url,
              documentKey,
              navigationGeneration,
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

    let searchMonitor: SearchMonitor;
    let domMonitor: DomMonitor;

    const coordinator = new ProtectionCoordinator({
      safetyEngine,
      decisionEngine,
      pageScanner,
      overlay,
      diagnostics,
      getInitialUrl: () => window.location.href,
      getLiveUrl: () => window.location.href,
      getHistoryLength: () => window.history.length,
      isContextValid: () => isExtensionContextValid(),
      setTimeoutFn: (fn, ms) => ctx.setTimeout(fn, ms),
      clearTimeoutFn: (id) => window.clearTimeout(id),
      onSyncSearchMonitor: (enabled) => {
        searchMonitor.setEnabled(enabled);
      },
      onNotifyDomReady: () => {
        domMonitor.notifyConfigurationReady();
      },
      onDomSyncUrl: (url) => {
        domMonitor.syncUrl(url);
      },
      onSendGoBack: (detection, documentKey, url, navigationGeneration, traceId) =>
        sendBoundedGoBackRequest(
          detection,
          documentKey,
          url,
          navigationGeneration,
          traceId
        ),
      onReportDetection: (detection, documentKey, url, traceId) =>
        sendRuntimeMessage(
          {
            type: 'REPORT_DETECTION',
            payload: {
              detection,
              url,
              documentKey,
            },
          },
          traceId
        ),
      onFetchVisualReminder: (traceId) =>
        sendRuntimeMessage<VisualReminderResponseData>(
          { type: 'GET_VISUAL_REMINDER' },
          traceId
        ),
      onTriggerAudio: (detection, documentKey, traceId) =>
        sendRuntimeMessage<SoundStatusResponseData>(
          {
            type: 'TRIGGER_INTERVENTION_AUDIO',
            payload: {
              detection,
              action: 'block_page',
              documentKey,
            },
          },
          traceId
        ),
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
          soundEnabled: coordinator.getSettings().intervention.soundEnabled,
          soundType: coordinator.getSettings().intervention.soundType,
          reason: 'sound_request_failed',
        };
      },
      onStopSound: async () => {
        await sendRuntimeMessage({ type: 'REQUEST_STOP_SOUND' });
      },
      onOpenSettings: () => {
        void sendRuntimeMessage({
          type: 'OPEN_OPTIONS_PAGE',
          payload: { section: 'keywords' },
        });
      },
    });

    searchMonitor = new SearchMonitor(safetyEngine, (detection) => {
      const traceId = diagnostics.createTraceId('search');
      diagnostics.record('match_found', {
        traceId,
        source: detection.detectionSource,
        matchRule: detection.matchRule,
      });
      void coordinator.handleDetection(
        {
          ...detection,
          documentGeneration: coordinator.getNavigationGeneration(),
        },
        traceId
      );
    });

    domMonitor = new DomMonitor(pageScanner, {
      onDetection: (detection, traceId) => {
        void coordinator.handleDetection(
          {
            ...detection,
            documentGeneration: coordinator.getNavigationGeneration(),
          },
          traceId
        );
      },
      onUrlChanged: (newUrl) => {
        coordinator.handleUrlChange(newUrl);
      },
      onOverlayDetached: () => {
        if (
          isCleanedUp ||
          !isInitialized ||
          isUrlWhitelisted(
            coordinator.getCurrentUrl(),
            coordinator.getSettings().whitelist
          )
        ) {
          return;
        }
        const documentKey = coordinator.getDocumentKey();
        if (!decisionEngine.isDocumentBlocked(documentKey)) {
          return;
        }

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
      shouldScan: () => coordinator.shouldMonitorPage(),
      diagnostics,
    });

    const handleSameUrlSpaSignal = (): void => {
      if (isCleanedUp || !isInitialized) {
        return;
      }
      const liveUrl = window.location.href;
      if (liveUrl === coordinator.getCurrentUrl()) {
        coordinator.handleSameUrlRouteTransition();
      }
    };

    window.addEventListener('popstate', handleSameUrlSpaSignal, false);
    window.addEventListener('hashchange', handleSameUrlSpaSignal, false);
    const navApi = (window as unknown as { navigation?: EventTarget }).navigation;
    if (navApi && typeof navApi.addEventListener === 'function') {
      navApi.addEventListener('currententrychange', handleSameUrlSpaSignal);
    }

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
      coordinator.initializeState(currentSettings, currentKeywords);
    };

    const unsubscribeStorage = storageService.subscribe((changes) => {
      if (isCleanedUp) {
        return;
      }

      let coreChanged = false;

      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        const nextSettings = validateSettings(changes[STORAGE_KEYS.SETTINGS]);
        diagnostics.setEnabled(nextSettings.diagnosticsEnabled);
        if (hasCoreProtectionSettingsChanged(currentSettings, nextSettings)) {
          coreChanged = true;
        }
        currentSettings = nextSettings;
      }

      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        currentKeywords = validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]);
        coreChanged = true;
      }

      coordinator.updateConfiguration(currentSettings, currentKeywords, {
        coreChanged,
      });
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
      if (detachRetryTimer !== null) {
        window.clearTimeout(detachRetryTimer);
        detachRetryTimer = null;
      }
      window.removeEventListener('popstate', handleSameUrlSpaSignal, false);
      window.removeEventListener('hashchange', handleSameUrlSpaSignal, false);
      if (navApi && typeof navApi.removeEventListener === 'function') {
        navApi.removeEventListener('currententrychange', handleSameUrlSpaSignal);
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
      coordinator.destroy();
    };

    ctx.onInvalidated(cleanup);

    searchMonitor.start();
    domMonitor.start();
    void loadInitialState();
  },
});
