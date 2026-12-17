import { browser } from 'wxt/browser';
import { detectionController } from '../background/detection-controller';
import { registerBackgroundMessageHandler } from '../background/message-handler';
import { websiteProtectionController } from '../background/website-protection-controller';

export default defineBackground({
  main() {
    registerBackgroundMessageHandler();
    websiteProtectionController.subscribeToStorageChanges();

    const boot = async () => {
      await detectionController.initializeStorage();
      await websiteProtectionController.initialize();
    };

    browser.runtime.onInstalled.addListener(() => {
      void boot();
    });

    browser.runtime.onStartup?.addListener(() => {
      void boot();
    });

    void boot();
  },
});
