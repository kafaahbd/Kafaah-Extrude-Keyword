import React, { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { INTERVENTION_LIMITS } from '../../shared/constants';
import type { QuranAyah } from '../../shared/types';
import { ayahRepository } from '../../storage/ayah-repository';
import { ConfirmDialog } from '../ui/ConfirmDialog';

interface QuranAyahManagerProps {
  ayahs: QuranAyah[];
  selectedAyahId?: string;
  onSelectAyah: (ayahId: string | undefined) => Promise<void>;
  onAyahsChanged: (nextAyahs: QuranAyah[]) => void;
}

export const QuranAyahManager: React.FC<QuranAyahManagerProps> = ({
  ayahs,
  selectedAyahId,
  onSelectAyah,
  onAyahsChanged,
}) => {
  const [editingAyah, setEditingAyah] = useState<QuranAyah | null>(null);
  const [arabicText, setArabicText] = useState('');
  const [bengaliTranslation, setBengaliTranslation] = useState('');
  const [surahName, setSurahName] = useState('');
  const [surahNumber, setSurahNumber] = useState('1');
  const [ayahNumber, setAyahNumber] = useState('1');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<QuranAyah | null>(null);

  const resetForm = () => {
    setEditingAyah(null);
    setArabicText('');
    setBengaliTranslation('');
    setSurahName('');
    setSurahNumber('1');
    setAyahNumber('1');
    setReference('');
    setError(null);
  };

  const startEdit = (ayah: QuranAyah) => {
    setEditingAyah(ayah);
    setArabicText(ayah.arabicText);
    setBengaliTranslation(ayah.bengaliTranslation);
    setSurahName(ayah.surahName);
    setSurahNumber(String(ayah.surahNumber));
    setAyahNumber(String(ayah.ayahNumber));
    setReference(ayah.reference ?? '');
    setError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    const parsedSurah = Number.parseInt(surahNumber, 10);
    const parsedAyah = Number.parseInt(ayahNumber, 10);

    setSaving(true);
    try {
      const payload = {
        arabicText,
        bengaliTranslation,
        surahName,
        surahNumber: parsedSurah,
        ayahNumber: parsedAyah,
        reference,
      };

      const result = editingAyah
        ? await ayahRepository.update(editingAyah.id, payload)
        : await ayahRepository.add(payload);

      if (!result.ok) {
        setError(result.error ?? 'Unable to save Ayah.');
        return;
      }

      onAyahsChanged(result.ayahs);
      if (!editingAyah && result.ayah && !selectedAyahId) {
        await onSelectAyah(result.ayah.id);
      }
      resetForm();
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) {
      return;
    }

    const result = await ayahRepository.remove(target.id);
    if (result.ok) {
      onAyahsChanged(result.ayahs);
      if (selectedAyahId === target.id) {
        await onSelectAyah(undefined);
      }
      if (editingAyah?.id === target.id) {
        resetForm();
      }
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div>
        <h4 className="text-sm font-semibold text-slate-900">
          Quran Ayah reminders
        </h4>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
          Add verified Arabic Ayah text and Bengali translation locally. Entered text and references are preserved verbatim.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4"
      >
        <p className="text-xs font-semibold text-slate-900">
          {editingAyah ? 'Edit saved Ayah' : 'Add Quran Ayah'}
        </p>

        <div>
          <label
            htmlFor="kafaah-ayah-arabic"
            className="block text-xs font-medium text-slate-700"
          >
            Arabic Ayah text
          </label>
          <textarea
            id="kafaah-ayah-arabic"
            dir="rtl"
            lang="ar"
            rows={3}
            maxLength={INTERVENTION_LIMITS.MAX_AYAH_TEXT_LENGTH}
            value={arabicText}
            onChange={(e) => setArabicText(e.target.value)}
            placeholder="আরবি আয়াত এখানে লিখুন বা পেস্ট করুন..."
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-right text-lg leading-loose text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="kafaah-ayah-bengali"
            className="block text-xs font-medium text-slate-700"
          >
            Bengali translation
          </label>
          <textarea
            id="kafaah-ayah-bengali"
            lang="bn"
            rows={3}
            maxLength={INTERVENTION_LIMITS.MAX_AYAH_TEXT_LENGTH}
            value={bengaliTranslation}
            onChange={(e) => setBengaliTranslation(e.target.value)}
            placeholder="বাংলা অনুবাদ এখানে লিখুন বা পেস্ট করুন..."
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label
              htmlFor="kafaah-surah-name"
              className="block text-xs font-medium text-slate-700"
            >
              Surah name
            </label>
            <input
              id="kafaah-surah-name"
              type="text"
              maxLength={INTERVENTION_LIMITS.MAX_SURAH_NAME_LENGTH}
              value={surahName}
              onChange={(e) => setSurahName(e.target.value)}
              placeholder="e.g. Al-Baqarah"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="kafaah-surah-number"
              className="block text-xs font-medium text-slate-700"
            >
              Surah no.
            </label>
            <input
              id="kafaah-surah-number"
              type="number"
              min={1}
              max={114}
              value={surahNumber}
              onChange={(e) => setSurahNumber(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 tabular-nums focus:border-teal-700 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="kafaah-ayah-number"
              className="block text-xs font-medium text-slate-700"
            >
              Ayah no.
            </label>
            <input
              id="kafaah-ayah-number"
              type="number"
              min={1}
              max={286}
              value={ayahNumber}
              onChange={(e) => setAyahNumber(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 tabular-nums focus:border-teal-700 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="kafaah-ayah-reference"
            className="block text-xs font-medium text-slate-700"
          >
            Source / translation reference (optional)
          </label>
          <input
            id="kafaah-ayah-reference"
            type="text"
            maxLength={INTERVENTION_LIMITS.MAX_REFERENCE_LENGTH}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Optional translator or mushaf note"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
          />
        </div>

        {error && (
          <p role="alert" className="text-xs font-medium text-red-600">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          {editingAyah && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            {saving
              ? 'Saving...'
              : editingAyah
                ? 'Update Ayah'
                : 'Save Ayah'}
          </button>
        </div>
      </form>

      {ayahs.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-7 text-center">
          <p className="text-xs font-medium text-slate-700">
            No Quran Ayahs saved yet
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Add your verified Arabic Ayah and Bengali translation above to display it when content is blocked.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {ayahs.map((ayah) => {
            const isSelected = ayah.id === selectedAyahId;
            return (
              <div
                key={ayah.id}
                className={`rounded-lg border p-4 transition-colors ${
                  isSelected
                    ? 'border-teal-700 bg-teal-50/40'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <p
                  dir="rtl"
                  lang="ar"
                  className="text-right text-xl leading-loose whitespace-pre-wrap text-slate-900"
                >
                  {ayah.arabicText}
                </p>
                <p
                  lang="bn"
                  className="mt-2.5 text-sm leading-relaxed whitespace-pre-wrap text-slate-700"
                >
                  {ayah.bengaliTranslation}
                </p>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                  <div className="text-xs font-medium text-teal-800 tabular-nums">
                    <span>
                      {ayah.surahName} ({ayah.surahNumber}:{ayah.ayahNumber})
                    </span>
                    {ayah.reference && (
                      <>
                        <span className="mx-1.5 text-slate-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-slate-600">{ayah.reference}</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void onSelectAyah(isSelected ? undefined : ayah.id)
                      }
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        isSelected
                          ? 'bg-teal-700 text-white hover:bg-teal-800'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {isSelected ? 'Active reminder' : 'Select'}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(ayah)}
                      aria-label={`Edit ${ayah.surahName} ${ayah.surahNumber}:${ayah.ayahNumber}`}
                      className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(ayah)}
                      aria-label={`Delete ${ayah.surahName} ${ayah.surahNumber}:${ayah.ayahNumber}`}
                      className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete saved Quran Ayah?"
        description={`This will remove ${deleteTarget?.surahName ?? 'this Ayah'} (${deleteTarget?.surahNumber ?? ''}:${deleteTarget?.ayahNumber ?? ''}) from your local reminders.`}
        confirmLabel="Delete Ayah"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};
