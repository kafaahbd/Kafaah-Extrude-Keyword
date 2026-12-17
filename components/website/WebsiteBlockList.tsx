import React, { useMemo, useState } from 'react';
import { Pencil, Search, Trash2 } from 'lucide-react';
import type { WebsiteCategory, WebsiteRuleEntry } from '../../shared/types';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface WebsiteBlockListProps {
  domains: WebsiteRuleEntry[];
  categories: WebsiteCategory[];
  onToggleDomain: (id: string, enabled: boolean) => Promise<void>;
  onToggleSubdomains: (id: string, includeSubdomains: boolean) => Promise<void>;
  onAssignCategory: (id: string, categoryId: string | null) => Promise<void>;
  onEditDomain: (entry: WebsiteRuleEntry) => void;
  onDeleteDomain: (id: string) => Promise<void>;
}

export const WebsiteBlockList: React.FC<WebsiteBlockListProps> = ({
  domains,
  categories,
  onToggleDomain,
  onToggleSubdomains,
  onAssignCategory,
  onEditDomain,
  onDeleteDomain,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [deleteTarget, setDeleteTarget] = useState<WebsiteRuleEntry | null>(null);

  const categoryMap = useMemo(() => {
    const map = new Map<string, WebsiteCategory>();
    for (const cat of categories) {
      map.set(cat.id, cat);
    }
    return map;
  }, [categories]);

  const filteredDomains = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return domains.filter((entry) => {
      if (categoryFilter === 'uncategorized' && entry.categoryId !== null) {
        return false;
      }
      if (
        categoryFilter !== 'all' &&
        categoryFilter !== 'uncategorized' &&
        entry.categoryId !== categoryFilter
      ) {
        return false;
      }
      if (q && !entry.hostname.includes(q)) {
        return false;
      }
      return true;
    });
  }, [domains, searchQuery, categoryFilter]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
        <div className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search blocked domains..."
            aria-label="Search blocked domains"
            className="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-3">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by website category"
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
          >
            <option value="all">All categories</option>
            <option value="uncategorized">Uncategorized</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">
            {filteredDomains.length} of {domains.length}
          </span>
        </div>
      </div>

      {domains.length === 0 ? (
        <div className="px-6 py-10 text-center">
          <p className="text-sm font-medium text-slate-900">
            No blocked websites configured
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Add a website domain above (for example, example.com) to restrict navigation locally.
          </p>
        </div>
      ) : filteredDomains.length === 0 ? (
        <div className="px-6 py-8 text-center">
          <p className="text-xs font-medium text-slate-700">
            No websites match the current search or category filter.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-200">
          {filteredDomains.map((entry) => {
            const category =
              entry.categoryId !== null ? categoryMap.get(entry.categoryId) : undefined;
            const categoryPaused = category ? !category.enabled : false;

            return (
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
                    {categoryPaused && (
                      <>
                        <span className="text-xs text-slate-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs font-medium text-amber-700">
                          Category paused
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      void onToggleSubdomains(entry.id, !entry.includeSubdomains)
                    }
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap"
                  >
                    {entry.includeSubdomains ? 'Subdomains: On' : 'Subdomains: Off'}
                  </button>

                  <select
                    value={entry.categoryId ?? ''}
                    onChange={(e) =>
                      void onAssignCategory(
                        entry.id,
                        e.target.value ? e.target.value : null
                      )
                    }
                    aria-label={`Category for ${entry.hostname}`}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="">Uncategorized</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>

                  <ToggleSwitch
                    checked={entry.enabled}
                    onChange={(checked) => void onToggleDomain(entry.id, checked)}
                    ariaLabel={`Enable blocking for ${entry.hostname}`}
                  />

                  <button
                    type="button"
                    onClick={() => onEditDomain(entry)}
                    aria-label={`Edit ${entry.hostname}`}
                    className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setDeleteTarget(entry)}
                    aria-label={`Delete ${entry.hostname}`}
                    className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete blocked domain?"
        description={`Remove "${deleteTarget?.hostname ?? ''}" from your website protection blocklist?`}
        confirmLabel="Delete domain"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) {
            void onDeleteDomain(target.id);
          }
        }}
      />
    </div>
  );
};
