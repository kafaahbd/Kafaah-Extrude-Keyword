import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import {
  openOptionsPageSafe,
  sendRuntimeMessageWithTimeout,
} from '../../browser/browser-adapter';
import { BrandMark } from '../../components/ui/BrandMark';
import {
  formatActionTypeLabel,
  formatInvalidationReason,
  formatRemainingDurationMs,
} from '../../protection-lock/countdown-format';
import { validateStoredForegroundLockState } from '../../protection-lock/protection-lock-validator';
import { FOREGROUND_LOCK_LIMITS, STORAGE_KEYS } from '../../shared/constants';
import type {
  ForegroundLockStatusResponseData,
} from '../../shared/messages';
import type {
  ForegroundLockAttempt,
  ForegroundLockInvalidationReason,
} from '../../shared/types';
import { settingsRepository, validateSettings } from '../../storage/settings-repository';
import { storageService } from '../../storage/storage-service';

function readAttemptIdFromUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('attemptId');
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export default function App() {
  // Captured once per document lifecycle so this page never adopts another attempt's identity.
  const documentAttemptIdRef = useRef<string | null>(readAttemptIdFromUrl());
  const attemptId = documentAttemptIdRef.current;

  const [attempt, setAttempt] = useState<ForegroundLockAttempt | null>(null);
  const [protectionEnabled, setProtectionEnabled] = useState<boolean>(true);
  const [diagnosticsEnabled, setDiagnosticsEnabled] = useState<boolean>(false);
  const [lastSyncAt, setLastSyncAt] = useState<number>(() => Date.now());
  const [visualNowMs, setVisualNowMs] = useState<number>(() => Date.now());
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [hasFocusState, setHasFocusState] = useState<boolean>(
    () => document.visibilityState === 'visible' && document.hasFocus()
  );

  const attemptRef = useRef<ForegroundLockAttempt | null>(null);
  attemptRef.current = attempt;
  const diagnosticsEnabledRef = useRef<boolean>(false);
  diagnosticsEnabledRef.current = diagnosticsEnabled;
  const registeredAttemptIdRef = useRef<string | null>(null);
  const registrationInFlightRef = useRef<string | null>(null);
  const inFlightHeartbeatRef = useRef<boolean>(false);
  const heartbeatStartedLoggedForRef = useRef<string | null>(null);

  const emitDiagnostic = useCallback(
    (payload: {
      stage:
        | 'lock_heartbeat_started'
        | 'lock_old_document_unloaded'
        | 'lock_registration_rejected';
      attemptId?: string;
      action?: string;
      reason?: string;
      errorCode?: string;
      ok?: boolean;
      pageVisible?: boolean;
      windowHasFocus?: boolean;
    }) => {
      if (!diagnosticsEnabledRef.current) {
        return;
      }
      void sendRuntimeMessageWithTimeout({
        type: 'RECORD_LOCK_DIAGNOSTIC',
        payload,
      });
    },
    []
  );

  const applyResponseData = useCallback(
    (data: ForegroundLockStatusResponseData, expectedAttemptId: string | null) => {
      setProtectionEnabled(data.state.protectionEnabled);
      const nextAttempt = data.state.attempt;

      // Never let a document bound to attempt A overwrite its UI with attempt B's state.
      if (expectedAttemptId && nextAttempt && nextAttempt.attemptId !== expectedAttemptId) {
        return;
      }

      if (!expectedAttemptId && nextAttempt && !documentAttemptIdRef.current) {
        documentAttemptIdRef.current = nextAttempt.attemptId;
      }

      setAttempt(nextAttempt);
      setLastSyncAt(Date.now());
      setVisualNowMs(Date.now());

      if (nextAttempt && nextAttempt.status === 'active') {
        setHasFocusState(
          document.visibilityState === 'visible' && document.hasFocus()
        );
      } else if (nextAttempt && nextAttempt.status !== 'active') {
        setHasFocusState(false);
      }

      if (data.message) {
        setFeedback(data.message);
      }
    },
    []
  );

  const registerView = useCallback(
    async (targetAttemptId: string | null, force = false) => {
      const visible = document.visibilityState === 'visible';
      const focused = document.hasFocus();
      setHasFocusState(visible && focused);

      const effectiveId = documentAttemptIdRef.current ?? targetAttemptId;

      if (effectiveId && !force) {
        if (
          registeredAttemptIdRef.current === effectiveId ||
          registrationInFlightRef.current === effectiveId
        ) {
          return;
        }
      }

      if (effectiveId) {
        registrationInFlightRef.current = effectiveId;
      }

      try {
        if (!effectiveId) {
          const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
            type: 'GET_FOREGROUND_LOCK_STATE',
          });
          if (!res.ok) {
            setErrorBanner(res.error);
            return;
          }
          setErrorBanner(null);
          applyResponseData(res.data, null);
          return;
        }

        const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
          type: 'REGISTER_FOREGROUND_LOCK_VIEW',
          payload: {
            attemptId: effectiveId,
            pageVisible: visible,
            windowHasFocus: focused,
          },
        });

        if (!res.ok) {
          setErrorBanner(res.error);
          emitDiagnostic({
            stage: 'lock_registration_rejected',
            attemptId: effectiveId,
            errorCode: 'register_message_failed',
            reason: res.error,
            pageVisible: visible,
            windowHasFocus: focused,
            ok: false,
          });
          return;
        }

        const returned = res.data.state.attempt;
        if (returned && returned.attemptId !== effectiveId) {
          setErrorBanner('Background service returned an unexpected lock attempt.');
          return;
        }

        setErrorBanner(null);
        const isConfirmedActive =
          returned?.status === 'active' &&
          (returned.lifecycleState === 'foreground_active' ||
            returned.foregroundStartedAt !== null);

        if (
          isConfirmedActive ||
          (returned && returned.status !== 'active')
        ) {
          registeredAttemptIdRef.current = effectiveId;
        }

        applyResponseData(res.data, effectiveId);
      } finally {
        if (effectiveId && registrationInFlightRef.current === effectiveId) {
          registrationInFlightRef.current = null;
        }
        setLoading(false);
      }
    },
    [applyResponseData, emitDiagnostic]
  );

  const notifyInterrupted = useCallback(
    async (reason: ForegroundLockInvalidationReason) => {
      const boundId = documentAttemptIdRef.current;
      const current = attemptRef.current;
      if (!boundId || !current || current.attemptId !== boundId || current.status !== 'active') {
        return;
      }

      if (reason === 'page_unloaded') {
        emitDiagnostic({
          stage: 'lock_old_document_unloaded',
          attemptId: boundId,
          action: current.actionType,
          reason,
        });
      }

      setHasFocusState(false);
      setAttempt((prev) =>
        prev && prev.attemptId === boundId && prev.status === 'active'
          ? {
              ...prev,
              status: 'invalidated',
              lifecycleState: 'invalidated',
              invalidationReason: reason,
              verifiedElapsedMs: 0,
              foregroundStartedAt: null,
              lastHeartbeatAt: null,
            }
          : prev
      );

      const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
        type: 'FOREGROUND_LOCK_INTERRUPTED',
        payload: {
          attemptId: boundId,
          reason,
        },
      });
      if (res.ok) {
        applyResponseData(res.data, boundId);
      }
    },
    [applyResponseData, emitDiagnostic]
  );

  const sendForegroundHeartbeat = useCallback(async () => {
    const boundId = documentAttemptIdRef.current;
    const current = attemptRef.current;
    if (
      !boundId ||
      !current ||
      current.attemptId !== boundId ||
      current.status !== 'active' ||
      (current.lifecycleState !== 'foreground_active' && current.foregroundStartedAt === null) ||
      inFlightHeartbeatRef.current
    ) {
      return;
    }

    const visible = document.visibilityState === 'visible';
    const focused = document.hasFocus();
    if (!visible) {
      await notifyInterrupted('page_hidden');
      return;
    }

    inFlightHeartbeatRef.current = true;
    try {
      const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
        type: 'FOREGROUND_LOCK_HEARTBEAT',
        payload: {
          attemptId: boundId,
          pageVisible: true,
          windowHasFocus: focused,
        },
      });
      if (res.ok) {
        setErrorBanner(null);
        applyResponseData(res.data, boundId);
      } else {
        setErrorBanner(res.error);
      }
    } finally {
      inFlightHeartbeatRef.current = false;
    }
  }, [applyResponseData, notifyInterrupted]);

  useEffect(() => {
    void settingsRepository.getSettings().then((s) => {
      setDiagnosticsEnabled(s.diagnosticsEnabled);
    });

    const unsubscribe = storageService.subscribe((changes) => {
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        const nextSettings = validateSettings(changes[STORAGE_KEYS.SETTINGS]);
        setProtectionEnabled(nextSettings.protectionEnabled);
        setDiagnosticsEnabled(nextSettings.diagnosticsEnabled);
      }
      if (
        Object.prototype.hasOwnProperty.call(
          changes,
          STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT
        )
      ) {
        const parsed = validateStoredForegroundLockState(
          changes[STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT]
        );
        const boundId = documentAttemptIdRef.current;
        const matched = boundId
          ? parsed.activeAttempt?.attemptId === boundId
            ? parsed.activeAttempt
            : parsed.history.find((h) => h.attemptId === boundId) ?? null
          : parsed.activeAttempt;

        if (matched) {
          setAttempt(matched);
          setLastSyncAt(Date.now());
          setVisualNowMs(Date.now());
        }
      }
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    void registerView(attemptId);
  }, [attemptId, registerView]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        void notifyInterrupted('page_hidden');
      } else {
        setHasFocusState(document.hasFocus());
        const current = attemptRef.current;
        const boundId = documentAttemptIdRef.current;
        if (
          boundId &&
          current &&
          current.attemptId === boundId &&
          current.status === 'active' &&
          current.lifecycleState !== 'foreground_active' &&
          current.foregroundStartedAt === null
        ) {
          void registerView(boundId, true);
        }
      }
    };

    const onBlur = () => {
      setHasFocusState(false);
      if (document.visibilityState !== 'visible') {
        void notifyInterrupted('page_hidden');
        return;
      }
      // In-window DOM blurs (address bar, Find bar, extension popup) keep the owning tab/window focused;
      // defer window-focus authority to background tabs/windows verification instead of hard-resetting here.
      const current = attemptRef.current;
      const boundId = documentAttemptIdRef.current;
      if (
        boundId &&
        current &&
        current.attemptId === boundId &&
        current.status === 'active' &&
        (current.lifecycleState === 'foreground_active' || current.foregroundStartedAt !== null)
      ) {
        void sendForegroundHeartbeat();
      }
    };

    const onFocus = () => {
      const visible = document.visibilityState === 'visible';
      setHasFocusState(visible && document.hasFocus());
      const current = attemptRef.current;
      const boundId = documentAttemptIdRef.current;
      if (
        visible &&
        boundId &&
        current &&
        current.attemptId === boundId &&
        current.status === 'active' &&
        current.lifecycleState !== 'foreground_active' &&
        current.foregroundStartedAt === null
      ) {
        void registerView(boundId, true);
      }
    };

    const onPageHide = () => {
      void notifyInterrupted('page_unloaded');
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
    };
  }, [notifyInterrupted, registerView, sendForegroundHeartbeat]);

  const isForegroundActive = Boolean(
    attempt &&
      attempt.status === 'active' &&
      (attempt.lifecycleState === 'foreground_active' ||
        attempt.foregroundStartedAt !== null)
  );
  const activeConfirmedAttemptId = isForegroundActive && attempt ? attempt.attemptId : null;
  const registeringAttemptId =
    attempt && attempt.status === 'active' && !isForegroundActive
      ? attempt.attemptId
      : null;

  // Bounded registration polling while launch/focus is settling before starting heartbeats.
  useEffect(() => {
    if (!registeringAttemptId) {
      return;
    }

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void registerView(registeringAttemptId, true);
      }
    }, FOREGROUND_LOCK_LIMITS.REGISTRATION_POLL_MS);

    return () => {
      window.clearInterval(pollTimer);
    };
  }, [registerView, registeringAttemptId]);

  // Heartbeat loop starts ONLY once registration has confirmed 'foreground_active'.
  useEffect(() => {
    if (!activeConfirmedAttemptId) {
      return;
    }

    if (heartbeatStartedLoggedForRef.current !== activeConfirmedAttemptId) {
      heartbeatStartedLoggedForRef.current = activeConfirmedAttemptId;
      emitDiagnostic({
        stage: 'lock_heartbeat_started',
        attemptId: activeConfirmedAttemptId,
        action: attemptRef.current?.actionType,
        pageVisible: document.visibilityState === 'visible',
        windowHasFocus: document.hasFocus(),
        ok: true,
      });
    }

    const heartbeatTimer = window.setInterval(() => {
      void sendForegroundHeartbeat();
    }, FOREGROUND_LOCK_LIMITS.HEARTBEAT_INTERVAL_MS);

    const visualTimer = window.setInterval(() => {
      setVisualNowMs(Date.now());
    }, 250);

    return () => {
      window.clearInterval(heartbeatTimer);
      window.clearInterval(visualTimer);
    };
  }, [activeConfirmedAttemptId, emitDiagnostic, sendForegroundHeartbeat]);

  const remainingMs = useMemo(() => {
    if (!attempt) {
      return 0;
    }
    if (attempt.status === 'completed') {
      return 0;
    }
    if (attempt.status !== 'active') {
      return attempt.requiredDurationMs;
    }
    if (!isForegroundActive || !hasFocusState) {
      return Math.max(0, attempt.requiredDurationMs - attempt.verifiedElapsedMs);
    }
    const sinceSync = Math.max(0, Math.min(1100, visualNowMs - lastSyncAt));
    const effectiveElapsed = Math.min(
      attempt.requiredDurationMs,
      attempt.verifiedElapsedMs + sinceSync
    );
    return Math.max(0, attempt.requiredDurationMs - effectiveElapsed);
  }, [attempt, hasFocusState, isForegroundActive, lastSyncAt, visualNowMs]);

  const progressPercent = useMemo(() => {
    if (!attempt || attempt.requiredDurationMs <= 0) {
      return 0;
    }
    if (attempt.status === 'completed') {
      return 100;
    }
    if (attempt.status !== 'active' || !isForegroundActive) {
      return 0;
    }
    const elapsed = attempt.requiredDurationMs - remainingMs;
    return Math.min(100, Math.max(0, Math.round((elapsed / attempt.requiredDurationMs) * 100)));
  }, [attempt, isForegroundActive, remainingMs]);

  const handleRetry = async () => {
    if (!attempt || busy) {
      return;
    }
    setBusy(true);
    setFeedback(null);
    setErrorBanner(null);
    try {
      const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
        type: 'RETRY_FOREGROUND_LOCK_ATTEMPT',
        payload: {
          attemptId: attempt.attemptId,
          pageVisible: document.visibilityState === 'visible',
          windowHasFocus: document.hasFocus(),
        },
      });
      if (!res.ok) {
        setErrorBanner(res.error);
        return;
      }

      const nextAttempt = res.data?.state?.attempt;
      if (!nextAttempt) {
        setErrorBanner('Fresh lock attempt was not returned by background service.');
        return;
      }

      // Do NOT adopt the new attempt's identity or run countdown inside this stale document.
      if (nextAttempt.attemptId !== documentAttemptIdRef.current) {
        setFeedback(
          'A fresh Protection Lock tab has been opened for your new attempt. You can close this older tab.'
        );
      } else {
        applyResponseData(res.data, documentAttemptIdRef.current);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!attempt || busy) {
      return;
    }
    setBusy(true);
    setFeedback(null);
    setErrorBanner(null);
    try {
      const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
        type: 'CANCEL_FOREGROUND_LOCK_ATTEMPT',
        payload: { attemptId: attempt.attemptId },
      });
      if (!res.ok) {
        setErrorBanner(res.error);
        return;
      }
      applyResponseData(res.data, documentAttemptIdRef.current);
    } finally {
      setBusy(false);
    }
  };

  const status = attempt?.status;
  const lifecycleState = attempt?.lifecycleState;

  const activeHeadline = !isForegroundActive
    ? lifecycleState === 'launching'
      ? 'Preparing protection lock session...'
      : !hasFocusState
        ? 'Waiting for browser focus to start countdown'
        : 'Confirming foreground lock session...'
    : 'Stay on this screen to continue';

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-6 py-12 text-slate-900">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
          <BrandMark />
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold ${
              protectionEnabled
                ? 'border-teal-200 bg-teal-50 text-teal-800'
                : 'border-slate-200 bg-slate-100 text-slate-700'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {protectionEnabled ? 'All protection rules active' : 'Protection paused'}
            </span>
          </span>
        </div>

        {loading ? (
          <div className="py-12 text-center text-sm text-slate-500">
            Loading foreground protection lock state...
          </div>
        ) : !attempt ? (
          <div className="space-y-5 py-8">
            {errorBanner && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700"
              >
                {errorBanner}
              </div>
            )}
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                No active protection lock request
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                There is no active countdown request for this tab. Existing protection rules remain unchanged.
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void openOptionsPageSafe('protection_lock')}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800"
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                <span>Open settings</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {errorBanner && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700"
              >
                {errorBanner}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center gap-2.5">
                {status === 'active' && (
                  <Clock className="h-5 w-5 text-teal-700" aria-hidden="true" />
                )}
                {status === 'invalidated' && (
                  <AlertTriangle className="h-5 w-5 text-amber-600" aria-hidden="true" />
                )}
                {status === 'completed' && (
                  <CheckCircle2 className="h-5 w-5 text-teal-700" aria-hidden="true" />
                )}
                {(status === 'cancelled' || status === 'superseded') && (
                  <XCircle className="h-5 w-5 text-slate-500" aria-hidden="true" />
                )}

                <h1 className="text-xl font-bold tracking-tight text-slate-900">
                  {status === 'active'
                    ? activeHeadline
                    : status === 'invalidated'
                      ? 'Verification interrupted and reset'
                      : status === 'completed'
                        ? 'Foreground verification completed'
                        : status === 'superseded'
                          ? 'Replaced by newer request'
                          : 'Protection lock request cancelled'}
                </h1>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
                <p className="font-medium text-slate-800">
                  Requested action:{' '}
                  <span className="font-semibold text-slate-950">
                    {formatActionTypeLabel(attempt.actionType)}
                  </span>
                </p>
                {attempt.targetLabel && attempt.actionType !== 'disable_protection' && (
                  <p className="mt-1 text-xs text-slate-600">
                    Target: <span className="font-medium text-slate-900">{attempt.targetLabel}</span>
                  </p>
                )}
              </div>
            </div>

            {status === 'active' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center">
                <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">
                  {isForegroundActive
                    ? 'Continuous foreground time remaining'
                    : 'Waiting to start verified countdown'}
                </p>
                <p
                  data-testid="foreground-remaining-display"
                  className="mt-2 text-4xl font-bold tracking-tight text-slate-900 tabular-nums"
                >
                  {formatRemainingDurationMs(remainingMs)}
                </p>
                <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-teal-700 transition-[width] duration-200"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <p className="mt-3 text-xs text-slate-600 tabular-nums">
                  Required uninterrupted dwell: {Math.round(attempt.requiredDurationMs / 60_000)} min
                </p>
              </div>
            )}

            {status === 'invalidated' && (
              <div
                role="alert"
                className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
              >
                <p className="font-semibold">
                  Progress reset to 0 ({formatRemainingDurationMs(attempt.requiredDurationMs)} required)
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-amber-900">
                  {formatInvalidationReason(attempt.invalidationReason)} You must restart a fresh uninterrupted attempt from the beginning.
                </p>
              </div>
            )}

            {status === 'completed' && (
              <div className="rounded-xl border border-teal-200 bg-teal-50 p-5 text-sm text-teal-950">
                <p className="font-semibold">Action applied after uninterrupted foreground verification.</p>
                {feedback && (
                  <p className="mt-1 text-xs leading-relaxed text-teal-800">{feedback}</p>
                )}
              </div>
            )}

            {(status === 'cancelled' || status === 'superseded') && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-700">
                <p className="font-medium">
                  {status === 'superseded'
                    ? 'A newer protection lock request replaced this attempt. Progress was reset.'
                    : 'Request cancelled. All protection rules remain active.'}
                </p>
              </div>
            )}

            {status === 'active' && (
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs leading-relaxed text-slate-600">
                Leave this tab open, visible, and focused until the countdown reaches zero. Switching tabs, switching or minimizing windows, hiding the page, closing the tab, or restarting the browser resets the countdown back to 0.
              </div>
            )}

            {feedback && status !== 'completed' && (
              <p className="text-xs font-medium text-teal-700">{feedback}</p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 pt-5">
              {status === 'active' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                >
                  <XCircle className="h-4 w-4 text-slate-500" aria-hidden="true" />
                  <span>Cancel request</span>
                </button>
              )}

              {status === 'invalidated' && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void openOptionsPageSafe('protection_lock')}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                  >
                    Return to settings
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRetry()}
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    <span>{busy ? 'Opening fresh tab...' : 'Start fresh attempt'}</span>
                  </button>
                </>
              )}

              {(status === 'completed' || status === 'cancelled' || status === 'superseded') && (
                <button
                  type="button"
                  onClick={() => void openOptionsPageSafe('protection_lock')}
                  className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800"
                >
                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                  <span>Open settings</span>
                </button>
              )}
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-[11px] leading-relaxed text-slate-500">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              <p>
                Foreground protection lock enforces uninterrupted self-control within Kafaah Web Parenting. It cannot prevent browser-level extension removal, disabling in browser extension settings, or clearing extension storage.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
