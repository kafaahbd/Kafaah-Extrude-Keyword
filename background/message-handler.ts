import { browser } from 'wxt/browser';
import { openOptionsPageSafe } from '../browser/browser-adapter';
import { builtInRuleProvider } from '../engine/built-in-protection/built-in-rule-provider';
import { interventionController } from '../intervention/intervention-controller';
import { protectionLockController } from '../protection-lock/protection-lock-controller';
import type {
  ForegroundLockActionResult,
  ProtectionLockOperationResult,
} from '../protection-lock/protection-lock-types';
import type {
  BuiltInProtectionStatusResponseData,
  ExecuteInterventionResponseData,
  ExtensionMessage,
  ForegroundLockStatusResponseData,
  GoBackResponseData,
  MessageResponse,
  ProtectionLockOperationResponseData,
  ProtectionStateResponseData,
  SoundStatusResponseData,
  VisualReminderResponseData,
  WebsiteAccessCheckResponseData,
  WebsiteDnrStatusResponseData,
} from '../shared/messages';
import { settingsRepository } from '../storage/settings-repository';
import { detectionController } from './detection-controller';
import { navigationController } from './navigation-controller';
import { websiteProtectionController } from './website-protection-controller';

function toLockResponse(
  result: ProtectionLockOperationResult
): MessageResponse<ProtectionLockOperationResponseData> {
  if (!result.ok) {
    return { ok: false, error: result.error ?? 'Operation could not be completed.' };
  }
  return {
    ok: true,
    data: {
      appliedImmediately: result.appliedImmediately,
      pendingCreated: result.pendingCreated,
      message: result.message,
      action: result.action,
      foregroundAttempt: result.foregroundAttempt,
      settings: result.settings,
      keywords: result.keywords,
      pendingActions: result.pendingActions,
      completedNotifications: result.completedNotifications,
    },
  };
}

function toForegroundResponse(
  result: ForegroundLockActionResult
): MessageResponse<ForegroundLockStatusResponseData> {
  if (!result.ok) {
    return { ok: false, error: result.error ?? 'Operation could not be completed.' };
  }
  return {
    ok: true,
    data: {
      state: result.state,
      settings: result.settings,
      keywords: result.keywords,
      ...(result.message ? { message: result.message } : {}),
      ...(result.completedNotifications.length > 0
        ? { completedNotifications: result.completedNotifications }
        : {}),
    },
  };
}

function isValidExtensionMessage(raw: unknown): raw is ExtensionMessage {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const candidate = raw as { type?: unknown };
  return typeof candidate.type === 'string';
}

export async function handleExtensionMessage(
  rawMessage: unknown,
  senderTabId: number | undefined,
  senderWindowId: number | undefined
): Promise<MessageResponse<unknown>> {
  if (!isValidExtensionMessage(rawMessage)) {
    return { ok: false, error: 'Malformed extension message.' };
  }
  return routeMessage(rawMessage, senderTabId, senderWindowId);
}

