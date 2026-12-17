import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  BookKey,
  Database,
  Globe,
  ShieldBan,
  SlidersHorizontal,
} from 'lucide-react';
import { browser } from 'wxt/browser';
import { ReminderPreview } from '../../components/intervention/ReminderPreview';
import { SoundAlertSettings } from '../../components/intervention/SoundAlertSettings';
import { VisualReminderSettings } from '../../components/intervention/VisualReminderSettings';
import { KeywordForm } from '../../components/keyword/KeywordForm';
import { KeywordTable } from '../../components/keyword/KeywordTable';
import { DataManagementPanel } from '../../components/protection/DataManagementPanel';
import { ProtectionModeSelector } from '../../components/protection/ProtectionModeSelector';
import { WhitelistManager } from '../../components/protection/WhitelistManager';
import { BrandMark } from '../../components/ui/BrandMark';
import { ToggleSwitch } from '../../components/ui/ToggleSwitch';
import { WebsiteProtectionSettings } from '../../components/website/WebsiteProtectionSettings';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../shared/constants';
import type {
  MessageResponse,
  OptionsSectionId,
  WebsiteDnrStatusResponseData,
} from '../../shared/messages';
import type {
  BlockingMode,
  ExtensionSettings,
  InterventionSettings,
  KeywordEntry,
  MediaAsset,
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
  { id: 'keywords', label: 'Keyword Database', icon: BookKey },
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
      section === 'keywords' ||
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
  const [ayahs, setAyahs] = useState<QuranAyah[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [websiteCategories, setWebsiteCategories] = useState<WebsiteCategory[]>([]);
  const [websiteDomains, setWebsiteDomains] = useState<WebsiteRuleEntry[]>([]);
  const [websiteWhitelist, setWebsiteWhitelist] = useState<WebsiteWhitelistEntry[]>([]);
  const [dnrStatus, setDnrStatus] = useState<WebsiteDnrSyncStatus | null>(null);
  const [editingKeyword, setEditingKeyword] = useState<KeywordEntry | null>(null);
  const [loading, setLoading] = useState(true);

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
        loadedAyahs,
        loadedMedia,
        loadedWebsite,
      ] = await Promise.all([
        settingsRepository.getSettings(),
        keywordRepository.getAll(),
        ayahRepository.getAll(),
        mediaRepository.listMedia(),
        websiteRepository.ensureInitialized(),
      ]);
      setSettings(loadedSettings);
      setKeywords(loadedKeywords);
      setAyahs(loadedAyahs);
      setMediaAssets(loadedMedia);
      setWebsiteCategories(loadedWebsite.categories);
      setWebsiteDomains(loadedWebsite.domains);
      setWebsiteWhitelist(loadedWebsite.whitelist);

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
  }, []);

  useEffect(() => {
    void loadAll();

    const unsubscribe = storageService.subscribe((changes) => {
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)) {
        setSettings(validateSettings(changes[STORAGE_KEYS.SETTINGS]));
      }
      if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.KEYWORDS)) {
        setKeywords(validateKeywordList(changes[STORAGE_KEYS.KEYWORDS]));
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

  const handleKeywordSubmit = async (payload: {
    phrase: string;
    category: string;
    enabled: boolean;
  }) => {
    if (editingKeyword) {
      const result = await keywordRepository.update(editingKeyword.id, payload);
      if (result.ok) {
        setKeywords(result.keywords);
        setEditingKeyword(null);
      }
      return { ok: result.ok, error: result.error };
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
    const result = await keywordRepository.toggle(id, enabled);
    if (result.ok) {
      setKeywords(result.keywords);
    }
  };

  const handleDeleteKeyword = async (id: string) => {
    const result = await keywordRepository.remove(id);
    if (result.ok) {
      setKeywords(result.keywords);
      if (editingKeyword?.id === id) {
        setEditingKeyword(null);
      }
    }
  };

  const handleExportDatabase = async (): Promise<string> => {
    const exported = await keywordRepository.exportDatabase();
    return JSON.stringify(exported, null, 2);
  };

  const handleImportDatabase = async (
    rawJson: string,
    mode: 'merge' | 'replace'
  ) => {
    const result = await keywordRepository.importDatabase(rawJson, mode);
    if (result.ok) {
      setKeywords(result.keywords);
      setEditingKeyword(null);
    }
    return result;
  };

  const handleResetAll = async () => {
    const [resetSettings] = await Promise.all([
      settingsRepository.resetSettings(),
      keywordRepository.clearAll(),
      ayahRepository.clearAll(),
      mediaRepository.clearAllMedia(),
      websiteRepository.resetWebsiteData(),
    ]);
    setSettings(resetSettings);
    setKeywords([]);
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
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 ${
                    active
                      ? 'bg-teal-50 text-teal-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="hidden border-t border-slate-200 px-5 py-4 text-xs text-slate-500 lg:block">
            <p className="font-medium text-slate-700">Local processing</p>
            <p className="mt-1 leading-relaxed">
              Keywords, domain blocking rules, Quran Ayahs, and uploaded media remain strictly in browser local storage.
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
                  <span className="tabular-nums">{enabledCount} enabled</span>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span className="tabular-nums">{disabledCount} disabled</span>
                </p>
              </div>
            </header>

            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                Loading extension configuration...
              </div>
            ) : (
              <>
                {activeSection === 'general' && (
                  <div className="space-y-5">
                    <section className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                      <div className="flex items-center justify-between gap-4 p-5">
                        <div>
                          <label
                            htmlFor="setting-protection-enabled"
                            className="text-sm font-semibold text-slate-900"
                          >
                            Enable protection
                          </label>
                          <p className="mt-0.5 text-xs text-slate-500">
                            Master switch controlling search and webpage keyword detection across all non-whitelisted websites.
                          </p>
                        </div>
                        <ToggleSwitch
                          id="setting-protection-enabled"
                          checked={settings.protectionEnabled}
                          onChange={(checked) =>
                            void updateSettings({ protectionEnabled: checked })
                          }
                          ariaLabel="Enable protection"
                        />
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
                        Choose how the extension responds when an enabled keyword or phrase is detected.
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

                {activeSection === 'keywords' && (
                  <div className="space-y-5">
                    <KeywordForm
                      editingEntry={editingKeyword}
                      onSubmit={handleKeywordSubmit}
                      onCancelEdit={() => setEditingKeyword(null)}
                    />
                    <KeywordTable
                      keywords={keywords}
                      onToggle={(id, enabled) => void handleToggleKeyword(id, enabled)}
                      onEdit={(entry) => setEditingKeyword(entry)}
                      onDelete={(id) => void handleDeleteKeyword(id)}
                    />
                  </div>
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
