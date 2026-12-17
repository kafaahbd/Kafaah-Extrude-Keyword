import React, { useRef, useState } from 'react';
import { Download, RotateCcw, Upload } from 'lucide-react';
import type { KeywordImportResult } from '../../storage/keyword-repository';
import { ConfirmDialog } from '../ui/ConfirmDialog';

interface DataManagementPanelProps {
  totalKeywords: number;
  onExport: () => Promise<string>;
  onImport: (
    rawJson: string,
    mode: 'merge' | 'replace'
  ) => Promise<KeywordImportResult>;
  onResetAll: () => Promise<void>;
}

export const DataManagementPanel: React.FC<DataManagementPanelProps> = ({
  totalKeywords,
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
  const [pendingReplaceJson, setPendingReplaceJson] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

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
        text: `Exported ${totalKeywords} keyword entries to JSON.`,
      });
    } catch {
      setStatusMessage({
        type: 'error',
        text: 'Failed to export keyword database.',
      });
    }
  };

  const executeImport = async (rawJson: string, mode: 'merge' | 'replace') => {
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
      text: `Imported ${result.addedCount} entries (${result.skippedCount} skipped).`,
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
      if (importMode === 'replace') {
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

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Export &amp; import keyword database
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Back up your local keywords as a schema-validated JSON file or import a saved list. All data stays on your device.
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
            className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Import JSON</span>
          </button>
        </div>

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

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Reset settings &amp; database
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Restores default protection preferences, clears website rules and whitelists, and empties local keywords, Ayahs, and uploaded media.
        </p>

        <div className="mt-4">
          <button
            type="button"
            onClick={() => setConfirmResetOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Reset all settings</span>
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={pendingReplaceJson !== null}
        title="Replace existing keyword database?"
        description="Importing in Replace mode will overwrite all currently stored keywords with the contents of the selected JSON file."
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
