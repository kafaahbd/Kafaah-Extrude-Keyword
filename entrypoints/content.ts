import { browser } from 'wxt/browser';
import { isExtensionContextValid, logDevWarning } from '../browser/browser-adapter';
import { DomMonitor } from '../content/dom-monitor';
import { PageScanner } from '../content/page-scanner';
import { ProtectionOverlay } from '../content/protection-overlay';
import { SearchMonitor } from '../content/search-monitor';
import { BlockDecisionEngine } from '../engine/block-decision-engine';
import { TextSafetyEngine } from '../engine/text-safety-engine';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import type {
  ExtensionMessage,
  GoBackResponseData,
  MessageResponse,
  ProtectionStateResponseData,
} from '../shared/messages';
import type {
  DetectionResult,
  ExtensionSettings,
  KeywordEntry,
} from '../shared/types';
import { validateKeywordList } from '../storage/keyword-repository';
import { isUrlWhitelisted, validateSettings } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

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
      fallbackNotice?: string
    ): void => {
      const documentKey = getDocumentKey();
      decisionEngine.markBlocked(documentKey);

      overlay.show(
        detection,
        {
          onGoBack: async () => {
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
        },
        fallbackNotice
      );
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
        // Immediate client-side check: if tab has no history, fall back immediately without looping.
        if (window.history.length <= 1) {
          decisionEngine.markGoBackFailed(documentKey);
          showProtectionScreen(
            decision.detection,
            'Previous page history was unavailable, so this page was blocked instead.'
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
            'Unable to navigate back cleanly. The page has been blocked instead.'
          );
          return;
        }

        // Safety fallback if the tab URL did not actually change after goBack resolved.
        ctx.setTimeout(() => {
          if (!isCleanedUp && window.location.href === currentUrl && !overlay.isActive()) {
            decisionEngine.markGoBackFailed(documentKey);
            showProtectionScreen(
              decision.detection!,
              'Navigation remained on this page, so protection overlay was activated.'
            );
          }
        }, 450);

        return;
      }

      void sendRuntimeMessage({
        type: 'REPORT_DETECTION',
        payload: {
          detection: decision.detection,
          url: currentUrl,
          documentKey,
        },
      });
      showProtectionScreen(decision.detection);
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

      let changed = false;
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        currentSettings = validateSettings(changes[STORAGE_KEYS.SETTINGS]);
        changed = true;
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        currentKeywords = validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]);
        changed = true;
      }

      if (changed) {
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
