import React, { useMemo, useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { SUGGESTED_WEBSITE_CATEGORIES } from '../../shared/constants';
import type { WebsiteCategory, WebsiteRuleEntry } from '../../shared/types';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface WebsiteCategoryManagerProps {
  categories: WebsiteCategory[];
  domains: WebsiteRuleEntry[];
  onAddCategory: (name: string) => Promise<{ ok: boolean; error?: string }>;
  onRenameCategory: (id: string, name: string) => Promise<{ ok: boolean; error?: string }>;
  onToggleCategory: (id: string, enabled: boolean) => Promise<void>;
  onDeleteCategory: (id: string) => Promise<void>;
}

export const WebsiteCategoryManager: React.FC<WebsiteCategoryManagerProps> = ({
  categories,
  domains,
  onAddCategory,
  onRenameCategory,
  onToggleCategory,
  onDeleteCategory,
}) => {
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<WebsiteCategory | null>(null);

  const domainCountByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dom of domains) {
      if (dom.categoryId) {
        counts.set(dom.categoryId, (counts.get(dom.categoryId) ?? 0) + 1);
      }
    }
    return counts;
  }, [domains]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await onAddCategory(newName);
      if (!result.ok) {
        setError(result.error ?? 'Unable to create category.');
        return;
      }
      setNewName('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenameSubmit = async (id: string) => {
    setError(null);
    const result = await onRenameCategory(id, renameValue);
    if (!result.ok) {
      setError(result.error ?? 'Unable to rename category.');
      return;
    }
    setRenamingId(null);
    setRenameValue('');
  };

  const existingLowerNames = useMemo(
    () => new Set(categories.map((c) => c.name.toLowerCase())),
    [categories]
  );

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <h3 className="text-sm font-semibold text-slate-900">
          Create website category
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Organize blocked websites into user-managed categories. Turning off a category pauses all domains assigned to it without deleting them.
        </p>

        <div className="mt-4 flex flex-wrap gap-3">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Category name"
            aria-label="New website category name"
            className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Creating...' : 'Create category'}</span>
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Suggestions:</span>
          {SUGGESTED_WEBSITE_CATEGORIES.map((label) => {
            const exists = existingLowerNames.has(label.toLowerCase());
            return (
              <button
                key={label}
                type="button"
                disabled={exists}
                onClick={() => setNewName(label)}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {label}
              </button>
            );
          })}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-xs font-medium text-red-600">
            {error}
          </p>
        )}
      </form>

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <span className="text-xs font-semibold text-slate-900">
            Website categories
          </span>
          <span className="text-xs text-slate-500 tabular-nums">
            {categories.length} {categories.length === 1 ? 'category' : 'categories'}
          </span>
        </div>

        {categories.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm font-medium text-slate-900">
              No custom categories yet
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Create categories above to group domains, or keep rules in Uncategorized.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {categories.map((cat) => {
              const count = domainCountByCategory.get(cat.id) ?? 0;
              const isRenaming = renamingId === cat.id;

              return (
                <li
                  key={cat.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    {isRenaming ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          aria-label={`Rename ${cat.name}`}
                          className="rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRenameSubmit(cat.id)}
                          aria-label="Save category name"
                          className="rounded-md bg-teal-700 p-1.5 text-white hover:bg-teal-800"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(null);
                            setRenameValue('');
                          }}
                          aria-label="Cancel rename"
                          className="rounded-md border border-slate-300 bg-white p-1.5 text-slate-600 hover:bg-slate-50"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900">{cat.name}</span>
                        <span className="text-xs text-slate-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs text-slate-500 tabular-nums">
                          {count} {count === 1 ? 'domain' : 'domains'}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <ToggleSwitch
                      checked={cat.enabled}
                      onChange={(checked) => void onToggleCategory(cat.id, checked)}
                      ariaLabel={`Enable category ${cat.name}`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(cat.id);
                        setRenameValue(cat.name);
                        setError(null);
                      }}
                      aria-label={`Rename ${cat.name}`}
                      className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(cat)}
                      aria-label={`Delete ${cat.name}`}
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
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete website category?"
        description={`Delete "${deleteTarget?.name ?? ''}"? Associated domains will not be deleted—they will remain active as Uncategorized.`}
        confirmLabel="Delete category"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) {
            void onDeleteCategory(target.id);
          }
        }}
      />
    </div>
  );
};
