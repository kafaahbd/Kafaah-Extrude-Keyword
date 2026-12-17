import React, { useEffect, useState } from 'react';
import type { WebsiteCategory, WebsiteRuleEntry } from '../../shared/types';

interface DomainFormProps {
  categories: WebsiteCategory[];
  editingEntry: WebsiteRuleEntry | null;
  onSubmit: (payload: {
    hostname: string;
    includeSubdomains: boolean;
    categoryId: string | null;
    enabled: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onCancelEdit: () => void;
}

export const DomainForm: React.FC<DomainFormProps> = ({
  categories,
  editingEntry,
  onSubmit,
  onCancelEdit,
}) => {
  const [hostname, setHostname] = useState('');
  const [includeSubdomains, setIncludeSubdomains] = useState(true);
  const [categoryId, setCategoryId] = useState<string>('');
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editingEntry) {
      setHostname(editingEntry.hostname);
      setIncludeSubdomains(editingEntry.includeSubdomains);
      setCategoryId(editingEntry.categoryId ?? '');
      setEnabled(editingEntry.enabled);
      setError(null);
    } else {
      setHostname('');
      setIncludeSubdomains(true);
      setCategoryId('');
      setEnabled(true);
      setError(null);
    }
  }, [editingEntry]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await onSubmit({
        hostname,
        includeSubdomains,
        categoryId: categoryId.trim() ? categoryId : null,
        enabled,
      });

      if (!result.ok) {
        setError(result.error ?? 'Unable to save domain rule.');
        return;
      }

      if (!editingEntry) {
        setHostname('');
        setIncludeSubdomains(true);
        setEnabled(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">
          {editingEntry ? 'Edit blocked website' : 'Add blocked website'}
        </h3>
        {editingEntry && (
          <button
            type="button"
            onClick={onCancelEdit}
            className="text-xs font-medium text-slate-500 hover:text-slate-800"
          >
            Cancel edit
          </button>
        )}
      </div>

      <p className="mt-1 text-xs leading-relaxed text-slate-500">
        Enter a domain name such as <span className="font-mono text-slate-700">example.com</span> or{' '}
        <span className="font-mono text-slate-700">example.org</span>. Hostnames are normalized case-insensitively and IDN-safely without wildcard or regex matching.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label
            htmlFor="kafaah-domain-hostname"
            className="block text-xs font-medium text-slate-700"
          >
            Domain hostname
          </label>
          <input
            id="kafaah-domain-hostname"
            type="text"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            placeholder="example.com"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="kafaah-domain-category"
            className="block text-xs font-medium text-slate-700"
          >
            Category
          </label>
          <select
            id="kafaah-domain-category"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
          >
            <option value="">Uncategorized</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
                {!cat.enabled ? ' (Paused)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-5">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={includeSubdomains}
              onChange={(e) => setIncludeSubdomains(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            <span>Include subdomains</span>
          </label>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            <span>Enabled</span>
          </label>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
        >
          {submitting
            ? 'Saving...'
            : editingEntry
              ? 'Update website'
              : 'Add website'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </form>
  );
};
