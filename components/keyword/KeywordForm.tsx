import React, { useEffect, useState } from 'react';
import {
  DEFAULT_CATEGORIES,
  LIMITS,
  TEST_PHRASE_SAMPLE,
} from '../../shared/constants';
import type { KeywordEntry } from '../../shared/types';

interface KeywordFormProps {
  editingEntry: KeywordEntry | null;
  onSubmit: (payload: {
    phrase: string;
    category: string;
    enabled: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onCancelEdit: () => void;
}

export const KeywordForm: React.FC<KeywordFormProps> = ({
  editingEntry,
  onSubmit,
  onCancelEdit,
}) => {
  const [phrase, setPhrase] = useState('');
  const [category, setCategory] = useState('General');
  const [customCategory, setCustomCategory] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editingEntry) {
      setPhrase(editingEntry.phrase);
      if (DEFAULT_CATEGORIES.includes(editingEntry.category)) {
        setCategory(editingEntry.category);
        setCustomCategory('');
      } else {
        setCategory('__custom__');
        setCustomCategory(editingEntry.category);
      }
      setEnabled(editingEntry.enabled);
      setError(null);
    } else {
      setPhrase('');
      setCategory('General');
      setCustomCategory('');
      setEnabled(true);
      setError(null);
    }
  }, [editingEntry]);

  const resolvedCategory =
    category === '__custom__' ? customCategory.trim() || 'Custom' : category;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await onSubmit({
        phrase,
        category: resolvedCategory,
        enabled,
      });

      if (!result.ok) {
        setError(result.error ?? 'Unable to save keyword.');
        return;
      }

      if (!editingEntry) {
        setPhrase('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleInsertTestPhrase = () => {
    setPhrase(TEST_PHRASE_SAMPLE.phrase);
    setCategory(TEST_PHRASE_SAMPLE.category);
    setCustomCategory('');
    setEnabled(true);
    setError(null);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-slate-900">
          {editingEntry ? 'Edit keyword or phrase' : 'Add keyword or phrase'}
        </h3>
        {!editingEntry && (
          <button
            type="button"
            onClick={handleInsertTestPhrase}
            className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
          >
            Insert harmless test phrase
          </button>
        )}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-12">
        <div className="sm:col-span-6">
          <label
            htmlFor="kafaah-phrase-input"
            className="block text-xs font-medium text-slate-700"
          >
            Keyword or complete phrase
          </label>
          <input
            id="kafaah-phrase-input"
            type="text"
            value={phrase}
            maxLength={LIMITS.MAX_PHRASE_LENGTH}
            onChange={(e) => setPhrase(e.target.value)}
            placeholder="e.g. kafaah test phrase"
            className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
        </div>

        <div className="sm:col-span-4">
          <label
            htmlFor="kafaah-category-select"
            className="block text-xs font-medium text-slate-700"
          >
            Category
          </label>
          <select
            id="kafaah-category-select"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
          >
            {DEFAULT_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
            <option value="__custom__">Other custom category...</option>
          </select>
        </div>

        <div className="flex items-end sm:col-span-2">
          <label className="flex h-[38px] cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-teal-700"
            />
            <span>Enabled</span>
          </label>
        </div>

        {category === '__custom__' && (
          <div className="sm:col-span-6">
            <label
              htmlFor="kafaah-custom-category-input"
              className="block text-xs font-medium text-slate-700"
            >
              Custom category name
            </label>
            <input
              id="kafaah-custom-category-input"
              type="text"
              value={customCategory}
              maxLength={LIMITS.MAX_CATEGORY_LENGTH}
              onChange={(e) => setCustomCategory(e.target.value)}
              placeholder="Enter category name"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
            />
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-xs font-medium text-red-600">
          {error}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Matching uses Unicode normalization and word boundaries to avoid false positives.
        </p>
        <div className="flex items-center gap-2">
          {editingEntry && (
            <button
              type="button"
              onClick={onCancelEdit}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            {submitting
              ? 'Saving...'
              : editingEntry
                ? 'Save changes'
                : 'Add to database'}
          </button>
        </div>
      </div>
    </form>
  );
};
