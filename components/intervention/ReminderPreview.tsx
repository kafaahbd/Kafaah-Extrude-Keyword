import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { APP_NAME } from '../../shared/constants';
import type {
  BlockingMode,
  InterventionSettings,
  QuranAyah,
} from '../../shared/types';
import { mediaRepository } from '../../storage/media-repository';

interface ReminderPreviewProps {
  blockingMode: BlockingMode;
  intervention: InterventionSettings;
  ayahs: QuranAyah[];
}

export const ReminderPreview: React.FC<ReminderPreviewProps> = ({
  blockingMode,
  intervention,
  ayahs,
}) => {
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  const showImage =
    intervention.visualReminderEnabled &&
    (intervention.visualReminderType === 'image' ||
      intervention.visualReminderType === 'image_and_quran');

  const showQuran =
    intervention.visualReminderEnabled &&
    (intervention.visualReminderType === 'quran' ||
      intervention.visualReminderType === 'image_and_quran');

  const selectedAyah = showQuran
    ? ayahs.find((item) => item.id === intervention.selectedAyahId) ?? null
    : null;

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    if (!showImage || !intervention.selectedImageId) {
      setImageUrl(null);
      return;
    }

    void mediaRepository.getMedia(intervention.selectedImageId).then((loaded) => {
      if (!active) {
        return;
      }
      if (loaded && loaded.asset.type === 'image') {
        objectUrl = URL.createObjectURL(loaded.blob);
        setImageUrl(objectUrl);
      } else {
        setImageUrl(null);
      }
    });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [showImage, intervention.selectedImageId]);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">
            Blocking screen preview
          </h4>
          <p className="mt-0.5 text-xs text-slate-500">
            Active blocking mode:{' '}
            <span className="font-medium text-slate-800">
              {blockingMode === 'go_back'
                ? 'Go Back (overlay shown on fallback)'
                : 'Block Current Page'}
            </span>
          </p>
        </div>
      </div>

      <div className="mt-4 rounded-xl bg-slate-900 p-5">
        <div className="mx-auto max-w-md rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2.5">
            <span
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-700 text-white"
              aria-hidden="true"
            >
              <ShieldCheck className="h-4 w-4" />
            </span>
            <span className="text-xs font-semibold text-slate-900">
              {APP_NAME}
            </span>
          </div>

          <h5 className="mt-3 text-base font-bold text-slate-900">
            Protected content blocked
          </h5>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            A keyword or phrase from your local protection list was detected on this page. Access to the underlying page is paused.
          </p>

          {(showImage || showQuran) && (
            <div className="mt-3.5 space-y-3">
              {showImage && (
                <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  {imageUrl ? (
                    <img
                      src={imageUrl}
                      alt="Active visual reminder"
                      className="max-h-40 max-w-full rounded object-contain"
                    />
                  ) : (
                    <p className="py-3 text-xs text-slate-500">
                      Select or upload an image above to preview it here.
                    </p>
                  )}
                </div>
              )}

              {showQuran && (
                <div className="rounded-lg border border-teal-100 bg-teal-50/70 p-4">
                  {selectedAyah ? (
                    <div className="space-y-2.5">
                      <p
                        dir="rtl"
                        lang="ar"
                        className="text-right text-lg leading-loose whitespace-pre-wrap text-slate-900"
                      >
                        {selectedAyah.arabicText}
                      </p>
                      <p
                        lang="bn"
                        className="text-xs leading-relaxed whitespace-pre-wrap text-slate-700"
                      >
                        {selectedAyah.bengaliTranslation}
                      </p>
                      <p className="border-t border-teal-200/70 pt-2 text-[11px] font-semibold text-teal-900 tabular-nums">
                        {selectedAyah.surahName} ({selectedAyah.surahNumber}:
                        {selectedAyah.ayahNumber})
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-teal-900">
                      Add and select a Quran Ayah above to preview it here.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="mt-3.5 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            <span>Sound alert</span>
            <span className="font-medium text-slate-900">
              {intervention.soundEnabled && intervention.soundType !== 'none'
                ? `${intervention.soundType} · ${Math.round(intervention.soundVolume * 100)}% · ${intervention.soundDuration}s`
                : 'Disabled'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
