import { browser } from 'wxt/browser';
import { isExtensionContextValid, logDevWarning } from '../browser/browser-adapter';
import { DomMonitor } from '../content/dom-monitor';
import { PageScanner } from '../content/page-scanner';
import { ProtectionOverlay } from '../content/protection-overlay';
import { SearchMonitor } from '../content/search-monitor';
import { BlockDecisionEngine } from '../engine/block-decision-engine';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import type {
  AudioPlaybackStatus,
  VisualReminderPayload,
} from '../intervention/intervention-types';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import type {
  ExecuteInterventionResponseData,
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
    const safetyEngine = new TextSafetyEngine();
    const decisionEngine = new BlockDecisionEngine();
    const pageScanner = new PageScanner(safetyEngine);
    const overlay = new ProtectionOverlay();

    let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
    let currentKeywords: KeywordEntry[] = [];
    let currentUrl = window.location.href;
    let isInitialized = false;
    let isCleanedUp = false;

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

    const sendRuntimeMessage = async <T>(
      message: ExtensionMessage
    ): Promise<MessageResponse<T> | null> => {
      if (!isExtensionContextValid()) {
        return null;
      }
      try {
        return (await browser.runtime.sendMessage(message)) as MessageResponse<T>;
      } catch (error) {
        logDevWarning(
          'Background message failed',
          error instanceof Error ? error.message : 'unknown_error'
        );
        return null;
      }
    };

    const showProtectionScreen = (
      detection: DetectionResult,
      fallbackNotice?: string,
      options: { triggerAudio: boolean } = { triggerAudio: true }
    ): void => {
      const documentKey = getDocumentKey();
      decisionEngine.markBlocked(documentKey);

      overlay.show(
        detection,
        {
          onGoBack: async () => {
            void sendRuntimeMessage({ type: 'REQUEST_STOP_SOUND' });
            const response = await sendRuntimeMessage<GoBackResponseData>({
              type: 'REQUEST_GO_BACK',
              payload: {
                detection,
                url: currentUrl,
                documentKey,
              },
            });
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
        },
        fallbackNotice
      );

      // Hydrate visual reminder and audio status asynchronously so blocking is never delayed.
      if (options.triggerAudio) {
        void sendRuntimeMessage<ExecuteInterventionResponseData>({
          type: 'EXECUTE_INTERVENTION',
          payload: {
            detection,
            action: 'block_page',
            url: currentUrl,
            documentKey,
            triggerAudio: true,
          },
        }).then((response) => {
          if (!isCleanedUp && response?.ok) {
            overlay.updateIntervention(response.data.visual, response.data.audio);
          }
        });
      } else {
        void sendRuntimeMessage<VisualReminderResponseData>({
          type: 'GET_VISUAL_REMINDER',
        }).then((response) => {
          if (!isCleanedUp && response?.ok) {
            const fallbackAudioStatus: AudioPlaybackStatus | null =
              currentSettings.intervention.soundEnabled &&
              currentSettings.intervention.soundType !== 'none'
                ? {
                    started: false,
                    playing: false,
                    blockedByAutoplay: false,
                    soundEnabled: true,
                    soundType: currentSettings.intervention.soundType,
                    reason: 'ready',
                  }
                : null;
            overlay.updateIntervention(
              response.data as VisualReminderPayload,
              fallbackAudioStatus
            );
          }
        });
      }
    };

    const handleDetection = async (detection: DetectionResult): Promise<void> => {
      if (isCleanedUp || !isExtensionContextValid() || isSiteWhitelisted()) {
        return;
      }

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

      if (!decision.shouldBlock || !decision.detection) {
        return;
      }

      if (decision.action === 'go_back') {
        // Trigger optional sound non-blockingly if configured, without delaying navigation.
        if (
          currentSettings.intervention.soundEnabled &&
          currentSettings.intervention.soundType !== 'none'
        ) {
          void sendRuntimeMessage<ExecuteInterventionResponseData>({
            type: 'EXECUTE_INTERVENTION',
            payload: {
              detection: decision.detection,
              action: 'go_back',
              url: currentUrl,
              documentKey,
              triggerAudio: true,
            },
          });
        }

        // Immediate client-side check: if tab has no history, fall back immediately without looping.
        if (window.history.length <= 1) {
          decisionEngine.markGoBackFailed(documentKey);
          showProtectionScreen(
            decision.detection,
            'Previous page history was unavailable, so this page was blocked instead.',
            {
              triggerAudio: !(
                currentSettings.intervention.soundEnabled &&
                currentSettings.intervention.soundType !== 'none'
              ),
            }
          );
          return;
        }

        const goBackResponse = await sendRuntimeMessage<GoBackResponseData>({
          type: 'REQUEST_GO_BACK',
          payload: {
            detection: decision.detection,
            url: currentUrl,
            documentKey,
          },
        });

        if (!goBackResponse || !goBackResponse.ok || !goBackResponse.data.navigated) {
          decisionEngine.markGoBackFailed(documentKey);
          showProtectionScreen(
            decision.detection,
            'Unable to navigate back cleanly. The page has been blocked instead.',
            { triggerAudio: false }
          );
          return;
        }

        // Safety fallback if the tab URL did not actually change after goBack resolved.
        ctx.setTimeout(() => {
          if (!isCleanedUp && window.location.href === currentUrl && !overlay.isActive()) {
            decisionEngine.markGoBackFailed(documentKey);
            showProtectionScreen(
              decision.detection!,
              'Navigation remained on this page, so protection overlay was activated.',
              { triggerAudio: false }
            );
          }
        }, 450);

        return;
      }

      showProtectionScreen(decision.detection, undefined, { triggerAudio: true });
    };

    const searchMonitor = new SearchMonitor(safetyEngine, (detection) => {
      void handleDetection(detection);
    });

    const domMonitor = new DomMonitor(pageScanner, {
      onDetection: (detection) => {
        void handleDetection(detection);
      },
      onUrlChanged: (newUrl) => {
        decisionEngine.resetDocument(currentUrl);
        currentUrl = newUrl;
        if (overlay.isActive()) {
          overlay.remove();
        }
        applyConfiguration();
      },
      shouldScan: () => shouldMonitorPage(),
    });

    const applyConfiguration = (): void => {
      if (isCleanedUp) {
        return;
      }

      safetyEngine.updateKeywords(currentKeywords);
      pageScanner.clearCache();
      searchMonitor.setEnabled(shouldMonitorSearch());

      if (!currentSettings.protectionEnabled || isSiteWhitelisted()) {
        if (overlay.isActive()) {
          overlay.remove();
        }
        decisionEngine.resetDocument(getDocumentKey());
        return;
      }

      if (shouldMonitorPage() && document.readyState !== 'loading') {
        const match = pageScanner.scanDocument();
        if (match) {
          void handleDetection(match);
        }
      }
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
        if (hasCoreProtectionSettingsChanged(currentSettings, nextSettings)) {
          shouldReapply = true;
        }
        currentSettings = nextSettings;
      }

      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        currentKeywords = validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]);
        shouldReapply = true;
      }

      // Do not rescan webpage DOM or reinitialize observers if only intervention settings changed.
      if (shouldReapply) {
        decisionEngine.resetDocument(getDocumentKey());
        applyConfiguration();
      }
    });

    const cleanup = (): void => {
      if (isCleanedUp) {
        return;
      }
      isCleanedUp = true;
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
