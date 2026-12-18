import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  BookKey,
  Clock,
  Database,
  Globe,
  ShieldBan,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { browser } from 'wxt/browser';
import { ReminderPreview } from '../../components/intervention/ReminderPreview';
import { SoundAlertSettings } from '../../components/intervention/SoundAlertSettings';
import { VisualReminderSettings } from '../../components/intervention/VisualReminderSettings';
import { KeywordForm } from '../../components/keyword/KeywordForm';
import { KeywordTable } from '../../components/keyword/KeywordTable';
import { BuiltInProtectionPanel } from '../../components/protection/BuiltInProtectionPanel';
import { DataManagementPanel } from '../../components/protection/DataManagementPanel';
import { ProtectionLockPanel } from '../../components/protection/ProtectionLockPanel';
import { ProtectionModeSelector } from '../../components/protection/ProtectionModeSelector';
import { WhitelistManager } from '../../components/protection/WhitelistManager';
import { BrandMark } from '../../components/ui/BrandMark';
import { ToggleSwitch } from '../../components/ui/ToggleSwitch';
import { WebsiteProtectionSettings } from '../../components/website/WebsiteProtectionSettings';
import { builtInRuleProvider } from '../../engine/built-in-protection/built-in-rule-provider';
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
import { protectionLockController } from '../../protection-lock/protection-lock-controller';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../shared/constants';
import type {
  ContentDiagnosticsResponseData,
  ExtensionMessage,
  ForegroundLockStatusResponseData,
  LockDiagnosticsResponseData,
  MessageResponse,
  OptionsSectionId,
  ProtectionLockOperationResponseData,
  WebsiteDnrStatusResponseData,
} from '../../shared/messages';
import type {
  BlockingMode,
  ExtensionSettings,
  ForegroundLockAttempt,
  InterventionSettings,
  KeywordEntry,
  MediaAsset,
  PendingDelayPolicyPatch,
  PendingProtectionAction,
  QuranAyah,
  WebsiteCategory,
  WebsiteDnrSyncStatus,
  WebsiteRuleEntry,
  WebsiteWhitelistEntry,
} from '../../shared/types';
import { ayahRepository, validateQuranAyahList } from '../../storage/ayah-repository';
import { keywordRepository, validateKeywordList } from '../../storage/keyword-repository';
import { mediaRepository } from '../../storage/media-repository';
import { settingsRepository, validateSettings } from '../../storage/settings-repository';
import { storageService } from '../../storage/storage-service';
import {
  validateCategoryList,
  validateWebsiteRuleList,
  validateWebsiteWhitelistList,
  websiteRepository,
} from '../../storage/website-repository';

type SectionId = OptionsSectionId;

const NAV_ITEMS: Array<{
  id: SectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'general', label: 'General Settings', icon: SlidersHorizontal },
  { id: 'built_in', label: 'Built-in Protection', icon: ShieldCheck },
  { id: 'keywords', label: 'Keyword Database', icon: BookKey },
  { id: 'protection_lock', label: 'Protection Lock', icon: Clock },
  { id: 'website', label: 'Website Protection', icon: ShieldBan },
  { id: 'intervention', label: 'Intervention & Reminders', icon: BellRing },
  { id: 'whitelist', label: 'Website Whitelist', icon: Globe },
  { id: 'backup', label: 'Data & Reset', icon: Database },
];

function getInitialSection(): SectionId {
  try {
    const params = new URLSearchParams(window.location.search);
    const section = params.get('section');
    if (
      section === 'general' ||
      section === 'built_in' ||
      section === 'keywords' ||
      section === 'protection_lock' ||
      section === 'website' ||
      section === 'intervention' ||
      section === 'whitelist' ||
      section === 'backup'
    ) {
      return section;
    }
  } catch {
    // Ignore URL parsing issues.
  }
  return 'general';
}

