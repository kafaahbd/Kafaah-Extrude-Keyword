import React, { useRef, useState } from 'react';
import { Square, Trash2, Upload, Volume2 } from 'lucide-react';
import { soundAlertService } from '../../intervention/audio/sound-alert-service';
import { INTERVENTION_LIMITS, MEDIA_LIMITS } from '../../shared/constants';
import type {
  InterventionSettings,
  MediaAsset,
  SoundAlertType,
} from '../../shared/types';
import { mediaRepository } from '../../storage/media-repository';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface SoundAlertSettingsProps {
  settings: InterventionSettings;
  audioFiles: MediaAsset[];
  onUpdateIntervention: (patch: Partial<InterventionSettings>) => Promise<void>;
  onAudioChanged: () => Promise<void>;
}

const SOUND_TYPES: Array<{
  value: SoundAlertType;
  label: string;
  description: string;
}> = [
  {
    value: 'none',
    label: 'None',
    description: 'No sound alert on detection.',
  },
  {
    value: 'beep',
    label: 'Warning Beep',
    description: 'Short generated dual-tone warning pulse.',
  },
  {
    value: 'siren',
    label: 'Alert Siren',
    description: 'Modulated warning sweep capped by duration.',
  },
  {
    value: 'custom',
    label: 'Custom Audio',
    description: 'Play an uploaded local WAV, MP3, or OGG file.',
  },
];

