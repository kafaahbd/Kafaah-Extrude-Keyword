import React, { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import type { WebsiteCategory, WebsiteRuleEntry } from '../../shared/types';
import type { WebsiteImportResult } from '../../storage/website-repository';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DomainForm } from './DomainForm';
import { WebsiteBlockList } from './WebsiteBlockList';

interface DomainManagerProps {
  domains: WebsiteRuleEntry[];
  categories: WebsiteCategory[];
  editingDomain: WebsiteRuleEntry | null;
  onSetEditingDomain: (entry: WebsiteRuleEntry | null) => void;
  onSubmitDomain: (payload: {
    hostname: string;
    includeSubdomains: boolean;
    categoryId: string | null;
    enabled: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onToggleDomain: (id: string, enabled: boolean) => Promise<void>;
  onToggleSubdomains: (id: string, includeSubdomains: boolean) => Promise<void>;
  onAssignCategory: (id: string, categoryId: string | null) => Promise<void>;
  onDeleteDomain: (id: string) => Promise<void>;
  onExportWebsiteData: () => Promise<string>;
  onImportWebsiteData: (
    rawJson: string,
    mode: 'merge' | 'replace'
  ) => Promise<WebsiteImportResult>;
}

export const DomainManager: React.FC<DomainManagerProps> = ({
  domains,
  categories,
  editingDomain,
  onSetEditingDomain,
  onSubmitDomain,
  onToggleDomain,
  onToggleSubdomains,
  onAssignCategory,
  onDeleteDomain,
  onExportWebsiteData,
  onImportWebsiteData,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [pendingReplaceJson, setPendingReplaceJson] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const handleExport = async () => {
    setBackupMessage(null);
    try {
      const jsonContent = await onExportWebsiteData();
      const blob = new Blob([jsonContent], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `kafaah-website-rules-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setBackupMessage({
        type: 'success',
        text: `Exported ${domains.length} domain(s) and ${categories.length} category rule(s).`,
      });
    } catch {
      setBackupMessage({
        type: 'error',
        text: 'Failed to export website protection rules.',
      });
    }
  };

  const executeImport = async (rawJson: string, mode: 'merge' | 'replace') => {
    const result = await onImportWebsiteData(rawJson, mode);
    if (!result.ok) {
      setBackupMessage({
        type: 'error',
        text: result.error ?? 'Failed to import website rules.',
      });
      return;
    }

    setBackupMessage({
      type: 'success',
      text: `Imported ${result.domainsAdded} domain(s), ${result.categoriesAdded} category(s), ${result.whitelistAdded} allow rule(s) (${result.skippedCount} skipped).`,
    });
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setBackupMessage(null);
    try {
      const rawJson = await file.text();
      if (importMode === 'replace') {
        setPendingReplaceJson(rawJson);
        return;
      }
      await executeImport(rawJson, 'merge');
    } catch {
      setBackupMessage({
        type: 'error',
        text: 'Unable to read the selected JSON file.',
      });
    }
  };

  return (
    <div className="space-y-4">
      <DomainForm
        categories={categories}
        editingEntry={editingDomain}
        onSubmit={onSubmitDomain}
        onCancelEdit={() => onSetEditingDomain(null)}
      />

      <WebsiteBlockList
        domains={domains}
        categories={categories}
        onToggleDomain={onToggleDomain}
        onToggleSubdomains={onToggleSubdomains}
        onAssignCategory={onAssignCategory}
        onEditDomain={onSetEditingDomain}
        onDeleteDomain={onDeleteDomain}
      />

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Import &amp; export website protection rules
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Back up or restore blocked domains, website categories, and domain allowlist rules using schema-validated JSON.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export JSON ({domains.length})</span>
          </button>

          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
            <label htmlFor="kafaah-website-import-mode" className="text-xs text-slate-600">
              Import mode:
            </label>
            <select
              id="kafaah-website-import-mode"
              value={importMode}
              onChange={(e) =>
                setImportMode(e.target.value === 'replace' ? 'replace' : 'merge')
              }
              className="bg-transparent text-xs font-medium text-slate-900 focus:outline-none"
            >
              <option value="merge">Merge with existing</option>
              <option value="replace">Replace existing</option>
            </select>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Import JSON</span>
          </button>
        </div>

        {backupMessage && (
          <p
            role={backupMessage.type === 'error' ? 'alert' : 'status'}
            className={`mt-3 text-xs font-medium ${
              backupMessage.type === 'error' ? 'text-red-600' : 'text-teal-700'
            }`}
          >
            {backupMessage.text}
          </p>
        )}
      </section>

      <ConfirmDialog
        open={pendingReplaceJson !== null}
        title="Replace all website protection rules?"
        description="Importing in Replace mode will overwrite your existing blocked domains, categories, and website allow rules."
        confirmLabel="Replace rules"
        destructive
        onCancel={() => setPendingReplaceJson(null)}
        onConfirm={() => {
          const raw = pendingReplaceJson;
          setPendingReplaceJson(null);
          if (raw) {
            void executeImport(raw, 'replace');
          }
        }}
      />
    </div>
  );
};