export default function App() {
  const [activeSection, setActiveSection] = useState<SectionId>(getInitialSection);
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [keywords, setKeywords] = useState<KeywordEntry[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingProtectionAction[]>([]);
  const [foregroundAttempt, setForegroundAttempt] = useState<ForegroundLockAttempt | null>(
    null
  );
  const [ayahs, setAyahs] = useState<QuranAyah[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [websiteCategories, setWebsiteCategories] = useState<WebsiteCategory[]>([]);
  const [websiteDomains, setWebsiteDomains] = useState<WebsiteRuleEntry[]>([]);
  const [websiteWhitelist, setWebsiteWhitelist] = useState<WebsiteWhitelistEntry[]>([]);
  const [dnrStatus, setDnrStatus] = useState<WebsiteDnrSyncStatus | null>(null);
  const [editingKeyword, setEditingKeyword] = useState<KeywordEntry | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [lockBanner, setLockBanner] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);
  const [keywordBanner, setKeywordBanner] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const reconcilingRef = useRef(false);

  const applyLockOperationData = useCallback(
    (data: ProtectionLockOperationResponseData) => {
      setSettings(data.settings);
      setKeywords(data.keywords);
      setPendingActions(data.pendingActions);
      if (data.foregroundAttempt !== undefined) {
        setForegroundAttempt(data.foregroundAttempt);
      }
      const firstNote = data.completedNotifications?.[0];
      if (firstNote) {
        setLockBanner({
          type: 'info',
          text: firstNote,
        });
      }
    },
    []
  );

  const dispatchLockMessage = useCallback(
    async (
      message: Extract<
        ExtensionMessage,
        {
          type:
            | 'REQUEST_PROTECTION_TOGGLE'
            | 'REQUEST_REMOVE_CUSTOM_KEYWORD'
            | 'REQUEST_UPDATE_CUSTOM_KEYWORD'
            | 'REQUEST_UPDATE_DELAY_POLICY'
            | 'CANCEL_PENDING_ACTION'
            | 'RECONCILE_PENDING_ACTIONS'
            | 'GET_PROTECTION_LOCK_STATE';
        }
      >
    ): Promise<MessageResponse<ProtectionLockOperationResponseData>> => {
      try {
        const res = (await browser.runtime.sendMessage(
          message
        )) as MessageResponse<ProtectionLockOperationResponseData> | undefined;
        if (res && typeof res.ok === 'boolean') {
          if (res.ok) {
            applyLockOperationData(res.data);
          }
          return res;
        }
      } catch {
        // Fallback to direct controller invocation when background worker is unavailable.
      }

      const fallback = await (async () => {
        switch (message.type) {
          case 'REQUEST_PROTECTION_TOGGLE':
            return protectionLockController.requestProtectionToggle(
              message.payload.enabled
            );
          case 'REQUEST_REMOVE_CUSTOM_KEYWORD':
            return protectionLockController.requestRemoveCustomKeyword(
              message.payload.keywordId
            );
          case 'REQUEST_UPDATE_CUSTOM_KEYWORD':
            return protectionLockController.requestUpdateCustomKeyword(
              message.payload.keywordId,
              message.payload.patch
            );
          case 'REQUEST_UPDATE_DELAY_POLICY':
            return protectionLockController.requestUpdateDelayPolicy(
              message.payload
            );
          case 'CANCEL_PENDING_ACTION':
            return protectionLockController.cancelPendingAction(
              message.payload.actionId
            );
          case 'RECONCILE_PENDING_ACTIONS':
            return protectionLockController.reconcileDueActions();
          case 'GET_PROTECTION_LOCK_STATE':
            return protectionLockController.getSnapshot();
        }
      })();

      if (!fallback.ok) {
        return {
          ok: false,
          error: fallback.error ?? 'Operation could not be completed.',
        };
      }

      const data: ProtectionLockOperationResponseData = {
        appliedImmediately: fallback.appliedImmediately,
        pendingCreated: fallback.pendingCreated,
        message: fallback.message,
        action: fallback.action,
        foregroundAttempt: fallback.foregroundAttempt,
        settings: fallback.settings,
        keywords: fallback.keywords,
        pendingActions: fallback.pendingActions,
        completedNotifications: fallback.completedNotifications,
      };
      applyLockOperationData(data);
      return { ok: true, data };
    },
    [applyLockOperationData]
  );

  const handleFocusLockTab = useCallback(async (attemptId?: string) => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'FOCUS_FOREGROUND_LOCK_TAB',
        payload: attemptId ? { attemptId } : undefined,
      })) as MessageResponse<ForegroundLockStatusResponseData> | undefined;
      if (res?.ok && res.data.state.attempt) {
        setForegroundAttempt(res.data.state.attempt);
      }
    } catch {
      await protectionLockController.focusForegroundLockTab(attemptId);
    }
  }, []);

  const handleRetryForegroundAttempt = useCallback(async (attemptId: string) => {
    setLockBanner(null);
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'RETRY_FOREGROUND_LOCK_ATTEMPT',
        payload: { attemptId },
      })) as MessageResponse<ForegroundLockStatusResponseData> | undefined;
      if (res?.ok) {
        setForegroundAttempt(res.data.state.attempt);
        if (res.data.message) {
          setLockBanner({ type: 'info', text: res.data.message });
        }
        return;
      }
    } catch {
      // Fallback below.
    }
    const fallback = await protectionLockController.retryForegroundAttempt({
      attemptId,
    });
    if (fallback.ok) {
      setForegroundAttempt(fallback.state.attempt);
      if (fallback.message) {
        setLockBanner({ type: 'info', text: fallback.message });
      }
    }
  }, []);

  const reconcilePendingActions = useCallback(async () => {
    if (reconcilingRef.current) {
      return;
    }
    reconcilingRef.current = true;
    try {
      await dispatchLockMessage({ type: 'RECONCILE_PENDING_ACTIONS' });
    } finally {
      reconcilingRef.current = false;
    }
  }, [dispatchLockMessage]);

  const syncWebsiteRules = useCallback(async () => {
    try {
      const response = (await browser.runtime.sendMessage({
        type: 'SYNC_WEBSITE_RULES',
      })) as MessageResponse<WebsiteDnrStatusResponseData> | undefined;
      if (response?.ok) {
        setDnrStatus(response.data);
      }
    } catch {
      // Ignore transient worker messaging errors.
    }
  }, []);

  const refreshMedia = useCallback(async () => {
    mediaRepository.invalidateCache();
    const list = await mediaRepository.listMedia();
    setMediaAssets(list);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [
        loadedSettings,
        loadedKeywords,
        loadedPending,
        loadedForeground,
        loadedAyahs,
        loadedMedia,
        loadedWebsite,
      ] = await Promise.all([
        settingsRepository.getSettings(),
        keywordRepository.getAll(),
        pendingActionRepository.getAll(),
        foregroundLockRepository.getState(),
        ayahRepository.getAll(),
        mediaRepository.listMedia(),
        websiteRepository.ensureInitialized(),
      ]);
      setSettings(loadedSettings);
      setKeywords(loadedKeywords);
      setPendingActions(loadedPending);
      setForegroundAttempt(loadedForeground.activeAttempt);
      setAyahs(loadedAyahs);
      setMediaAssets(loadedMedia);
      setWebsiteCategories(loadedWebsite.categories);
      setWebsiteDomains(loadedWebsite.domains);
      setWebsiteWhitelist(loadedWebsite.whitelist);

      await reconcilePendingActions();

      try {
        const statusRes = (await browser.runtime.sendMessage({
          type: 'GET_WEBSITE_DNR_STATUS',
        })) as MessageResponse<WebsiteDnrStatusResponseData> | undefined;
        if (statusRes?.ok) {
          setDnrStatus(statusRes.data);
        }
      } catch {
        // Ignore if background unavailable in preview.
      }
    } finally {
      setLoading(false);
    }
  }, [reconcilePendingActions]);

  useEffect(() => {
    void loadAll();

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
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.AYAHS)) {
        setAyahs(validateQuranAyahList(changes[STORAGE_KEYS.AYAHS]));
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
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.WEBSITE_WHITELIST)) {
        setWebsiteWhitelist(
          validateWebsiteWhitelistList(changes[STORAGE_KEYS.WEBSITE_WHITELIST])
        );
      }
    });

    return unsubscribe;
  }, [loadAll]);

  const activePendingActions = useMemo(
    () => pendingActions.filter((action) => action.status === 'pending'),
    [pendingActions]
  );

  useEffect(() => {
    if (activePendingActions.length === 0) {
      return;
    }

    const tick = () => {
      const now = Date.now();
      setNowMs(now);
      if (activePendingActions.some((action) => now >= action.dueAt)) {
        void reconcilePendingActions();
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activePendingActions, reconcilePendingActions]);

  const pendingDisableProtection = useMemo(
    () =>
      activePendingActions.find(
        (action) => action.type === 'disable_protection'
      ) ?? null,
    [activePendingActions]
  );

  const foregroundDisableAttempt = useMemo(
    () =>
      foregroundAttempt &&
      foregroundAttempt.actionType === 'disable_protection' &&
      (foregroundAttempt.status === 'active' ||
        foregroundAttempt.status === 'invalidated')
        ? foregroundAttempt
        : null,
    [foregroundAttempt]
  );

  const hasOpenLockBadge =
    activePendingActions.length > 0 ||
    foregroundAttempt?.status === 'active' ||
    foregroundAttempt?.status === 'invalidated';

  const builtInStatus = useMemo(
    () => builtInRuleProvider.getPublicStatus(settings.protectionEnabled),
    [settings.protectionEnabled]
  );

  const protectionLockActive =
    settings.protectionEnabled && settings.protectionLock.enabled;

  const enabledCount = useMemo(
    () => keywords.filter((item) => item.enabled).length,
    [keywords]
  );
  const disabledCount = keywords.length - enabledCount;

  const imageAssets = useMemo(
    () => mediaAssets.filter((item) => item.type === 'image'),
    [mediaAssets]
  );
  const audioAssets = useMemo(
    () => mediaAssets.filter((item) => item.type === 'audio'),
    [mediaAssets]
  );

  const updateSettings = async (patch: Partial<ExtensionSettings>) => {
    const updated = await settingsRepository.updateSettings(patch);
    setSettings(updated);
  };

  const updateInterventionSettings = async (
    patch: Partial<InterventionSettings>
  ) => {
    const updated = await settingsRepository.updateInterventionSettings(patch);
    setSettings(updated);
  };

  const handleToggleMasterProtection = async (enabled: boolean) => {
    setLockBanner(null);
    const res = await dispatchLockMessage({
      type: 'REQUEST_PROTECTION_TOGGLE',
      payload: { enabled },
    });
    if (!res.ok) {
      setLockBanner({ type: 'error', text: res.error });
      return;
    }
    if (res.data.message) {
      setLockBanner({ type: 'info', text: res.data.message });
    }
  };

  const handleKeywordSubmit = async (payload: {
    phrase: string;
    category: string;
    enabled: boolean;
  }) => {
    setKeywordBanner(null);
    if (editingKeyword) {
      const res = await dispatchLockMessage({
        type: 'REQUEST_UPDATE_CUSTOM_KEYWORD',
        payload: {
          keywordId: editingKeyword.id,
          patch: payload,
        },
      });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      setEditingKeyword(null);
      if (res.data.message) {
        setKeywordBanner({ type: 'info', text: res.data.message });
      }
      return { ok: true };
    }

    const result = await keywordRepository.add(
      payload.phrase,
      payload.category,
      payload.enabled
    );
    if (result.ok) {
      setKeywords(result.keywords);
    }
    return { ok: result.ok, error: result.error };
  };

  const handleToggleKeyword = async (id: string, enabled: boolean) => {
    setKeywordBanner(null);
    const res = await dispatchLockMessage({
      type: 'REQUEST_UPDATE_CUSTOM_KEYWORD',
      payload: {
        keywordId: id,
        patch: { enabled },
      },
    });
    if (!res.ok) {
      setKeywordBanner({ type: 'error', text: res.error });
      return;
    }
    if (res.data.message) {
      setKeywordBanner({ type: 'info', text: res.data.message });
    }
  };

  const handleDeleteKeyword = async (id: string) => {
    setKeywordBanner(null);
    const res = await dispatchLockMessage({
      type: 'REQUEST_REMOVE_CUSTOM_KEYWORD',
      payload: { keywordId: id },
    });
    if (!res.ok) {
      setKeywordBanner({ type: 'error', text: res.error });
      return;
    }
    if (res.data.appliedImmediately && editingKeyword?.id === id) {
      setEditingKeyword(null);
    }
    if (res.data.message) {
      setKeywordBanner({ type: 'info', text: res.data.message });
    }
  };

  const handleCancelPendingAction = async (actionId: string) => {
    setLockBanner(null);
    setKeywordBanner(null);
    const res = await dispatchLockMessage({
      type: 'CANCEL_PENDING_ACTION',
      payload: { actionId },
    });
    if (!res.ok) {
      const msg = { type: 'error' as const, text: res.error };
      setLockBanner(msg);
      setKeywordBanner(msg);
      return;
    }
    if (res.data.message) {
      const msg = { type: 'info' as const, text: res.data.message };
      setLockBanner(msg);
      setKeywordBanner(msg);
    }
  };

  const handleUpdateDelayPolicy = async (patch: PendingDelayPolicyPatch) => {
    setLockBanner(null);
    const res = await dispatchLockMessage({
      type: 'REQUEST_UPDATE_DELAY_POLICY',
      payload: patch,
    });
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    if (res.data.message) {
      setLockBanner({ type: 'info', text: res.data.message });
    }
    return { ok: true, message: res.data.message };
  };

  const handleExportDatabase = async (): Promise<string> => {
    const exported = await keywordRepository.exportDatabase();
    return JSON.stringify(exported, null, 2);
  };

  const handleImportDatabase = async (
    rawJson: string,
    mode: 'merge' | 'replace'
  ) => {
    if (protectionLockActive && mode === 'replace') {
      return {
        ok: false,
        addedCount: 0,
        skippedCount: 0,
        keywords,
        error:
          'Replace import is blocked while Protection Lock and master protection are active.',
      };
    }

    const result = await keywordRepository.importDatabase(rawJson, mode);
    if (result.ok) {
      setKeywords(result.keywords);
      setEditingKeyword(null);
    }
    return result;
  };

  const handleExportDiagnostics = async (): Promise<{
    ok: boolean;
    json?: string;
    error?: string;
  }> => {
    try {
      let lockDiagnostics: LockDiagnosticsResponseData | null = null;
      let lockError: string | null = null;
      try {
        const lockRes = (await browser.runtime.sendMessage({
          type: 'GET_LOCK_DIAGNOSTICS',
        })) as MessageResponse<LockDiagnosticsResponseData> | undefined;
        if (lockRes?.ok) {
          lockDiagnostics = lockRes.data;
        } else if (lockRes && !lockRes.ok) {
          lockError = lockRes.error;
        }
      } catch {
        lockDiagnostics = protectionLockController.getLockDiagnosticsSnapshot();
      }

      let contentDiagnostics: ContentDiagnosticsResponseData | null = null;
      let contentError: string | null = null;

      const tabs = await browser.tabs.query({ currentWindow: true });
      const candidates = tabs
        .filter((tab) => typeof tab.id === 'number' && /^https?:\/\//i.test(tab.url ?? ''))
        .sort((a, b) => Number(b.active) - Number(a.active));

      const targetTab = candidates[0];
      if (!targetTab?.id) {
        contentError = 'No active HTTP/HTTPS webpage tab found in this window.';
      } else {
        try {
          const response = (await browser.tabs.sendMessage(targetTab.id, {
            type: 'GET_CONTENT_DIAGNOSTICS',
          })) as MessageResponse<ContentDiagnosticsResponseData> | undefined;
          if (response?.ok) {
            contentDiagnostics = response.data;
          } else {
            contentError =
              response && !response.ok
                ? response.error
                : 'Unable to read diagnostics from tab.';
          }
        } catch {
          contentError =
            'Reload the webpage tab after enabling diagnostics to inspect its timeline.';
        }
      }

      if (!contentDiagnostics && !lockDiagnostics) {
        return {
          ok: false,
          error:
            contentError ??
            lockError ??
            'No active diagnostic timeline available.',
        };
      }

      return {
        ok: true,
        json: JSON.stringify(
          {
            ...(contentDiagnostics ? { contentDiagnostics } : {}),
            ...(lockDiagnostics ? { lockDiagnostics } : {}),
            exportedAt: new Date().toISOString(),
          },
          null,
          2
        ),
      };
    } catch {
      return {
        ok: false,
        error: 'Reload the webpage tab after enabling diagnostics to inspect its timeline.',
      };
    }
  };

  const handleResetAll = async () => {
    if (protectionLockActive) {
      setLockBanner({
        type: 'error',
        text: 'Reset all settings is disabled while Protection Lock and master protection are active.',
      });
      return;
    }

    const [resetSettings] = await Promise.all([
      settingsRepository.resetSettings(),
      keywordRepository.clearAll(),
      ayahRepository.clearAll(),
      mediaRepository.clearAllMedia(),
      websiteRepository.resetWebsiteData(),
      storageService.set(STORAGE_KEYS.PENDING_PROTECTION_ACTIONS, []),
      foregroundLockRepository.resetAll(),
    ]);
    setSettings(resetSettings);
    setKeywords([]);
    setPendingActions([]);
    setForegroundAttempt(null);
    setAyahs([]);
    setMediaAssets([]);
    setWebsiteCategories([]);
    setWebsiteDomains([]);
    setWebsiteWhitelist([]);
    setEditingKeyword(null);
    await syncWebsiteRules();
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto flex min-h-screen max-w-6xl flex-col lg:flex-row">
        <aside className="w-full shrink-0 border-b border-slate-200 bg-white lg:w-64 lg:border-r lg:border-b-0">
          <div className="border-b border-slate-200 px-5 py-4">
            <BrandMark />
          </div>

          <nav aria-label="Settings sections" className="space-y-1 p-3">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 ${
                    active
                      ? 'bg-teal-50 text-teal-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'protection_lock' && hasOpenLockBadge && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 tabular-nums">
                      {Math.max(
                        activePendingActions.length,
                        foregroundAttempt?.status === 'active' ||
                          foregroundAttempt?.status === 'invalidated'
                          ? 1
                          : 0
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="hidden border-t border-slate-200 px-5 py-4 text-xs text-slate-500 lg:block">
            <p className="font-medium text-slate-700">Local processing</p>
            <p className="mt-1 leading-relaxed">
              Built-in protection, custom keywords, domain blocking rules, Quran Ayahs, and uploaded media remain strictly on your device.
            </p>
          </div>
        </aside>

        <main className="flex-1 p-6 lg:p-8">
          <div className="mx-auto max-w-3xl space-y-6">
            <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-slate-900">
                  {NAV_ITEMS.find((item) => item.id === activeSection)?.label}
                </h1>
                <p className="mt-1 text-xs text-slate-500">
                  {settings.protectionEnabled ? 'Protection active' : 'Protection paused'}
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    Built-in: {builtInStatus.active ? 'Active' : 'Paused'}
                  </span>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    Lock: {settings.protectionLock.enabled ? 'Active' : 'Off'}
                  </span>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span className="tabular-nums">{enabledCount} custom enabled</span>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span className="tabular-nums">{disabledCount} paused</span>
                </p>
              </div>
            </header>

            {lockBanner && activeSection !== 'protection_lock' && (
              <div
                role={lockBanner.type === 'error' ? 'alert' : 'status'}
                className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
                  lockBanner.type === 'error'
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-teal-200 bg-teal-50 text-teal-800'
                }`}
              >
                <span>{lockBanner.text}</span>
                <button
                  type="button"
                  onClick={() => setLockBanner(null)}
                  className="shrink-0 text-xs underline opacity-80 hover:opacity-100"
                >
                  Dismiss
                </button>
              </div>
            )}

            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                Loading extension configuration...
              </div>
            ) : (
              <>
                {activeSection === 'general' && (
                  <div className="space-y-5">
                    <section className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                      <div className="p-5">
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <label
                              htmlFor="setting-protection-enabled"
                              className="text-sm font-semibold text-slate-900"
                            >
                              Enable protection
                            </label>
                            <p className="mt-0.5 text-xs text-slate-500">
                              Master switch controlling built-in adult protection and custom keyword detection across all non-whitelisted websites.
                            </p>
                          </div>
                          <ToggleSwitch
                            id="setting-protection-enabled"
                            checked={settings.protectionEnabled}
                            onChange={(checked) =>
                              void handleToggleMasterProtection(checked)
                            }
                            ariaLabel="Enable protection"
                          />
                        </div>

                        {foregroundDisableAttempt && (
                          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                            <div className="flex flex-wrap items-center gap-2">
                              <Clock className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                              <span className="font-semibold">
                                {foregroundDisableAttempt.status === 'invalidated'
                                  ? 'Foreground deactivation reset:'
                                  : 'Foreground verification required:'}
                              </span>
                              <span className="font-medium tabular-nums">
                                {formatRemainingDurationMs(
                                  Math.max(
                                    0,
                                    foregroundDisableAttempt.requiredDurationMs -
                                      foregroundDisableAttempt.verifiedElapsedMs
                                  )
                                )}
                              </span>
                              <span className="text-amber-800">
                                (Stay on lock tab; protection remains active)
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  foregroundDisableAttempt.status === 'invalidated'
                                    ? void handleRetryForegroundAttempt(
                                        foregroundDisableAttempt.attemptId
                                      )
                                    : void handleFocusLockTab(
                                        foregroundDisableAttempt.attemptId
                                      )
                                }
                                className="inline-flex items-center gap-1 rounded-md bg-teal-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-800"
                              >
                                <span>
                                  {foregroundDisableAttempt.status === 'invalidated'
                                    ? 'Start fresh'
                                    : 'Open lock tab'}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCancelPendingAction(
                                    foregroundDisableAttempt.attemptId
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Cancel</span>
                              </button>
                            </div>
                          </div>
                        )}

                        {pendingDisableProtection && !foregroundDisableAttempt && (
                          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                            <div className="flex flex-wrap items-center gap-2">
                              <Clock className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                              <span className="font-semibold">
                                Deactivation scheduled:
                              </span>
                              <span className="font-medium tabular-nums">
                                {formatRemainingTime(pendingDisableProtection.dueAt, nowMs)}
                              </span>
                              <span className="text-amber-800">
                                (Protection remains active until due)
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCancelPendingAction(
                                  pendingDisableProtection.id
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Cancel request</span>
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-4 p-5">
                        <div>
                          <label
                            htmlFor="setting-search-protection"
                            className="text-sm font-semibold text-slate-900"
                          >
                            Search protection
                          </label>
                          <p className="mt-0.5 text-xs text-slate-500">
                            Inspect recognized search inputs and intercept matching search submissions before navigation.
                          </p>
                        </div>
                        <ToggleSwitch
                          id="setting-search-protection"
                          checked={settings.searchProtectionEnabled}
                          disabled={!settings.protectionEnabled}
                          onChange={(checked) =>
                            void updateSettings({ searchProtectionEnabled: checked })
                          }
                          ariaLabel="Enable search protection"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-4 p-5">
                        <div>
                          <label
                            htmlFor="setting-page-protection"
                            className="text-sm font-semibold text-slate-900"
                          >
                            Webpage content protection
                          </label>
                          <p className="mt-0.5 text-xs text-slate-500">
                            Monitor page titles, visible semantic content, and dynamically loaded updates.
                          </p>
                        </div>
                        <ToggleSwitch
                          id="setting-page-protection"
                          checked={settings.pageProtectionEnabled}
                          disabled={!settings.protectionEnabled}
                          onChange={(checked) =>
                            void updateSettings({ pageProtectionEnabled: checked })
                          }
                          ariaLabel="Enable webpage content protection"
                        />
                      </div>
                    </section>

                    <section className="rounded-xl border border-slate-200 bg-white p-5">
                      <h2 className="text-sm font-semibold text-slate-900">
                        Default blocking action
                      </h2>
                      <p className="mt-1 mb-4 text-xs text-slate-500">
                        Choose how the extension responds when an enabled rule or custom keyword is detected.
                      </p>
                      <ProtectionModeSelector
                        value={settings.defaultBlockingMode}
                        onChange={(mode: BlockingMode) =>
                          void updateSettings({ defaultBlockingMode: mode })
                        }
                      />
                    </section>
                  </div>
                )}

                {activeSection === 'built_in' && (
                  <BuiltInProtectionPanel
                    status={builtInStatus}
                    onOpenCustomKeywords={() => setActiveSection('keywords')}
                  />
                )}

                {activeSection === 'keywords' && (
                  <div className="space-y-5">
                    <KeywordForm
                      editingEntry={editingKeyword}
                      onSubmit={handleKeywordSubmit}
                      onCancelEdit={() => setEditingKeyword(null)}
                    />
                    {keywordBanner && (
                      <div
                        role={keywordBanner.type === 'error' ? 'alert' : 'status'}
                        className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
                          keywordBanner.type === 'error'
                            ? 'border-red-200 bg-red-50 text-red-700'
                            : 'border-teal-200 bg-teal-50 text-teal-800'
                        }`}
                      >
                        <span>{keywordBanner.text}</span>
                        <button
                          type="button"
                          onClick={() => setKeywordBanner(null)}
                          className="shrink-0 text-xs underline opacity-80 hover:opacity-100"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                    <KeywordTable
                      keywords={keywords}
                      pendingActions={pendingActions}
                      foregroundAttempt={foregroundAttempt}
                      nowMs={nowMs}
                      onToggle={(id, enabled) => void handleToggleKeyword(id, enabled)}
                      onEdit={(entry) => setEditingKeyword(entry)}
                      onDelete={(id) => void handleDeleteKeyword(id)}
                      onCancelPendingAction={(actionId) =>
                        void handleCancelPendingAction(actionId)
                      }
                      onFocusLockTab={(attemptId) => void handleFocusLockTab(attemptId)}
                    />
                  </div>
                )}

                {activeSection === 'protection_lock' && (
                  <ProtectionLockPanel
                    protectionEnabled={settings.protectionEnabled}
                    lockSettings={settings.protectionLock}
                    pendingActions={pendingActions}
                    foregroundAttempt={foregroundAttempt}
                    nowMs={nowMs}
                    statusBanner={lockBanner}
                    onUpdateDelayPolicy={handleUpdateDelayPolicy}
                    onCancelPendingAction={handleCancelPendingAction}
                    onFocusLockTab={handleFocusLockTab}
                    onRetryForegroundAttempt={handleRetryForegroundAttempt}
                  />
                )}

                {activeSection === 'website' && (
                  <WebsiteProtectionSettings
                    websiteProtectionEnabled={settings.websiteProtectionEnabled}
                    dnrStatus={dnrStatus}
                    categories={websiteCategories}
                    domains={websiteDomains}
                    whitelist={websiteWhitelist}
                    onToggleWebsiteProtection={async (enabled) => {
                      await updateSettings({ websiteProtectionEnabled: enabled });
                      await syncWebsiteRules();
                    }}
                    onSyncRules={syncWebsiteRules}
                    onAddDomain={async (payload) => {
                      const res = await websiteRepository.addDomain(payload);
                      if (res.ok) {
                        setWebsiteDomains(res.domains);
                        await syncWebsiteRules();
                      }
                      return { ok: res.ok, error: res.error };
                    }}
                    onUpdateDomain={async (id, patch) => {
                      const res = await websiteRepository.updateDomain(id, patch);
                      if (res.ok) {
                        setWebsiteDomains(res.domains);
                        await syncWebsiteRules();
                      }
                      return { ok: res.ok, error: res.error };
                    }}
                    onDeleteDomain={async (id) => {
                      const res = await websiteRepository.removeDomain(id);
                      setWebsiteDomains(res.domains);
                      await syncWebsiteRules();
                    }}
                    onAddCategory={async (name) => {
                      const res = await websiteRepository.addCategory(name);
                      if (res.ok) {
                        setWebsiteCategories(res.categories);
                        await syncWebsiteRules();
                      }
                      return { ok: res.ok, error: res.error };
                    }}
                    onRenameCategory={async (id, name) => {
                      const res = await websiteRepository.renameCategory(id, name);
                      if (res.ok) {
                        setWebsiteCategories(res.categories);
                        await syncWebsiteRules();
                      }
                      return { ok: res.ok, error: res.error };
                    }}
                    onToggleCategory={async (id, enabled) => {
                      const res = await websiteRepository.toggleCategory(id, enabled);
                      setWebsiteCategories(res.categories);
                      await syncWebsiteRules();
                    }}
                    onDeleteCategory={async (id) => {
                      const res = await websiteRepository.deleteCategory(id);
                      setWebsiteCategories(res.categories);
                      setWebsiteDomains(res.domains);
                      await syncWebsiteRules();
                    }}
                    onAddWhitelist={async (input) => {
                      const res = await websiteRepository.addWhitelistEntry(input);
                      if (res.ok) {
                        setWebsiteWhitelist(res.whitelist);
                        await syncWebsiteRules();
                      }
                      return { ok: res.ok, error: res.error };
                    }}
                    onToggleWhitelist={async (id, enabled) => {
                      const res = await websiteRepository.updateWhitelistEntry(id, {
                        enabled,
                      });
                      setWebsiteWhitelist(res.whitelist);
                      await syncWebsiteRules();
                    }}
                    onToggleWhitelistSubdomains={async (id, includeSubdomains) => {
                      const res = await websiteRepository.updateWhitelistEntry(id, {
                        includeSubdomains,
                      });
                      setWebsiteWhitelist(res.whitelist);
                      await syncWebsiteRules();
                    }}
                    onDeleteWhitelist={async (id) => {
                      const res = await websiteRepository.removeWhitelistEntry(id);
                      setWebsiteWhitelist(res.whitelist);
                      await syncWebsiteRules();
                    }}
                    onExportWebsiteData={async () => {
                      const exported = await websiteRepository.exportData();
                      return JSON.stringify(exported, null, 2);
                    }}
                    onImportWebsiteData={async (rawJson, mode) => {
                      const res = await websiteRepository.importData(rawJson, mode);
                      if (res.ok) {
                        setWebsiteCategories(res.categories);
                        setWebsiteDomains(res.domains);
                        setWebsiteWhitelist(res.whitelist);
                        await syncWebsiteRules();
                      }
                      return res;
                    }}
                  />
                )}

                {activeSection === 'intervention' && (
                  <div className="space-y-5">
                    <VisualReminderSettings
                      settings={settings.intervention}
                      images={imageAssets}
                      ayahs={ayahs}
                      onUpdateIntervention={updateInterventionSettings}
                      onImagesChanged={refreshMedia}
                      onAyahsChanged={setAyahs}
                    />
                    <SoundAlertSettings
                      settings={settings.intervention}
                      audioFiles={audioAssets}
                      onUpdateIntervention={updateInterventionSettings}
                      onAudioChanged={refreshMedia}
                    />
                    <ReminderPreview
                      blockingMode={settings.defaultBlockingMode}
                      intervention={settings.intervention}
                      ayahs={ayahs}
                    />
                  </div>
                )}

                {activeSection === 'whitelist' && (
                  <WhitelistManager
                    whitelist={settings.whitelist}
                    onAddHost={async (rawHost) => {
                      const result =
                        await settingsRepository.addWhitelistHost(rawHost);
                      setSettings(result.settings);
                      return { ok: result.ok, error: result.error };
                    }}
                    onRemoveHost={async (hostname) => {
                      const updated =
                        await settingsRepository.removeWhitelistHost(hostname);
                      setSettings(updated);
                    }}
                  />
                )}

                {activeSection === 'backup' && (
                  <DataManagementPanel
                    totalKeywords={keywords.length}
                    protectionLockActive={protectionLockActive}
                    diagnosticsEnabled={settings.diagnosticsEnabled}
                    onToggleDiagnostics={async (enabled) => {
                      await updateSettings({ diagnosticsEnabled: enabled });
                    }}
                    onExportDiagnostics={handleExportDiagnostics}
                    onExport={handleExportDatabase}
                    onImport={handleImportDatabase}
                    onResetAll={handleResetAll}
                  />
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
