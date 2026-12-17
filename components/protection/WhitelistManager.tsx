import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';

interface WhitelistManagerProps {
  whitelist: string[];
  onAddHost: (rawHost: string) => Promise<{ ok: boolean; error?: string }>;
  onRemoveHost: (hostname: string) => Promise<void>;
}

export const WhitelistManager: React.FC<WhitelistManagerProps> = ({
  whitelist,
  onAddHost,
  onRemoveHost,
}) => {
  const [hostInput, setHostInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await onAddHost(hostInput);
      if (!result.ok) {
        setError(result.error ?? 'Enter a valid hostname.');
        return;
      }
      setHostInput('');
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
          Exclude website hostname
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Only exact hostnames and their subdomains are matched (for example, adding{' '}
          <span className="font-mono text-slate-700">example.com</span> excludes{' '}
          <span className="font-mono text-slate-700">example.com</span> and{' '}
          <span className="font-mono text-slate-700">docs.example.com</span>, never unrelated domains).
        </p>

        <div className="mt-4 flex flex-wrap gap-3">
          <input
            type="text"
            value={hostInput}
            onChange={(e) => setHostInput(e.target.value)}
            placeholder="example.com"
            aria-label="Website hostname to whitelist"
            className="min-w-[240px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            {submitting ? 'Adding...' : 'Add to whitelist'}
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-2.5 text-xs font-medium text-red-600">
            {error}
          </p>
        )}
      </form>

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <span className="text-xs font-semibold text-slate-900">
            Excluded websites
          </span>
          <span className="text-xs text-slate-500 tabular-nums">
            {whitelist.length} {whitelist.length === 1 ? 'host' : 'hosts'}
          </span>
        </div>

        {whitelist.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm font-medium text-slate-900">
              No excluded websites
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Protection is active on all standard HTTP and HTTPS websites.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {whitelist.map((host) => (
              <li
                key={host}
                className="flex items-center justify-between px-5 py-3 text-sm"
              >
                <span className="font-mono text-xs text-slate-800">{host}</span>
                <button
                  type="button"
                  onClick={() => void onRemoveHost(host)}
                  aria-label={`Remove ${host} from whitelist`}
                  className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
