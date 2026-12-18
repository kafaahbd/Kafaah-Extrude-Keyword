import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookKey,
  Clock,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import {
  getActiveTabInfo,
  openOptionsPageSafe,
  sendRuntimeMessageWithTimeout,
} from '../../browser/browser-adapter';
import { ProtectionModeSelector } from '../../components/protection/ProtectionModeSelector';
import { BrandMark } from '../../components/ui/BrandMark';
import { ToggleSwitch } from '../../components/ui/ToggleSwitch';
import {
  formatRemainingDurationMs,
  formatRemainingTime,
} from '../../protection-lock/countdown-format';
import { foregroundLockRepository } from '../../protection-lock/foreground-lock-repository';
import {
  pendingActionRepository,
} from '../../protection-lock/pending-action-repository';
import {
  validatePendingProtectionActionList,
  validateStoredForegroundLockState,
} from '../../protection-lock/protection-lock-validator';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../shared/constants';
import type {
  ExtensionMessage,
  ForegroundLockStatusResponseData,
  ProtectionLockOperationResponseData,
} from '../../shared/messages';
import type {
  BlockingMode,
  ExtensionSettings,
  ForegroundLockAttempt,
  KeywordEntry,
  PendingProtectionAction,
  WebsiteCategory,
  WebsiteRuleEntry,
} from '../../shared/types';
import { keywordRepository, validateKeywordList } from '../../storage/keyword-repository';
import {
  isUrlWhitelisted,
  normalizeWhitelistHostname,
  settingsRepository,
  validateSettings,
} from '../../storage/settings-repository';
import { storageService } from '../../storage/storage-service';
import {
  validateCategoryList,
  validateWebsiteRuleList,
  websiteRepository,
} from '../../storage/website-repository';

