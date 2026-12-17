import React, { useMemo, useState } from 'react';
import { Pencil, Search, Trash2 } from 'lucide-react';
import type { KeywordEntry } from '../../shared/types';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface KeywordTableProps {
  keywords: KeywordEntry[];
  onToggle: (id: string, enabled: boolean) => void;
  onEdit: (entry: KeywordEntry) => void;
  onDelete: (id: string) => void;
}

export const KeywordTable: React.FC<KeywordTableProps> = ({
  keywords,
  onToggle,
  onEdit,
  onDelete,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const item of keywords) {
      set.add(item.category);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [keywords]);

  const filtered = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return keywords.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        entry.phrase.toLowerCase().includes(query) ||
        entry.category.toLowerCase().includes(query)
      );
    });
  }, [keywords, searchQuery, categoryFilter]);

  const enabledCount = useMemo(
    () => keywords.filter((k) => k.enabled).length,
    [keywords]
  );
  const disabledCount = keywords.length - enabledCount;

  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">
            Database entries
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{enabledCount} enabled</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{disabledCount} disabled</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search keywords..."
              aria-label="Search existing keywords"
              className="w-52 rounded-lg border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
          >
            <option value="all">All categories</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>
      </div>

      {keywords.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-900">
            Your local keyword database is empty
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
            Add keywords or complete phrases above to start protecting searches and webpages. You can also insert the harmless test phrase to verify detection.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="px-6 py-10 text-center">
          <p className="text-sm font-medium text-slate-900">
            No matching keywords found
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try clearing your search query or changing the category filter.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-5 py-2.5">Keyword or phrase</th>
                <th className="px-4 py-2.5">Category</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-50/60">
                  <td className="px-5 py-3 font-medium text-slate-900">
                    {entry.phrase}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {entry.category}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <ToggleSwitch
                        checked={entry.enabled}
                        onChange={(checked) => onToggle(entry.id, checked)}
                        ariaLabel={`Toggle ${entry.phrase}`}
                      />
                      <span className="text-xs text-slate-600">
                        {entry.enabled ? 'Active' : 'Paused'}
                      </span>
                    </div>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onEdit(entry)}
                        aria-label={`Edit ${entry.phrase}`}
                        className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(entry.id)}
                        aria-label={`Delete ${entry.phrase}`}
                        className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
