import { browser } from 'wxt/browser';
import { detectionController } from '../background/detection-controller';
import { registerBackgroundMessageHandler } from '../background/message-handler';

export default defineBackground({
  main() {
    registerBackgroundMessageHandler();

    browser.runtime.onInstalled.addListener(() => {
      void detectionController.initializeStorage();
    });

    browser.runtime.onStartup?.addListener(() => {
      void detectionController.initializeStorage();
    });

    void detectionController.initializeStorage();
  },
});