async function routeMessage(
  message: ExtensionMessage,
  senderTabId: number | undefined,
  senderWindowId: number | undefined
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

    case 'TRIGGER_INTERVENTION_AUDIO': {
      detectionController.recordDetectionEvent(message.payload.detection);
      const status: SoundStatusResponseData =
        await interventionController.executeAudioOnly({
          detection: message.payload.detection,
          action: message.payload.action,
          documentKey: message.payload.documentKey,
        });
      return { ok: true, data: status };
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
          message.payload.documentKey,
          message.payload.navigationGeneration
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

    case 'GET_LOCK_DIAGNOSTICS': {
      const settings = await settingsRepository.getSettings();
      protectionLockController.setDiagnosticsEnabled(settings.diagnosticsEnabled);
      if (!settings.diagnosticsEnabled) {
        return {
          ok: false,
          error: 'Diagnostics mode is disabled. Enable it in Data & Reset settings first.',
        };
      }
      return {
        ok: true,
        data: protectionLockController.getLockDiagnosticsSnapshot(),
      };
    }

    case 'RECORD_LOCK_DIAGNOSTIC': {
      const settings = await settingsRepository.getSettings();
      protectionLockController.setDiagnosticsEnabled(settings.diagnosticsEnabled);
      if (settings.diagnosticsEnabled && typeof message.payload?.stage === 'string') {
        protectionLockController.recordExternalDiagnostic(message.payload.stage, {
          traceId: message.payload.attemptId,
          attemptId: message.payload.attemptId,
          action: message.payload.action,
          reason: message.payload.reason,
          errorCode: message.payload.errorCode,
          ok: message.payload.ok,
          tabId: senderTabId,
          windowId: senderWindowId,
          pageVisible: message.payload.pageVisible,
          windowHasFocus: message.payload.windowHasFocus,
        });
      }
      return { ok: true, data: undefined };
    }

    case 'GET_BUILT_IN_PROTECTION_STATUS': {
      const settings = await settingsRepository.getSettings();
      const status: BuiltInProtectionStatusResponseData =
        builtInRuleProvider.getPublicStatus(settings.protectionEnabled);
      return { ok: true, data: status };
    }

    case 'GET_PROTECTION_LOCK_STATE': {
      const res = await protectionLockController.getSnapshot();
      return toLockResponse(res);
    }

    case 'REQUEST_PROTECTION_TOGGLE': {
      const res = await protectionLockController.requestProtectionToggle(
        message.payload.enabled
      );
      return toLockResponse(res);
    }

    case 'REQUEST_REMOVE_CUSTOM_KEYWORD': {
      const res = await protectionLockController.requestRemoveCustomKeyword(
        message.payload.keywordId
      );
      return toLockResponse(res);
    }

    case 'REQUEST_UPDATE_CUSTOM_KEYWORD': {
      const res = await protectionLockController.requestUpdateCustomKeyword(
        message.payload.keywordId,
        message.payload.patch
      );
      return toLockResponse(res);
    }

    case 'REQUEST_UPDATE_DELAY_POLICY': {
      const res = await protectionLockController.requestUpdateDelayPolicy(
        message.payload
      );
      return toLockResponse(res);
    }

    case 'CANCEL_PENDING_ACTION': {
      const res = await protectionLockController.cancelPendingAction(
        message.payload.actionId
      );
      return toLockResponse(res);
    }

    case 'RECONCILE_PENDING_ACTIONS': {
      const res = await protectionLockController.reconcileDueActions();
      return toLockResponse(res);
    }

    case 'GET_FOREGROUND_LOCK_STATE': {
      const res = await protectionLockController.getForegroundLockState(
        message.payload?.attemptId
      );
      return toForegroundResponse(res);
    }

    case 'FOCUS_FOREGROUND_LOCK_TAB': {
      const res = await protectionLockController.focusForegroundLockTab(
        message.payload?.attemptId
      );
      return toForegroundResponse(res);
    }

    case 'REGISTER_FOREGROUND_LOCK_VIEW': {
      if (typeof message.payload?.attemptId !== 'string' || !message.payload.attemptId.trim()) {
        return { ok: false, error: 'Missing protection lock attempt ID.' };
      }
      const res = await protectionLockController.registerLockView({
        attemptId: message.payload.attemptId.trim(),
        senderTabId,
        senderWindowId,
        pageVisible: Boolean(message.payload.pageVisible),
        windowHasFocus: Boolean(message.payload.windowHasFocus),
      });
      return toForegroundResponse(res);
    }

    case 'FOREGROUND_LOCK_HEARTBEAT': {
      if (typeof message.payload?.attemptId !== 'string' || !message.payload.attemptId.trim()) {
        return { ok: false, error: 'Missing protection lock attempt ID.' };
      }
      const res = await protectionLockController.processHeartbeat({
        attemptId: message.payload.attemptId.trim(),
        senderTabId,
        senderWindowId,
        pageVisible: Boolean(message.payload.pageVisible),
        windowHasFocus: Boolean(message.payload.windowHasFocus),
      });
      return toForegroundResponse(res);
    }

    case 'FOREGROUND_LOCK_INTERRUPTED': {
      if (typeof message.payload?.attemptId !== 'string' || !message.payload.attemptId.trim()) {
        return { ok: false, error: 'Missing protection lock attempt ID.' };
      }
      const res = await protectionLockController.handlePageInterrupted(
        message.payload.attemptId.trim(),
        message.payload.reason
      );
      return toForegroundResponse(res);
    }

    case 'RETRY_FOREGROUND_LOCK_ATTEMPT': {
      if (typeof message.payload?.attemptId !== 'string' || !message.payload.attemptId.trim()) {
        return { ok: false, error: 'Missing protection lock attempt ID to restart.' };
      }
      const res = await protectionLockController.retryForegroundAttempt({
        attemptId: message.payload.attemptId.trim(),
        senderTabId,
        senderWindowId,
        pageVisible: message.payload.pageVisible,
        windowHasFocus: message.payload.windowHasFocus,
      });
      return toForegroundResponse(res);
    }

    case 'CANCEL_FOREGROUND_LOCK_ATTEMPT': {
      if (typeof message.payload?.attemptId !== 'string' || !message.payload.attemptId.trim()) {
        return { ok: false, error: 'Missing protection lock attempt ID to cancel.' };
      }
      const res = await protectionLockController.cancelForegroundAttempt(
        message.payload.attemptId.trim()
      );
      return toForegroundResponse(res);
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
    const senderWindowId = sender.tab?.windowId;

    routeMessage(rawMessage, senderTabId, senderWindowId)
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
