import React, { useRef, useState } from 'react';
import { Activity, Download, RotateCcw, Upload } from 'lucide-react';
import type { KeywordImportResult } from '../../storage/keyword-repository';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface DataManagementPanelProps {
  totalKeywords: number;
  protectionLockActive?: boolean;
  diagnosticsEnabled?: boolean;
  onToggleDiagnostics?: (enabled: boolean) => Promise<void>;
  onExportDiagnostics?: () => Promise<{ ok: boolean; json?: string; error?: string }>;
  onExport: () => Promise<string>;
  onImport: (
    rawJson: string,
    mode: 'merge' | 'replace'
  ) => Promise<KeywordImportResult>;
  onResetAll: () => Promise<void>;
}

export const DataManagementPanel: React.FC<DataManagementPanelProps> = ({
  totalKeywords,
  protectionLockActive = false,
  diagnosticsEnabled = false,
  onToggleDiagnostics,
  onExportDiagnostics,
  onExport,
  onImport,
  onResetAll,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [diagnosticStatus, setDiagnosticStatus] = useState<string | null>(null);
  const [diagnosticJson, setDiagnosticJson] = useState<string | null>(null);
  const [pendingReplaceJson, setPendingReplaceJson] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const effectiveImportMode: 'merge' | 'replace' =
    protectionLockActive && importMode === 'replace' ? 'merge' : importMode;

  const handleExportClick = async () => {
    setStatusMessage(null);
    try {
      const jsonContent = await onExport();
      const blob = new Blob([jsonContent], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `kafaah-keywords-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setStatusMessage({
        type: 'success',
        text: `Exported ${totalKeywords} custom keyword entries to JSON.`,
      });
    } catch {
      setStatusMessage({
        type: 'error',
        text: 'Failed to export keyword database.',
      });
    }
  };

  const executeImport = async (rawJson: string, mode: 'merge' | 'replace') => {
    if (protectionLockActive && mode === 'replace') {
      setStatusMessage({
        type: 'error',
        text: 'Replace import is disabled while Protection Lock is active. Use Merge mode or wait for lock removal.',
      });
      return;
    }

    const result = await onImport(rawJson, mode);
    if (!result.ok) {
      setStatusMessage({
        type: 'error',
        text: result.error ?? 'Import failed.',
      });
      return;
    }

    setStatusMessage({
      type: 'success',
      text: `Imported ${result.addedCount} custom entries (${result.skippedCount} skipped).`,
    });
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setStatusMessage(null);
    try {
      const rawJson = await file.text();
      if (effectiveImportMode === 'replace') {
        setPendingReplaceJson(rawJson);
        return;
      }
      await executeImport(rawJson, 'merge');
    } catch {
      setStatusMessage({
        type: 'error',
        text: 'Unable to read the selected file.',
      });
    }
  };

  const handleInspectDiagnostics = async (download: boolean) => {
    if (!onExportDiagnostics) {
      return;
    }
    setDiagnosticStatus(null);
    const result = await onExportDiagnostics();
    if (!result.ok || !result.json) {
      setDiagnosticStatus(
        result.error ?? 'No active tab diagnostic timeline available.'
      );
      return;
    }

    setDiagnosticJson(result.json);
    if (download) {
      const blob = new Blob([result.json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `kafaah-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setDiagnosticStatus('Downloaded active tab diagnostic timeline JSON.');
    } else {
      setDiagnosticStatus('Loaded active tab diagnostic timeline.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Export &amp; import custom keyword database
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Back up your personal custom keywords as a schema-validated JSON file or import a saved list. Built-in adult protection rules remain separate and are never exported or overwritten.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleExportClick()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Export JSON ({totalKeywords})</span>
          </button>

          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
            <label htmlFor="kafaah-import-mode" className="text-xs text-slate-600">
              Import mode:
            </label>
            <select
              id="kafaah-import-mode"
              value={effectiveImportMode}
              onChange={(e) =>
                setImportMode(e.target.value === 'replace' ? 'replace' : 'merge')
              }
              className="bg-transparent text-xs font-medium text-slate-900 focus:outline-none"
            >
              <option value="merge">Merge with existing</option>
              <option value="replace" disabled={protectionLockActive}>
                {protectionLockActive
                  ? 'Replace existing (locked)'
                  : 'Replace existing'}
              </option>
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
            className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Import JSON</span>
          </button>
        </div>

        {protectionLockActive && (
          <p className="mt-3 text-xs text-slate-500">
            Protection Lock is active: importing can only merge new custom keywords and cannot replace or erase existing entries.
          </p>
        )}

        {statusMessage && (
          <p
            role={statusMessage.type === 'error' ? 'alert' : 'status'}
            className={`mt-3 text-xs font-medium ${
              statusMessage.type === 'error' ? 'text-red-600' : 'text-teal-700'
            }`}
          >
            {statusMessage.text}
          </p>
        )}
      </div>

      {onToggleDiagnostics && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Detection diagnostics (opt-in)
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                Disabled by default. When enabled, keeps an in-memory 100-event timing timeline of detection stages without recording webpage text, keywords, or URLs.
              </p>
            </div>
            <ToggleSwitch
              id="setting-diagnostics-enabled"
              checked={diagnosticsEnabled}
              onChange={(checked) => {
                if (!checked) {
                  setDiagnosticJson(null);
                  setDiagnosticStatus(null);
                }
                void onToggleDiagnostics(checked);
              }}
              ariaLabel="Enable privacy-safe detection diagnostics"
            />
          </div>

          {diagnosticsEnabled && onExportDiagnostics && (
            <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleInspectDiagnostics(false)}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Inspect active tab timeline</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleInspectDiagnostics(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Export diagnostics JSON</span>
                </button>
              </div>

              {diagnosticStatus && (
                <p className="text-xs font-medium text-teal-700">{diagnosticStatus}</p>
              )}

              {diagnosticJson && (
                <pre className="max-h-60 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-700">
                  {diagnosticJson}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Reset settings &amp; database
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Restores default protection preferences, clears website rules and whitelists, and empties local keywords, Ayahs, and uploaded media.
        </p>

        {protectionLockActive && (
          <p className="mt-2 text-xs font-medium text-amber-700">
            Immediate reset is disabled while Protection Lock and master protection are active. Schedule protection deactivation or lock removal in Protection Lock first.
          </p>
        )}

        <div className="mt-4">
          <button
            type="button"
            disabled={protectionLockActive}
            onClick={() => {
              if (!protectionLockActive) {
                setConfirmResetOpen(true);
              }
            }}
            className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Reset all settings</span>
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={pendingReplaceJson !== null && !protectionLockActive}
        title="Replace existing keyword database?"
        description="Importing in Replace mode will overwrite all currently stored custom keywords with the contents of the selected JSON file."
        confirmLabel="Replace database"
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

      <ConfirmDialog
        open={confirmResetOpen}
        title="Reset all extension settings?"
        description="This will restore default settings, remove all whitelisted hostnames, and clear your keyword database. Export a backup first if you want to keep your rules."
        confirmLabel="Reset everything"
        destructive
        onCancel={() => setConfirmResetOpen(false)}
        onConfirm={() => {
          setConfirmResetOpen(false);
          void onResetAll().then(() => {
            setStatusMessage({
              type: 'success',
              text: 'All settings and local keywords were reset to defaults.',
            });
          });
        }}
      />
    </div>
  );
};
