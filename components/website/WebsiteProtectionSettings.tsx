import React, { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type {
  WebsiteCategory,
  WebsiteDnrSyncStatus,
  WebsiteRuleEntry,
  WebsiteWhitelistEntry,
} from '../../shared/types';
import type { WebsiteImportResult } from '../../storage/website-repository';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { DomainManager } from './DomainManager';
import { WebsiteCategoryManager } from './WebsiteCategoryManager';
import { WebsiteWhitelistManager } from './WebsiteWhitelistManager';

type WebsiteSubTab = 'domains' | 'categories' | 'whitelist';

interface WebsiteProtectionSettingsProps {
  websiteProtectionEnabled: boolean;
  dnrStatus: WebsiteDnrSyncStatus | null;
  categories: WebsiteCategory[];
  domains: WebsiteRuleEntry[];
  whitelist: WebsiteWhitelistEntry[];
  onToggleWebsiteProtection: (enabled: boolean) => Promise<void>;
  onSyncRules: () => Promise<void>;
  onAddDomain: (payload: {
    hostname: string;
    includeSubdomains: boolean;
    categoryId: string | null;
    enabled: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onUpdateDomain: (
    id: string,
    patch: {
      hostname?: string;
      includeSubdomains?: boolean;
      categoryId?: string | null;
      enabled?: boolean;
    }
  ) => Promise<{ ok: boolean; error?: string }>;
  onDeleteDomain: (id: string) => Promise<void>;
  onAddCategory: (name: string) => Promise<{ ok: boolean; error?: string }>;
  onRenameCategory: (id: string, name: string) => Promise<{ ok: boolean; error?: string }>;
  onToggleCategory: (id: string, enabled: boolean) => Promise<void>;
  onDeleteCategory: (id: string) => Promise<void>;
  onAddWhitelist: (input: {
    hostname: string;
    includeSubdomains: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onToggleWhitelist: (id: string, enabled: boolean) => Promise<void>;
  onToggleWhitelistSubdomains: (id: string, includeSubdomains: boolean) => Promise<void>;
  onDeleteWhitelist: (id: string) => Promise<void>;
  onExportWebsiteData: () => Promise<string>;
  onImportWebsiteData: (
    rawJson: string,
    mode: 'merge' | 'replace'
  ) => Promise<WebsiteImportResult>;
}

export const WebsiteProtectionSettings: React.FC<WebsiteProtectionSettingsProps> = ({
  websiteProtectionEnabled,
  dnrStatus,
  categories,
  domains,
  whitelist,
  onToggleWebsiteProtection,
  onSyncRules,
  onAddDomain,
  onUpdateDomain,
  onDeleteDomain,
  onAddCategory,
  onRenameCategory,
  onToggleCategory,
  onDeleteCategory,
  onAddWhitelist,
  onToggleWhitelist,
  onToggleWhitelistSubdomains,
  onDeleteWhitelist,
  onExportWebsiteData,
  onImportWebsiteData,
}) => {
  const [activeTab, setActiveTab] = useState<WebsiteSubTab>('domains');
  const [editingDomain, setEditingDomain] = useState<WebsiteRuleEntry | null>(null);
  const [syncing, setSyncing] = useState(false);

  const activeDomainsCount = useMemo(() => {
    const disabledCats = new Set(categories.filter((c) => !c.enabled).map((c) => c.id));
    return domains.filter(
      (d) => d.enabled && (d.categoryId === null || !disabledCats.has(d.categoryId))
    ).length;
  }, [categories, domains]);

  const activeWhitelistCount = useMemo(
    () => whitelist.filter((w) => w.enabled).length,
    [whitelist]
  );

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      await onSyncRules();
    } finally {
      setSyncing(false);
    }
  };

  const handleDomainFormSubmit = async (payload: {
    hostname: string;
    includeSubdomains: boolean;
    categoryId: string | null;
    enabled: boolean;
  }) => {
    if (editingDomain) {
      const result = await onUpdateDomain(editingDomain.id, payload);
      if (result.ok) {
        setEditingDomain(null);
      }
      return result;
    }
    return onAddDomain(payload);
  };

  const engineModeLabel = !dnrStatus
    ? 'Checking browser rules...'
    : dnrStatus.mode === 'dnr_redirect'
      ? 'Declarative rules active (local restricted page redirect)'
      : dnrStatus.mode === 'dnr_block_fallback'
        ? 'Declarative rules active (browser-native blocking fallback)'
        : 'Declarative rule API unavailable in this browser runtime';

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <label
              htmlFor="setting-website-protection-enabled"
              className="text-sm font-semibold text-slate-900"
            >
              Enable website protection
            </label>
            <p className="mt-0.5 text-xs text-slate-500">
              Enforce local domain and category blocking rules at the browser navigation layer using declarativeNetRequest.
            </p>
          </div>
          <ToggleSwitch
            id="setting-website-protection-enabled"
            checked={websiteProtectionEnabled}
            onChange={(checked) => void onToggleWebsiteProtection(checked)}
            ariaLabel="Enable website protection"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-xs">
          <div className="space-y-1">
            <p className="font-medium text-slate-700">{engineModeLabel}</p>
            <p className="text-slate-500 tabular-nums">
              {activeDomainsCount} active blocked domains
              <span className="mx-1.5" aria-hidden="true">
                ·
              </span>
              {activeWhitelistCount} active allow rules
              {dnrStatus && dnrStatus.supported && (
                <>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  {dnrStatus.activeBlockRules + dnrStatus.activeAllowRules} browser rules synced
                </>
              )}
            </p>
            {dnrStatus?.error && (
              <p className="text-amber-700">{dnrStatus.error}</p>
            )}
          </div>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleManualSync()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{syncing ? 'Syncing...' : 'Re-sync browser rules'}</span>
          </button>
        </div>
      </section>

      <div
        role="tablist"
        aria-label="Website protection subsections"
        className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'domains'}
          onClick={() => setActiveTab('domains')}
          className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'domains'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Blocked Domains ({domains.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'categories'}
          onClick={() => setActiveTab('categories')}
          className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'categories'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Categories ({categories.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'whitelist'}
          onClick={() => setActiveTab('whitelist')}
          className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'whitelist'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Domain Allowlist ({whitelist.length})
        </button>
      </div>

      {activeTab === 'domains' && (
        <DomainManager
          domains={domains}
          categories={categories}
          editingDomain={editingDomain}
          onSetEditingDomain={setEditingDomain}
          onSubmitDomain={handleDomainFormSubmit}
          onToggleDomain={async (id, enabled) => {
            await onUpdateDomain(id, { enabled });
          }}
          onToggleSubdomains={async (id, includeSubdomains) => {
            await onUpdateDomain(id, { includeSubdomains });
          }}
          onAssignCategory={async (id, categoryId) => {
            await onUpdateDomain(id, { categoryId });
          }}
          onDeleteDomain={onDeleteDomain}
          onExportWebsiteData={onExportWebsiteData}
          onImportWebsiteData={onImportWebsiteData}
        />
      )}

      {activeTab === 'categories' && (
        <WebsiteCategoryManager
          categories={categories}
          domains={domains}
          onAddCategory={onAddCategory}
          onRenameCategory={onRenameCategory}
          onToggleCategory={onToggleCategory}
          onDeleteCategory={onDeleteCategory}
        />
      )}

      {activeTab === 'whitelist' && (
        <WebsiteWhitelistManager
          whitelist={whitelist}
          onAddEntry={onAddWhitelist}
          onToggleEntry={onToggleWhitelist}
          onToggleSubdomains={onToggleWhitelistSubdomains}
          onDeleteEntry={onDeleteWhitelist}
        />
      )}
    </div>
  );
};
