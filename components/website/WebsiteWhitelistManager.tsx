import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { WebsiteWhitelistEntry } from '../../shared/types';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface WebsiteWhitelistManagerProps {
  whitelist: WebsiteWhitelistEntry[];
  onAddEntry: (input: {
    hostname: string;
    includeSubdomains: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onToggleEntry: (id: string, enabled: boolean) => Promise<void>;
  onToggleSubdomains: (id: string, includeSubdomains: boolean) => Promise<void>;
  onDeleteEntry: (id: string) => Promise<void>;
}

export const WebsiteWhitelistManager: React.FC<WebsiteWhitelistManagerProps> = ({
  whitelist,
  onAddEntry,
  onToggleEntry,
  onToggleSubdomains,
  onDeleteEntry,
}) => {
  const [hostname, setHostname] = useState('');
  const [includeSubdomains, setIncludeSubdomains] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WebsiteWhitelistEntry | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await onAddEntry({ hostname, includeSubdomains });
      if (!result.ok) {
        setError(result.error ?? 'Enter a valid hostname.');
        return;
      }
      setHostname('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <h3 className="text-sm font-semibold text-slate-900">
          Allow website hostname (Whitelist)
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Enabled allowlist rules take explicit priority over matching block rules (for example, allow{' '}
          <span className="font-mono text-slate-700">docs.example.com</span> while keeping{' '}
          <span className="font-mono text-slate-700">example.com</span> blocked).
        </p>

        <div className="mt-4 flex flex-wrap gap-3">
          <input
            type="text"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            placeholder="docs.example.com"
            aria-label="Website hostname to allow"
            className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            {submitting ? 'Adding...' : 'Add allow rule'}
          </button>
        </div>

        <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={includeSubdomains}
            onChange={(e) => setIncludeSubdomains(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
          />
          <span>Include subdomains</span>
        </label>

        {error && (
          <p role="alert" className="mt-2.5 text-xs font-medium text-red-600">
            {error}
          </p>
        )}
      </form>

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <span className="text-xs font-semibold text-slate-900">
            Website allow rules
          </span>
          <span className="text-xs text-slate-500 tabular-nums">
            {whitelist.length} {whitelist.length === 1 ? 'rule' : 'rules'}
          </span>
        </div>

        {whitelist.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm font-medium text-slate-900">
              No website allow rules configured
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Add an allowed domain above to override a broader blocked domain or subdomain rule.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {whitelist.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-mono text-xs font-semibold text-slate-900">
                      {entry.hostname}
                    </span>
                    <span className="text-xs text-slate-400" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-xs text-slate-600">
                      {entry.includeSubdomains ? 'Includes subdomains' : 'Exact host only'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      void onToggleSubdomains(entry.id, !entry.includeSubdomains)
                    }
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap"
                  >
                    {entry.includeSubdomains ? 'Subdomains: On' : 'Subdomains: Off'}
                  </button>

                  <ToggleSwitch
                    checked={entry.enabled}
                    onChange={(checked) => void onToggleEntry(entry.id, checked)}
                    ariaLabel={`Enable allowlist for ${entry.hostname}`}
                  />

                  <button
                    type="button"
                    onClick={() => setDeleteTarget(entry)}
                    aria-label={`Remove ${entry.hostname} allow rule`}
                    className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove website allow rule?"
        description={`Remove "${deleteTarget?.hostname ?? ''}" from website protection allow rules?`}
        confirmLabel="Remove rule"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) {
            void onDeleteEntry(target.id);
          }
        }}
      />
    </div>
  );
};
