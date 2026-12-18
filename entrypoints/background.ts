import { browser } from 'wxt/browser';
import { detectionController } from '../background/detection-controller';
import { registerBackgroundMessageHandler } from '../background/message-handler';
import { websiteProtectionController } from '../background/website-protection-controller';
import { protectionLockController } from '../protection-lock/protection-lock-controller';
import { STORAGE_KEYS } from '../shared/constants';
import { settingsRepository, validateSettings } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';

export default defineBackground({
  main() {
    registerBackgroundMessageHandler();
    websiteProtectionController.subscribeToStorageChanges();
    storageService.subscribe((changes) => {
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        const nextSettings = validateSettings(changes[STORAGE_KEYS.SETTINGS]);
        protectionLockController.setDiagnosticsEnabled(nextSettings.diagnosticsEnabled);
      }
    });

    const boot = async () => {
      await detectionController.initializeStorage();
      const settings = await settingsRepository.getSettings();
      protectionLockController.setDiagnosticsEnabled(settings.diagnosticsEnabled);
      await protectionLockController.initialize();
      await websiteProtectionController.initialize();
    };

    browser.alarms?.onAlarm?.addListener((alarm) => {
      if (alarm && typeof alarm.name === 'string') {
        void protectionLockController.handleAlarmFired(alarm.name);
      }
    });

    browser.runtime.onInstalled.addListener(() => {
      void boot();
    });

    browser.runtime.onStartup?.addListener(() => {
      void protectionLockController.handleBrowserStartup().then(() => boot());
    });

    browser.tabs?.onActivated?.addListener((activeInfo) => {
      void protectionLockController.handleTabActivated({
        tabId: activeInfo.tabId,
        windowId: activeInfo.windowId,
      });
    });

    browser.tabs?.onRemoved?.addListener((tabId) => {
      void protectionLockController.handleTabRemoved(tabId);
    });

    const windowsApi = (
      browser as unknown as {
        windows?: {
          onFocusChanged?: {
            addListener?: (cb: (windowId: number) => void) => void;
          };
        };
      }
    )?.windows;
    windowsApi?.onFocusChanged?.addListener?.((windowId) => {
      void protectionLockController.handleWindowFocusChanged(windowId);
    });

    browser.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
      void protectionLockController.handleTabUpdated(tabId, {
        url: typeof changeInfo.url === 'string' ? changeInfo.url : undefined,
      });

      if (
        typeof changeInfo.url === 'string' &&
        /^https?:\/\//i.test(changeInfo.url)
      ) {
        void browser.tabs
          .sendMessage(tabId, {
            type: 'TAB_URL_CHANGED',
            payload: { url: changeInfo.url },
          })
          .catch(() => {
            // Tab may not have content script injected yet.
          });
      }
    });

    void boot();
  },
});