export const SoundAlertSettings: React.FC<SoundAlertSettingsProps> = ({
  settings,
  audioFiles,
  onUpdateIntervention,
  onAudioChanged,
}) => {
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MediaAsset | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const handleUploadAudio = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setBusy(true);
    setStatusMessage(null);
    try {
      const result = await mediaRepository.saveAudio(file);
      if (!result.ok || !result.asset) {
        setStatusMessage({
          type: 'error',
          text: result.error ?? 'Failed to store audio file.',
        });
        return;
      }
      await onAudioChanged();
      await onUpdateIntervention({
        selectedAudioId: result.asset.id,
        soundType: 'custom',
      });
      setStatusMessage({
        type: 'success',
        text: `Saved and selected "${result.asset.name}".`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteAudio = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) {
      return;
    }

    setBusy(true);
    try {
      await mediaRepository.deleteMedia(target.id);
      if (settings.selectedAudioId === target.id) {
        await onUpdateIntervention({ selectedAudioId: undefined });
      }
      await onAudioChanged();
      setStatusMessage({
        type: 'success',
        text: `Removed "${target.name}".`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewSound = async () => {
    setStatusMessage(null);
    const previewType = settings.soundType === 'none' ? 'beep' : settings.soundType;
    const status = await soundAlertService.playAlert(settings, {
      bypassCooldown: true,
      overrideType: previewType,
    });

    if (!status.started) {
      setStatusMessage({
        type: 'error',
        text:
          status.reason === 'custom_audio_missing'
            ? 'Select or upload a custom audio file first.'
            : status.blockedByAutoplay
              ? 'Browser blocked playback.'
              : `Unable to play sound (${status.reason}).`,
      });
      return;
    }

    setStatusMessage({
      type: 'success',
      text: `Playing ${previewType} preview for ${settings.soundDuration}s.`,
    });
  };

  const handleStopSound = async () => {
    await soundAlertService.stopAlert();
    setStatusMessage({
      type: 'success',
      text: 'Stopped active alert sound.',
    });
  };

  const maxMb = Math.round(MEDIA_LIMITS.MAX_AUDIO_BYTES / (1024 * 1024));

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <label
            htmlFor="setting-sound-alert-enabled"
            className="text-sm font-semibold text-slate-900"
          >
            Enable sound alert
          </label>
          <p className="mt-0.5 text-xs text-slate-500">
            Disabled by default. Respects browser autoplay rules and duration caps.
          </p>
        </div>
        <ToggleSwitch
          id="setting-sound-alert-enabled"
          checked={settings.soundEnabled}
          onChange={(checked) => {
            const nextType =
              checked && settings.soundType === 'none'
                ? 'beep'
                : settings.soundType;
            void onUpdateIntervention({
              soundEnabled: checked,
              soundType: nextType,
            });
          }}
          ariaLabel="Enable sound alert"
        />
      </div>

      <div className="border-t border-slate-100 pt-4">
        <p className="mb-2.5 text-xs font-medium text-slate-700">
          Alert sound type
        </p>
        <div
          role="radiogroup"
          aria-label="Alert sound type"
          className="grid gap-2.5 sm:grid-cols-2"
        >
          {SOUND_TYPES.map((option) => {
            const active = settings.soundType === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() =>
                  void onUpdateIntervention({
                    soundType: option.value,
                    soundEnabled:
                      option.value === 'none' ? false : settings.soundEnabled,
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

      <div className="grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
        <div>
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="kafaah-sound-volume" className="font-medium text-slate-700">
              Volume
            </label>
            <span className="font-mono text-slate-600 tabular-nums">
              {Math.round(settings.soundVolume * 100)}%
            </span>
          </div>
          <input
            id="kafaah-sound-volume"
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(settings.soundVolume * 100)}
            onChange={(e) =>
              void onUpdateIntervention({
                soundVolume: Number(e.target.value) / 100,
              })
            }
            className="mt-2 w-full accent-teal-700"
          />
        </div>

        <div>
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="kafaah-sound-duration" className="font-medium text-slate-700">
              Max duration
            </label>
            <span className="font-mono text-slate-600 tabular-nums">
              {settings.soundDuration}s
            </span>
          </div>
          <input
            id="kafaah-sound-duration"
            type="range"
            min={INTERVENTION_LIMITS.MIN_DURATION_SECONDS}
            max={INTERVENTION_LIMITS.MAX_DURATION_SECONDS}
            step={1}
            value={settings.soundDuration}
            onChange={(e) =>
              void onUpdateIntervention({
                soundDuration: Number(e.target.value),
              })
            }
            className="mt-2 w-full accent-teal-700"
          />
        </div>

        <div>
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="kafaah-sound-cooldown" className="font-medium text-slate-700">
              Cooldown
            </label>
            <span className="font-mono text-slate-600 tabular-nums">
              {settings.cooldownSeconds}s
            </span>
          </div>
          <input
            id="kafaah-sound-cooldown"
            type="range"
            min={INTERVENTION_LIMITS.MIN_COOLDOWN_SECONDS}
            max={60}
            step={5}
            value={Math.min(60, settings.cooldownSeconds)}
            onChange={(e) =>
              void onUpdateIntervention({
                cooldownSeconds: Number(e.target.value),
              })
            }
            className="mt-2 w-full accent-teal-700"
          />
        </div>
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-900">
              Custom audio files
            </p>
            <p className="text-[11px] text-slate-500">
              WAV, MP3, or OGG up to {maxMb} MB stored in local IndexedDB.
            </p>
          </div>

          <input
            ref={uploadInputRef}
            type="file"
            accept="audio/wav,audio/mpeg,audio/mp3,audio/ogg,.wav,.mp3,.ogg"
            onChange={(e) => void handleUploadAudio(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => uploadInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Upload audio</span>
          </button>
        </div>

        {audioFiles.length > 0 && (
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
            {audioFiles.map((asset) => {
              const isSelected = asset.id === settings.selectedAudioId;
              return (
                <li
                  key={asset.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">
                      {asset.name}
                    </p>
                    <p className="text-[11px] text-slate-500 tabular-nums">
                      {asset.mimeType} · {(asset.size / 1024).toFixed(1)} KB
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateIntervention({
                          selectedAudioId: isSelected ? undefined : asset.id,
                          soundType: isSelected ? settings.soundType : 'custom',
                        })
                      }
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        isSelected
                          ? 'bg-teal-700 text-white'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {isSelected ? 'Selected' : 'Use'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(asset)}
                      aria-label={`Remove ${asset.name}`}
                      className="rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"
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

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePreviewSound()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800"
          >
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Preview sound</span>
          </button>
          <button
            type="button"
            onClick={() => void handleStopSound()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Stop sound</span>
          </button>
        </div>

        {statusMessage && (
          <p
            role={statusMessage.type === 'error' ? 'alert' : 'status'}
            className={`text-xs font-medium ${
              statusMessage.type === 'error' ? 'text-red-600' : 'text-teal-700'
            }`}
          >
            {statusMessage.text}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove custom audio file?"
        description={`This will permanently delete "${deleteTarget?.name ?? ''}" from local extension storage.`}
        confirmLabel="Remove audio"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDeleteAudio()}
      />
    </div>
  );
};
