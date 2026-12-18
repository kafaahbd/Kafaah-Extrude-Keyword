import React, { useEffect, useState } from 'react';
import {
  Clock,
  ExternalLink,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  formatActionTypeLabel,
  formatDelayMinutesLabel,
  formatInvalidationReason,
  formatRemainingDurationMs,
  formatRemainingTime,
} from '../../protection-lock/countdown-format';
import { PROTECTION_LOCK_LIMITS } from '../../shared/constants';
import type {
  ForegroundLockAttempt,
  PendingDelayPolicyPatch,
  PendingProtectionAction,
  ProtectionLockSettings,
} from '../../shared/types';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface ProtectionLockPanelProps {
  protectionEnabled: boolean;
  lockSettings: ProtectionLockSettings;
  pendingActions: PendingProtectionAction[];
  foregroundAttempt?: ForegroundLockAttempt | null;
  nowMs: number;
  statusBanner?: { type: 'info' | 'error'; text: string } | null;
  lockBusy?: boolean;
  onUpdateDelayPolicy: (
    patch: PendingDelayPolicyPatch
  ) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onCancelPendingAction: (actionId: string) => Promise<void>;
  onFocusLockTab?: (attemptId?: string) => Promise<void>;
  onRetryForegroundAttempt?: (attemptId: string) => Promise<void>;
}

function isPreset(val: number): boolean {
  return (PROTECTION_LOCK_LIMITS.PRESET_DELAY_MINUTES as readonly number[]).includes(
    val
  );
}

