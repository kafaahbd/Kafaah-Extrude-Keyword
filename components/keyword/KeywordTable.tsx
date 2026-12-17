import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  ExternalLink,
  Pencil,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  formatRemainingDurationMs,
  formatRemainingTime,
} from '../../protection-lock/countdown-format';
import type {
  ForegroundLockAttempt,
  KeywordEntry,
  PendingProtectionAction,
} from '../../shared/types';
import { findShorterPrefixOverlapWarnings } from '../../storage/keyword-repository';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface KeywordTableProps {
  keywords: KeywordEntry[];
  pendingActions?: PendingProtectionAction[];
  foregroundAttempt?: ForegroundLockAttempt | null;
  nowMs?: number;
  onToggle: (id: string, enabled: boolean) => void;
  onEdit: (entry: KeywordEntry) => void;
  onDelete: (id: string) => void;
  onCancelPendingAction?: (actionId: string) => void;
  onFocusLockTab?: (attemptId?: string) => void;
}

function getPendingBadgeLabel(action: PendingProtectionAction): string {
  switch (action.type) {
    case 'remove_custom_keyword':
      return 'Pending removal';
    case 'disable_custom_keyword':
      return 'Pending pause';
    case 'weaken_custom_keyword':
      return 'Pending update';
    default:
      return 'Pending';
  }
}

function getForegroundLockBadgeLabel(attempt: ForegroundLockAttempt): string {
  const prefix = attempt.status === 'invalidated' ? 'Reset — ' : '';
  switch (attempt.actionType) {
    case 'remove_custom_keyword':
      return `${prefix}Lock verification: removal`;
    case 'disable_custom_keyword':
      return `${prefix}Lock verification: pause`;
    case 'weaken_custom_keyword':
      return `${prefix}Lock verification: update`;
    default:
      return `${prefix}Lock verification`;
  }
}

export const KeywordTable: React.FC<KeywordTableProps> = ({
  keywords,
  pendingActions = [],
  foregroundAttempt = null,
  nowMs = Date.now(),
  onToggle,
  onEdit,
  onDelete,
  onCancelPendingAction,
  onFocusLockTab,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const prefixOverlapWarnings = useMemo(
    () => findShorterPrefixOverlapWarnings(keywords),
    [keywords]
  );

  const pendingByKeywordId = useMemo(() => {
    const map = new Map<string, PendingProtectionAction>();
    for (const action of pendingActions) {
      if (action.status !== 'pending' || !action.targetId) {
        continue;
      }
      if (
        action.type === 'remove_custom_keyword' ||
        action.type === 'disable_custom_keyword' ||
        action.type === 'weaken_custom_keyword'
      ) {
        // Prefer remove_custom_keyword if multiple exist somehow.
        const existing = map.get(action.targetId);
        if (!existing || action.type === 'remove_custom_keyword') {
          map.set(action.targetId, action);
        }
      }
    }
    return map;
  }, [pendingActions]);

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
            My custom keywords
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

      {prefixOverlapWarnings.length > 0 && (
        <div className="flex items-start gap-2.5 border-b border-amber-200 bg-amber-50 px-5 py-3 text-xs text-amber-950">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-semibold">
              Overlapping shorter keyword entry detected (existing rules preserved)
            </p>
            <p className="leading-relaxed text-amber-900">
              {prefixOverlapWarnings
                .slice(0, 3)
                .map(
                  (w) =>
                    `Active rule "${w.shorterPhrase}" matches independently before longer phrase "${w.longerPhrase}".`
                )
                .join(' ')}{' '}
              Pause or delete the shorter entry if you only want the complete phrase to trigger.
            </p>
          </div>
        </div>
      )}

      {keywords.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-900">
            Your custom keyword database is empty
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
            Add custom keywords or complete phrases above to tailor protection beyond built-in adult protection rules. You can also insert the harmless test phrase to verify detection.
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
              {filtered.map((entry) => {
                const pendingAction = pendingByKeywordId.get(entry.id);
                const matchingFgAttempt =
                  foregroundAttempt &&
                  (foregroundAttempt.status === 'active' ||
                    foregroundAttempt.status === 'invalidated') &&
                  foregroundAttempt.targetId === entry.id
                    ? foregroundAttempt
                    : null;
                const isPendingRemoval =
                  pendingAction?.type === 'remove_custom_keyword' ||
                  (matchingFgAttempt?.status === 'active' &&
                    matchingFgAttempt.actionType === 'remove_custom_keyword');
                return (
                  <tr key={entry.id} className="hover:bg-slate-50/60">
                    <td className="px-5 py-3 font-medium text-slate-900">
                      <div>{entry.phrase}</div>
                      {matchingFgAttempt && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
                            {getForegroundLockBadgeLabel(matchingFgAttempt)}
                          </span>
                          <span className="inline-flex items-center gap-1 font-medium text-slate-600 tabular-nums">
                            <Clock className="h-3 w-3 text-teal-700" aria-hidden="true" />
                            <span>
                              {formatRemainingDurationMs(
                                Math.max(
                                  0,
                                  matchingFgAttempt.requiredDurationMs -
                                    matchingFgAttempt.verifiedElapsedMs
                                )
                              )}
                            </span>
                          </span>
                          {onFocusLockTab && (
                            <button
                              type="button"
                              onClick={() => onFocusLockTab(matchingFgAttempt.attemptId)}
                              className="inline-flex items-center gap-1 font-medium text-teal-700 hover:text-teal-800 hover:underline"
                            >
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              <span>Open lock tab</span>
                            </button>
                          )}
                          {onCancelPendingAction && (
                            <button
                              type="button"
                              onClick={() =>
                                onCancelPendingAction(matchingFgAttempt.attemptId)
                              }
                              className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 hover:underline"
                            >
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                              <span>Cancel</span>
                            </button>
                          )}
                        </div>
                      )}
                      {pendingAction && !matchingFgAttempt && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
                            {getPendingBadgeLabel(pendingAction)}
                          </span>
                          <span className="inline-flex items-center gap-1 font-medium text-slate-600 tabular-nums">
                            <Clock className="h-3 w-3 text-teal-700" aria-hidden="true" />
                            <span>{formatRemainingTime(pendingAction.dueAt, nowMs)}</span>
                          </span>
                          {onCancelPendingAction && (
                            <button
                              type="button"
                              onClick={() => onCancelPendingAction(pendingAction.id)}
                              className="inline-flex items-center gap-1 font-medium text-teal-700 hover:text-teal-800 hover:underline"
                            >
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                              <span>Cancel request</span>
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {entry.category}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <ToggleSwitch
                          checked={entry.enabled}
                          disabled={isPendingRemoval}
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
                          disabled={isPendingRemoval}
                          onClick={() => onEdit(entry)}
                          aria-label={`Edit ${entry.phrase}`}
                          className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={isPendingRemoval}
                          onClick={() => onDelete(entry.id)}
                          aria-label={
                            isPendingRemoval
                              ? `Removal pending for ${entry.phrase}`
                              : `Delete ${entry.phrase}`
                          }
                          title={
                            isPendingRemoval
                              ? 'Removal already scheduled'
                              : `Delete ${entry.phrase}`
                          }
                          className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
