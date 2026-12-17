import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookKey, SlidersHorizontal } from 'lucide-react';
import {
  getActiveTabInfo,
  openOptionsPageSafe,
} from '../../browser/browser-adapter';
import { ProtectionModeSelector } from '../../components/protection/ProtectionModeSelector';
import { BrandMark } from '../../components/ui/BrandMark';
import { ToggleSwitch } from '../../components/ui/ToggleSwitch';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../shared/constants';
import type {
  BlockingMode,
  ExtensionSettings,
  KeywordEntry,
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
  const [websiteCategories, setWebsiteCategories] = useState<WebsiteCategory[]>([]);
  const [websiteDomains, setWebsiteDomains] = useState<WebsiteRuleEntry[]>([]);
  const [activeTabUrl, setActiveTabUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadState = useCallback(async () => {
    try {
      const [loadedSettings, loadedKeywords, loadedWebsite, tabInfo] =
        await Promise.all([
          settingsRepository.getSettings(),
          keywordRepository.getAll(),
          websiteRepository.getAll(),
          getActiveTabInfo(),
        ]);
      setSettings(loadedSettings);
      setKeywords(loadedKeywords);
      setWebsiteCategories(loadedWebsite.categories);
      setWebsiteDomains(loadedWebsite.domains);
      setActiveTabUrl(tabInfo?.url ?? null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();

    const unsubscribe = storageService.subscribe((changes) => {
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        setSettings(validateSettings(changes[STORAGE_KEYS.SETTINGS]));
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        setKeywords(validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]));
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
    const updated = await settingsRepository.updateSettings({
      protectionEnabled: enabled,
    });
    setSettings(updated);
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
              disabled={loading}
              ariaLabel="Toggle keyword protection"
            />
          </div>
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
            <p className="text-xs text-slate-500">Enabled keywords</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
              {loading ? '-' : enabledKeywordsCount}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-xs text-slate-500">Total rules</p>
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
          onClick={() => void openOptionsPageSafe('general')}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Settings</span>
        </button>
      </footer>
    </div>
  );
}