export default function App() {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [keywords, setKeywords] = useState<KeywordEntry[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingProtectionAction[]>([]);
  const [foregroundAttempt, setForegroundAttempt] = useState<ForegroundLockAttempt | null>(
    null
  );
  const [websiteCategories, setWebsiteCategories] = useState<WebsiteCategory[]>([]);
  const [websiteDomains, setWebsiteDomains] = useState<WebsiteRuleEntry[]>([]);
  const [activeTabUrl, setActiveTabUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [statusNote, setStatusNote] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [lockBusy, setLockBusy] = useState(false);
  const reconcilingRef = useRef(false);

  const applyLockData = useCallback((data: ProtectionLockOperationResponseData) => {
    setSettings(data.settings);
    setKeywords(data.keywords);
    setPendingActions(data.pendingActions);
    if (data.foregroundAttempt !== undefined) {
      setForegroundAttempt(data.foregroundAttempt);
    }
    const firstNote = data.completedNotifications?.[0];
    if (firstNote) {
      setStatusNote({ type: 'info', text: firstNote });
    }
  }, []);

  const sendLockCommand = useCallback(
    async (
      message: Extract<
        ExtensionMessage,
        {
          type:
            | 'REQUEST_PROTECTION_TOGGLE'
            | 'CANCEL_PENDING_ACTION'
            | 'RECONCILE_PENDING_ACTIONS';
        }
      >,
      showErrorOnFailure = true
    ): Promise<ProtectionLockOperationResponseData | null> => {
      const res = await sendRuntimeMessageWithTimeout<ProtectionLockOperationResponseData>(
        message
      );
      if (!res.ok) {
        if (showErrorOnFailure) {
          setStatusNote({ type: 'error', text: res.error });
        }
        return null;
      }
      applyLockData(res.data);
      return res.data;
    },
    [applyLockData]
  );

  const handleOpenForegroundLockTab = useCallback(
    async (attemptId?: string) => {
      if (lockBusy) {
        return;
      }
      setStatusNote(null);
      setLockBusy(true);
      try {
        const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
          type: 'FOCUS_FOREGROUND_LOCK_TAB',
          payload: attemptId ? { attemptId } : undefined,
        });
        if (!res.ok) {
          setStatusNote({ type: 'error', text: res.error });
          return;
        }
        setForegroundAttempt(res.data.state.attempt);
        if (res.data.message) {
          setStatusNote({ type: 'info', text: res.data.message });
        }
      } finally {
        setLockBusy(false);
      }
    },
    [lockBusy]
  );

  const handleRetryForegroundAttempt = useCallback(
    async (attemptId: string) => {
      if (lockBusy) {
        return;
      }
      setStatusNote(null);
      setLockBusy(true);
      try {
        const res = await sendRuntimeMessageWithTimeout<ForegroundLockStatusResponseData>({
          type: 'RETRY_FOREGROUND_LOCK_ATTEMPT',
          payload: { attemptId },
        });
        if (!res.ok) {
          setStatusNote({ type: 'error', text: res.error });
          return;
        }
        setForegroundAttempt(res.data.state.attempt);
        if (res.data.message) {
          setStatusNote({ type: 'info', text: res.data.message });
        }
      } finally {
        setLockBusy(false);
      }
    },
    [lockBusy]
  );

  const reconcilePending = useCallback(async () => {
    if (reconcilingRef.current) {
      return;
    }
    reconcilingRef.current = true;
    try {
      await sendLockCommand({ type: 'RECONCILE_PENDING_ACTIONS' });
    } finally {
      reconcilingRef.current = false;
    }
  }, [sendLockCommand]);

  const loadState = useCallback(async () => {
    try {
      const [
        loadedSettings,
        loadedKeywords,
        loadedPending,
        loadedForeground,
        loadedWebsite,
        tabInfo,
      ] = await Promise.all([
        settingsRepository.getSettings(),
        keywordRepository.getAll(),
        pendingActionRepository.getAll(),
        foregroundLockRepository.getState(),
        websiteRepository.getAll(),
        getActiveTabInfo(),
      ]);
      setSettings(loadedSettings);
      setKeywords(loadedKeywords);
      setPendingActions(loadedPending);
      setForegroundAttempt(loadedForeground.activeAttempt);
      setWebsiteCategories(loadedWebsite.categories);
      setWebsiteDomains(loadedWebsite.domains);
      setActiveTabUrl(tabInfo?.url ?? null);
      await reconcilePending();
    } finally {
      setLoading(false);
    }
  }, [reconcilePending]);

  useEffect(() => {
    void loadState();

    const unsubscribe = storageService.subscribe((changes) => {
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        setSettings(validateSettings(changes[STORAGE_KEYS.SETTINGS]));
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        setKeywords(validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]));
      }
      if (
        Object.prototype.hasOwnProperty.call(
          changes,
          STORAGE_KEYS.PENDING_PROTECTION_ACTIONS
        )
      ) {
        setPendingActions(
          validatePendingProtectionActionList(
            changes[STORAGE_KEYS.PENDING_PROTECTION_ACTIONS]
          )
        );
      }
      if (
        Object.prototype.hasOwnProperty.call(
          changes,
          STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT
        )
      ) {
        const fgState = validateStoredForegroundLockState(
          changes[STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT]
        );
        setForegroundAttempt(fgState.activeAttempt);
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.WEBSITE_CATEGORIES)) {
        setWebsiteCategories(
          validateCategoryList(changes[STORAGE_KEYS.WEBSITE_CATEGORIES])
        );
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.WEBSITE_RULES)) {
        setWebsiteDomains(
          validateWebsiteRuleList(changes[STORAGE_KEYS.WEBSITE_RULES])
        );
      }
    });

    return unsubscribe;
  }, [loadState]);

  const activePendingActions = useMemo(
    () => pendingActions.filter((action) => action.status === 'pending'),
    [pendingActions]
  );

  const pendingDisableAction = useMemo(
    () =>
      activePendingActions.find(
        (action) => action.type === 'disable_protection'
      ) ?? null,
    [activePendingActions]
  );

  const activeForegroundRequest = useMemo(
    () =>
      foregroundAttempt &&
      (foregroundAttempt.status === 'active' ||
        foregroundAttempt.status === 'invalidated')
        ? foregroundAttempt
        : null,
    [foregroundAttempt]
  );

  useEffect(() => {
    if (activePendingActions.length === 0) {
      return;
    }

    const tick = () => {
      const now = Date.now();
      setNowMs(now);
      if (activePendingActions.some((action) => now >= action.dueAt)) {
        void reconcilePending();
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activePendingActions, reconcilePending]);

  const enabledKeywordsCount = useMemo(
    () => keywords.filter((item) => item.enabled).length,
    [keywords]
  );

  const activeBlockedDomainsCount = useMemo(() => {
    const disabledCategories = new Set(
      websiteCategories.filter((c) => !c.enabled).map((c) => c.id)
    );
    return websiteDomains.filter(
      (d) => d.enabled && (d.categoryId === null || !disabledCategories.has(d.categoryId))
    ).length;
  }, [websiteCategories, websiteDomains]);

  const activeHost = useMemo(() => {
    if (!activeTabUrl) {
      return null;
    }
    return normalizeWhitelistHostname(activeTabUrl);
  }, [activeTabUrl]);

  const isCurrentHostWhitelisted = useMemo(() => {
    if (!activeTabUrl) {
      return false;
    }
    return isUrlWhitelisted(activeTabUrl, settings.whitelist);
  }, [activeTabUrl, settings.whitelist]);

  const handleToggleProtection = async (enabled: boolean) => {
    if (lockBusy) {
      return;
    }
    setStatusNote(null);
    setLockBusy(true);
    try {
      const data = await sendLockCommand({
        type: 'REQUEST_PROTECTION_TOGGLE',
        payload: { enabled },
      });
      if (data?.message) {
        setStatusNote({ type: 'info', text: data.message });
      }
    } finally {
      setLockBusy(false);
    }
  };

  const handleCancelPendingDisable = async (actionId: string) => {
    if (lockBusy) {
      return;
    }
    setStatusNote(null);
    setLockBusy(true);
    try {
      const data = await sendLockCommand({
        type: 'CANCEL_PENDING_ACTION',
        payload: { actionId },
      });
      if (data?.message) {
        setStatusNote({ type: 'info', text: data.message });
      }
    } finally {
      setLockBusy(false);
    }
  };

  const handleChangeBlockingMode = async (mode: BlockingMode) => {
    const updated = await settingsRepository.updateSettings({
      defaultBlockingMode: mode,
    });
    setSettings(updated);
  };

  const handleToggleCurrentHostWhitelist = async () => {
    if (!activeHost) {
      return;
    }
    if (isCurrentHostWhitelisted) {
      const updated = await settingsRepository.removeWhitelistHost(activeHost);
      setSettings(updated);
    } else {
      const result = await settingsRepository.addWhitelistHost(activeHost);
      setSettings(result.settings);
    }
  };

  return (
    <div className="flex min-h-[320px] w-[360px] flex-col bg-slate-50 text-slate-900">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
        <BrandMark compact />
        <button
          type="button"
          onClick={() => void openOptionsPageSafe('general')}
          aria-label="Open extension settings"
          className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
        >
          <SlidersHorizontal className="h-4 w-4" />
        </button>
      </header>

      <main className="flex-1 space-y-3 p-4">
        <section className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-slate-500">
                Protection status
              </p>
              <p
                className={`mt-0.5 text-sm font-semibold ${
                  settings.protectionEnabled ? 'text-teal-700' : 'text-slate-600'
                }`}
              >
                {loading
                  ? 'Loading...'
                  : settings.protectionEnabled
                    ? 'Protection active'
                    : 'Protection paused'}
              </p>
            </div>
            <ToggleSwitch
              checked={settings.protectionEnabled}
              onChange={(val) => void handleToggleProtection(val)}
              disabled={loading || lockBusy}
              ariaLabel="Toggle keyword protection"
            />
          </div>

          {!loading && (
            <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <ShieldCheck
                  className={`h-3.5 w-3.5 ${
                    settings.protectionEnabled ? 'text-teal-700' : 'text-slate-400'
                  }`}
                  aria-hidden="true"
                />
                <span>
                  Built-in Adult Protection:{' '}
                  <strong
                    className={
                      settings.protectionEnabled
                        ? 'font-semibold text-teal-700'
                        : 'font-semibold text-slate-600'
                    }
                  >
                    {settings.protectionEnabled ? 'Active' : 'Paused'}
                  </strong>
                </span>
              </span>
              <button
                type="button"
                onClick={() => void openOptionsPageSafe('protection_lock')}
                className="font-medium text-teal-700 hover:underline"
              >
                {activeForegroundRequest
                  ? 'Lock (verification required)'
                  : activePendingActions.length > 0
                    ? `Lock (${activePendingActions.length} pending)`
                    : settings.protectionLock.enabled
                      ? 'Lock: Active'
                      : 'Lock: Off'}
              </button>
            </div>
          )}

          {activeForegroundRequest && (
            <div className="mt-2.5 space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                  <span className="truncate font-medium tabular-nums">
                    {activeForegroundRequest.status === 'invalidated'
                      ? 'Lock reset — start fresh'
                      : `Requires lock tab (${formatRemainingDurationMs(
                          Math.max(
                            0,
                            activeForegroundRequest.requiredDurationMs -
                              activeForegroundRequest.verifiedElapsedMs
                          )
                        )})`}
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  disabled={lockBusy}
                  onClick={() =>
                    activeForegroundRequest.status === 'invalidated'
                      ? void handleRetryForegroundAttempt(
                          activeForegroundRequest.attemptId
                        )
                      : void handleOpenForegroundLockTab(
                          activeForegroundRequest.attemptId
                        )
                  }
                  className="rounded bg-teal-700 px-2 py-0.5 font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {activeForegroundRequest.status === 'invalidated'
                    ? 'Start fresh'
                    : 'Open lock tab'}
                </button>
                <button
                  type="button"
                  disabled={lockBusy}
                  onClick={() =>
                    void handleCancelPendingDisable(activeForegroundRequest.attemptId)
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  <XCircle className="h-3 w-3" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              </div>
            </div>
          )}

          {pendingDisableAction && !activeForegroundRequest && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
              <div className="flex min-w-0 items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                <span className="truncate font-medium tabular-nums">
                  Pausing in {formatRemainingTime(pendingDisableAction.dueAt, nowMs)}
                </span>
              </div>
              <button
                type="button"
                disabled={lockBusy}
                onClick={() =>
                  void handleCancelPendingDisable(pendingDisableAction.id)
                }
                className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                <XCircle className="h-3 w-3" aria-hidden="true" />
                <span>Cancel</span>
              </button>
            </div>
          )}

          {statusNote &&
            (statusNote.type === 'error' ||
              (!pendingDisableAction && !activeForegroundRequest)) && (
              <p
                role={statusNote.type === 'error' ? 'alert' : 'status'}
                className={`mt-2 text-[11px] font-medium ${
                  statusNote.type === 'error' ? 'text-red-600' : 'text-teal-700'
                }`}
              >
                {statusNote.text}
              </p>
            )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600">
              Blocking action
            </span>
          </div>
          <ProtectionModeSelector
            compact
            value={settings.defaultBlockingMode}
            onChange={(mode) => void handleChangeBlockingMode(mode)}
            disabled={loading}
          />
        </section>

        <section className="grid grid-cols-2 gap-2.5">
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-xs text-slate-500">Custom active</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
              {loading ? '-' : enabledKeywordsCount}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-xs text-slate-500">Custom total</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
              {loading ? '-' : keywords.length}
            </p>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700">
              Website Protection
            </span>
            <button
              type="button"
              onClick={() => void openOptionsPageSafe('website')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
            >
              Configure
            </button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <span className="text-slate-500">Status</span>
            <span
              className={`text-right font-medium ${
                settings.websiteProtectionEnabled ? 'text-teal-700' : 'text-slate-600'
              }`}
            >
              {loading
                ? '-'
                : settings.websiteProtectionEnabled
                  ? 'Enabled'
                  : 'Disabled'}
            </span>
            <span className="text-slate-500">Blocked domains</span>
            <span className="text-right font-medium text-slate-900 tabular-nums">
              {loading ? '-' : `${activeBlockedDomainsCount} active`}
            </span>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700">
              Intervention &amp; Reminders
            </span>
            <button
              type="button"
              onClick={() => void openOptionsPageSafe('intervention')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
            >
              Configure
            </button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <span className="text-slate-500">Visual reminder</span>
            <span className="text-right font-medium text-slate-900">
              {loading
                ? '-'
                : !settings.intervention.visualReminderEnabled ||
                    settings.intervention.visualReminderType === 'none'
                  ? 'Off'
                  : settings.intervention.visualReminderType === 'image'
                    ? 'Image'
                    : settings.intervention.visualReminderType === 'quran'
                      ? 'Quran Ayah'
                      : 'Image + Ayah'}
            </span>
            <span className="text-slate-500">Sound alert</span>
            <span className="text-right font-medium text-slate-900">
              {loading
                ? '-'
                : !settings.intervention.soundEnabled ||
                    settings.intervention.soundType === 'none'
                  ? 'Off'
                  : settings.intervention.soundType === 'beep'
                    ? 'Beep'
                    : settings.intervention.soundType === 'siren'
                      ? 'Siren'
                      : 'Custom audio'}
            </span>
            <span className="text-slate-500">Blocking mode</span>
            <span className="text-right font-medium text-slate-900">
              {loading
                ? '-'
                : settings.defaultBlockingMode === 'go_back'
                  ? 'Go Back'
                  : 'Block Page'}
            </span>
          </div>
        </section>

        {activeHost && (
          <section className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="truncate font-mono text-xs text-slate-700">
                {activeHost}
              </p>
              <p className="text-[11px] text-slate-500">
                {isCurrentHostWhitelisted
                  ? 'Excluded via whitelist'
                  : 'Monitored website'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleToggleCurrentHostWhitelist()}
              className="shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              {isCurrentHostWhitelisted ? 'Re-enable' : 'Whitelist'}
            </button>
          </section>
        )}
      </main>

      <footer className="grid grid-cols-2 gap-2 border-t border-slate-200 bg-white p-3">
        <button
          type="button"
          onClick={() => void openOptionsPageSafe('keywords')}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800"
        >
          <BookKey className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Manage keywords</span>
        </button>
        <button
          type="button"
          onClick={() => void openOptionsPageSafe('protection_lock')}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
        >
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Protection lock</span>
        </button>
      </footer>
    </div>
  );
}
