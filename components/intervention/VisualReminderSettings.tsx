import React from 'react';
import type {
  InterventionSettings,
  MediaAsset,
  QuranAyah,
  VisualReminderType,
} from '../../shared/types';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { ImageManager } from './ImageManager';
import { QuranAyahManager } from './QuranAyahManager';

interface VisualReminderSettingsProps {
  settings: InterventionSettings;
  images: MediaAsset[];
  ayahs: QuranAyah[];
  onUpdateIntervention: (patch: Partial<InterventionSettings>) => Promise<void>;
  onImagesChanged: () => Promise<void>;
  onAyahsChanged: (nextAyahs: QuranAyah[]) => void;
}

const VISUAL_TYPES: Array<{
  value: VisualReminderType;
  label: string;
  description: string;
}> = [
  {
    value: 'none',
    label: 'None',
    description: 'Show only the standard protection notice.',
  },
  {
    value: 'image',
    label: 'Custom Image',
    description: 'Display your selected local reminder image.',
  },
  {
    value: 'quran',
    label: 'Quran Ayah',
    description: 'Display your selected Arabic & Bengali Ayah card.',
  },
  {
    value: 'image_and_quran',
    label: 'Image + Quran Ayah',
    description: 'Display both your reminder image and Quran Ayah card.',
  },
];

export const VisualReminderSettings: React.FC<VisualReminderSettingsProps> = ({
  settings,
  images,
  ayahs,
  onUpdateIntervention,
  onImagesChanged,
  onAyahsChanged,
}) => {
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <label
              htmlFor="setting-visual-reminder-enabled"
              className="text-sm font-semibold text-slate-900"
            >
              Enable visual reminder
            </label>
            <p className="mt-0.5 text-xs text-slate-500">
              Show a custom image and/or Quran Ayah card inside the blocking screen when protected content is blocked.
            </p>
          </div>
          <ToggleSwitch
            id="setting-visual-reminder-enabled"
            checked={settings.visualReminderEnabled}
            onChange={(checked) => {
              const nextType =
                checked && settings.visualReminderType === 'none'
                  ? 'quran'
                  : settings.visualReminderType;
              void onUpdateIntervention({
                visualReminderEnabled: checked,
                visualReminderType: nextType,
              });
            }}
            ariaLabel="Enable visual reminder"
          />
        </div>

        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="mb-2.5 text-xs font-medium text-slate-700">
            Visual reminder type
          </p>
          <div
            role="radiogroup"
            aria-label="Visual reminder type"
            className="grid gap-2.5 sm:grid-cols-2"
          >
            {VISUAL_TYPES.map((option) => {
              const active = settings.visualReminderType === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() =>
                    void onUpdateIntervention({
                      visualReminderType: option.value,
                      visualReminderEnabled:
                        option.value === 'none'
                          ? false
                          : settings.visualReminderEnabled,
                    })
                  }
                  className={`flex flex-col items-start rounded-lg border p-3 text-left transition-colors ${
                    active
                      ? 'border-teal-700 bg-teal-50/40'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <span className="text-xs font-semibold text-slate-900">
                    {option.label}
                  </span>
                  <span className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                    {option.description}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <ImageManager
        images={images}
        selectedImageId={settings.selectedImageId}
        onSelectImage={(selectedImageId) =>
          onUpdateIntervention({ selectedImageId })
        }
        onImagesChanged={onImagesChanged}
      />

      <QuranAyahManager
        ayahs={ayahs}
        selectedAyahId={settings.selectedAyahId}
        onSelectAyah={(selectedAyahId) =>
          onUpdateIntervention({ selectedAyahId })
        }
        onAyahsChanged={onAyahsChanged}
      />
    </div>
  );
};
