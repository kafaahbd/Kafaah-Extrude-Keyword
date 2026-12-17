import { browser } from 'wxt/browser';
import { openOptionsPageSafe } from '../browser/browser-adapter';
import { interventionController } from '../intervention/intervention-controller';
import type {
  ExecuteInterventionResponseData,
  ExtensionMessage,
  GoBackResponseData,
  MessageResponse,
  ProtectionStateResponseData,
  SoundStatusResponseData,
  VisualReminderResponseData,
  WebsiteAccessCheckResponseData,
  WebsiteDnrStatusResponseData,
} from '../shared/messages';
import { detectionController } from './detection-controller';
import { navigationController } from './navigation-controller';
import { websiteProtectionController } from './website-protection-controller';

function isValidExtensionMessage(raw: unknown): raw is ExtensionMessage {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const candidate = raw as { type?: unknown };
  return typeof candidate.type === 'string';
}

async function routeMessage(
  message: ExtensionMessage,
  senderTabId: number | undefined
): Promise<MessageResponse<unknown>> {
  switch (message.type) {
    case 'GET_PROTECTION_STATE': {
      const state: ProtectionStateResponseData =
        await detectionController.getProtectionState();
      return { ok: true, data: state };
    }

    case 'REPORT_DETECTION': {
      detectionController.recordDetectionEvent(message.payload.detection);
      return { ok: true, data: undefined };
    }

    case 'EXECUTE_INTERVENTION': {
      detectionController.recordDetectionEvent(message.payload.detection);
      const result: ExecuteInterventionResponseData =
        await interventionController.execute({
          detection: message.payload.detection,
          action: message.payload.action,
          documentKey: message.payload.documentKey,
          triggerAudio: message.payload.triggerAudio,
        });
      return { ok: true, data: result };
    }

    case 'GET_VISUAL_REMINDER': {
      const visual: VisualReminderResponseData =
        await interventionController.getVisualReminder();
      return { ok: true, data: visual };
    }

    case 'REQUEST_PLAY_SOUND': {
      const status: SoundStatusResponseData =
        await interventionController.playManualOrPreviewSound(
          message.payload ?? {}
        );
      return { ok: true, data: status };
    }

    case 'REQUEST_STOP_SOUND': {
      await interventionController.stopSound();
      return { ok: true, data: undefined };
    }

    case 'REQUEST_GO_BACK': {
      detectionController.recordDetectionEvent(message.payload.detection);
      const goBackResult: GoBackResponseData =
        await navigationController.handleGoBackRequest(
          senderTabId,
          message.payload.documentKey
        );
      return { ok: true, data: goBackResult };
    }

    case 'OPEN_OPTIONS_PAGE': {
      const opened = await openOptionsPageSafe(message.payload?.section);
      return opened
        ? { ok: true, data: undefined }
        : { ok: false, error: 'Unable to open options page.' };
    }

    case 'STATE_UPDATED': {
      return { ok: true, data: undefined };
    }

    case 'SYNC_WEBSITE_RULES': {
      const status: WebsiteDnrStatusResponseData =
        await websiteProtectionController.reconcileRules();
      return { ok: true, data: status };
    }

    case 'GET_WEBSITE_DNR_STATUS': {
      const current = websiteProtectionController.getDnrStatus();
      const status: WebsiteDnrStatusResponseData =
        current.lastSyncedAt === 0
          ? await websiteProtectionController.reconcileRules()
          : current;
      return { ok: true, data: status };
    }

    case 'CHECK_WEBSITE_ACCESS': {
      const result = await websiteProtectionController.evaluateUrlAccess(
        message.payload.url
      );
      const data: WebsiteAccessCheckResponseData = {
        blocked: result.action === 'block',
        hostname: result.requestHost,
        categoryName: result.matchedCategory,
      };
      return { ok: true, data };
    }

    default: {
      return { ok: false, error: 'Unsupported message type.' };
    }
  }
}

export function registerBackgroundMessageHandler(): void {
  browser.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    if (sender.id && browser.runtime?.id && sender.id !== browser.runtime.id) {
      sendResponse({ ok: false, error: 'Unauthorized sender.' });
      return false;
    }

    if (!isValidExtensionMessage(rawMessage)) {
      sendResponse({ ok: false, error: 'Malformed extension message.' });
      return false;
    }

    // Offscreen-targeted messages are handled exclusively by the offscreen document.
    if (
      rawMessage.type === 'OFFSCREEN_PLAY_AUDIO' ||
      rawMessage.type === 'OFFSCREEN_STOP_AUDIO'
    ) {
      return false;
    }

    const senderTabId = sender.tab?.id;

    routeMessage(rawMessage, senderTabId)
      .then((response) => {
        sendResponse(response);
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : 'Internal background error.',
        });
      });

    // Keep message channel open for async response across MV2 and MV3 targets.
    return true;
  });

  if (browser.tabs?.onRemoved) {
    browser.tabs.onRemoved.addListener((tabId) => {
      navigationController.clearTab(tabId);
    });
  }
}