export const ProtectionLockPanel: React.FC<ProtectionLockPanelProps> = ({
  protectionEnabled,
  lockSettings,
  pendingActions,
  foregroundAttempt = null,
  nowMs,
  statusBanner,
  lockBusy = false,
  onUpdateDelayPolicy,
  onCancelPendingAction,
  onFocusLockTab,
  onRetryForegroundAttempt,
}) => {
  const [enabledDraft, setEnabledDraft] = useState(lockSettings.enabled);
  const [deactDraft, setDeactDraft] = useState(lockSettings.deactivationDelayMinutes);
  const [kwDraft, setKwDraft] = useState(lockSettings.keywordRemovalDelayMinutes);
  const [maxDraft, setMaxDraft] = useState(lockSettings.maxDelayMinutes);
  const [saving, setSaving] = useState(false);
  const [localFeedback, setLocalFeedback] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setEnabledDraft(lockSettings.enabled);
    setDeactDraft(lockSettings.deactivationDelayMinutes);
    setKwDraft(lockSettings.keywordRemovalDelayMinutes);
    setMaxDraft(lockSettings.maxDelayMinutes);
  }, [lockSettings]);

  useEffect(() => {
    if (statusBanner) {
      setLocalFeedback(null);
    }
  }, [statusBanner]);

  const activePending = pendingActions.filter((item) => item.status === 'pending');

  const handleApplyPolicy = async (event: React.FormEvent) => {
    event.preventDefault();
    setLocalFeedback(null);
    setSaving(true);
    try {
      const res = await onUpdateDelayPolicy({
        enabled: enabledDraft,
        deactivationDelayMinutes: deactDraft,
        keywordRemovalDelayMinutes: kwDraft,
        maxDelayMinutes: maxDraft,
      });
      if (!res.ok) {
        setLocalFeedback({
          type: 'error',
          text: res.error ?? 'Unable to update delay policy.',
        });
      } else if (res.message) {
        setLocalFeedback({ type: 'info', text: res.message });
      }
    } finally {
      setSaving(false);
    }
  };

  const renderPresetButtons = (
    currentMinutes: number,
    onSelect: (mins: number) => void,
    maxAllowed: number
  ) => (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {PROTECTION_LOCK_LIMITS.PRESET_DELAY_MINUTES.filter(
        (preset) => preset <= maxAllowed
      ).map((preset) => {
        const selected = currentMinutes === preset;
        return (
          <button
            key={preset}
            type="button"
            onClick={() => onSelect(preset)}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              selected
                ? 'border-teal-700 bg-teal-50 text-teal-800'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {formatDelayMinutesLabel(preset)}
          </button>
        );
      })}
      {!isPreset(currentMinutes) && (
        <span className="rounded-md border border-teal-700 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800">
          Custom ({currentMinutes} min)
        </span>
      )}
    </div>
  );

  const feedbackToDisplay = localFeedback ?? statusBanner;

  return (
    <div className="space-y-5">
      <form
        onSubmit={(e) => void handleApplyPolicy(e)}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Foreground-verified protection lock
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Require uninterrupted foreground dwell inside the dedicated Protection Lock tab before master protection can be turned off or custom keywords can be deleted or weakened. Leaving or closing the tab resets progress to 0.
            </p>
          </div>
          <ToggleSwitch
            id="setting-protection-lock-enabled"
            checked={enabledDraft}
            onChange={(val) => setEnabledDraft(val)}
            ariaLabel="Enable delayed protection controls"
          />
        </div>

        <div className="mt-4 space-y-5">
          <div>
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="lock-deactivation-delay"
                className="text-xs font-semibold text-slate-800"
              >
                Protection deactivation delay (minutes)
              </label>
              <input
                id="lock-deactivation-delay"
                type="number"
                min={PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES}
                max={maxDraft}
                value={deactDraft}
                onChange={(e) => setDeactDraft(Number(e.target.value))}
                className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-right text-xs font-medium text-slate-900 tabular-nums focus:border-teal-700 focus:outline-none"
              />
            </div>
            {renderPresetButtons(deactDraft, setDeactDraft, maxDraft)}
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="lock-keyword-delay"
                className="text-xs font-semibold text-slate-800"
              >
                Custom keyword removal &amp; weakening delay (minutes)
              </label>
              <input
                id="lock-keyword-delay"
                type="number"
                min={PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES}
                max={maxDraft}
                value={kwDraft}
                onChange={(e) => setKwDraft(Number(e.target.value))}
                className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-right text-xs font-medium text-slate-900 tabular-nums focus:border-teal-700 focus:outline-none"
              />
            </div>
            {renderPresetButtons(kwDraft, setKwDraft, maxDraft)}
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="lock-max-delay"
                className="text-xs font-semibold text-slate-800"
              >
                Maximum allowed delay cap (1–1440 minutes)
              </label>
              <input
                id="lock-max-delay"
                type="number"
                min={PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES}
                max={PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES}
                value={maxDraft}
                onChange={(e) => setMaxDraft(Number(e.target.value))}
                className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-right text-xs font-medium text-slate-900 tabular-nums focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
          {!lockSettings.enabled
            ? 'Protection Lock is currently off (default). Turning off protection or deleting custom keywords applies immediately until you enable the lock with your chosen delay (1 minute minimum).'
            : protectionEnabled
              ? 'Increasing delays applies immediately. Reducing a delay or disabling the lock while protection is active waits under the currently enforced delay.'
              : 'Master protection is currently paused; delay policy changes apply immediately.'}
        </div>

        {feedbackToDisplay && (
          <p
            role={feedbackToDisplay.type === 'error' ? 'alert' : 'status'}
            className={`mt-3 text-xs font-medium ${
              feedbackToDisplay.type === 'error' ? 'text-red-600' : 'text-teal-700'
            }`}
          >
            {feedbackToDisplay.text}
          </p>
        )}

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            {saving ? 'Applying...' : 'Save delay policy'}
          </button>
        </div>
      </form>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Foreground lock verification
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              The countdown runs only while the dedicated lock tab remains open, active, and focused. Leaving, hiding, or restarting resets the attempt.
            </p>
          </div>
          <span className="text-xs font-semibold text-slate-700 tabular-nums">
            {foregroundAttempt &&
            (foregroundAttempt.status === 'active' ||
              foregroundAttempt.status === 'invalidated')
              ? '1 request'
              : activePending.length > 0
                ? `${activePending.length} pending`
                : 'None active'}
          </span>
        </div>

        {statusBanner && (
          <div
            role={statusBanner.type === 'error' ? 'alert' : 'status'}
            className={`mt-4 rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
              statusBanner.type === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-teal-200 bg-teal-50 text-teal-800'
            }`}
          >
            {statusBanner.text}
          </div>
        )}

        {foregroundAttempt &&
          (foregroundAttempt.status === 'active' ||
            foregroundAttempt.status === 'invalidated') && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {formatActionTypeLabel(foregroundAttempt.actionType)}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                        foregroundAttempt.status === 'invalidated'
                          ? 'border-amber-200 bg-amber-100 text-amber-900'
                          : 'border-teal-200 bg-teal-50 text-teal-800'
                      }`}
                    >
                      {foregroundAttempt.status === 'invalidated'
                        ? 'Interrupted & Reset'
                        : 'Requires Lock Tab Focus'}
                    </span>
                  </div>
                  {foregroundAttempt.targetLabel &&
                    foregroundAttempt.actionType !== 'disable_protection' && (
                      <p className="text-xs text-slate-700">
                        Target:{' '}
                        <span className="font-medium">
                          {foregroundAttempt.targetLabel}
                        </span>
                      </p>
                    )}
                  {foregroundAttempt.status === 'invalidated' ? (
                    <p className="text-xs text-amber-900">
                      {formatInvalidationReason(foregroundAttempt.invalidationReason)} Progress reset to 0 (
                      {formatRemainingDurationMs(foregroundAttempt.requiredDurationMs)} required).
                    </p>
                  ) : (
                    <p className="text-xs text-slate-600 tabular-nums">
                      Remaining uninterrupted dwell:{' '}
                      <span className="font-semibold text-slate-900">
                        {formatRemainingDurationMs(
                          Math.max(
                            0,
                            foregroundAttempt.requiredDurationMs -
                              foregroundAttempt.verifiedElapsedMs
                          )
                        )}
                      </span>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {foregroundAttempt.status === 'active' && onFocusLockTab && (
                    <button
                      type="button"
                      disabled={lockBusy}
                      onClick={() => void onFocusLockTab(foregroundAttempt.attemptId)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open lock tab</span>
                    </button>
                  )}
                  {foregroundAttempt.status === 'invalidated' &&
                    onRetryForegroundAttempt && (
                      <button
                        type="button"
                        disabled={lockBusy}
                        onClick={() =>
                          void onRetryForegroundAttempt(foregroundAttempt.attemptId)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {lockBusy ? 'Starting fresh...' : 'Start fresh attempt'}
                        </span>
                      </button>
                    )}
                  <button
                    type="button"
                    disabled={lockBusy}
                    onClick={() =>
                      void onCancelPendingAction(foregroundAttempt.attemptId)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>Cancel</span>
                  </button>
                </div>
              </div>
            </div>
          )}

        {activePending.length === 0 &&
        (!foregroundAttempt ||
          (foregroundAttempt.status !== 'active' &&
            foregroundAttempt.status !== 'invalidated')) ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No pending protection actions right now.
          </div>
        ) : activePending.length === 0 ? null : (
          <div className="mt-4 divide-y divide-slate-200">
            {activePending.map((action) => (
              <div
                key={action.id}
                className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {formatActionTypeLabel(action.type)}
                    </span>
                    <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                      Pending
                    </span>
                  </div>

                  {action.targetLabel && action.type !== 'disable_protection' && (
                    <p className="truncate text-xs text-slate-700">
                      Target: <span className="font-medium">{action.targetLabel}</span>
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                    <span>Created {new Date(action.createdAt).toLocaleString()}</span>
                    <span aria-hidden="true">·</span>
                    <span>Due {new Date(action.dueAt).toLocaleString()}</span>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                    <span>{formatRemainingTime(action.dueAt, nowMs)}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void onCancelPendingAction(action.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                  >
                    <XCircle className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>Cancel</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-600">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
        <p className="leading-relaxed">
          Delayed protection controls add intentional self-control friction within the Kafaah Web Parenting interface. They do not block browser-level extension removal, disabling in browser extension settings, profile deletion, or clearing local browser extension storage.
        </p>
      </section>
    </div>
  );
};
