import type { InterventionSettings, SoundAlertType } from '../../shared/types';
import type { AudioPlaybackStatus } from '../intervention-types';
import { browserAudioAdapter } from './browser-audio-adapter';

export interface PlaySoundOptions {
  bypassCooldown?: boolean;
  overrideType?: SoundAlertType;
  overrideVolume?: number;
  overrideDuration?: number;
  overrideAudioId?: string;
}

export class SoundAlertService {
  private lastPlayedAt = 0;

  async playAlert(
    settings: InterventionSettings,
    options: PlaySoundOptions = {}
  ): Promise<AudioPlaybackStatus> {
    const soundType = options.overrideType ?? settings.soundType;
    const isPreviewOrManual = Boolean(options.bypassCooldown);

    if (!isPreviewOrManual && (!settings.soundEnabled || soundType === 'none')) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: false,
        soundType,
        reason: 'sound_disabled',
      };
    }

    if (soundType === 'none') {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: settings.soundEnabled,
        soundType: 'none',
        reason: 'sound_type_none',
      };
    }

    const now = Date.now();
    const cooldownMs = Math.max(0, settings.cooldownSeconds) * 1000;
    if (!isPreviewOrManual && cooldownMs > 0 && now - this.lastPlayedAt < cooldownMs) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType,
        reason: 'cooldown_active',
      };
    }

    const status = await browserAudioAdapter.play({
      soundType,
      volume: options.overrideVolume ?? settings.soundVolume,
      durationSeconds: options.overrideDuration ?? settings.soundDuration,
      audioId: options.overrideAudioId ?? settings.selectedAudioId,
    });

    if (status.started && !isPreviewOrManual) {
      this.lastPlayedAt = now;
    }

    return status;
  }

  async stopAlert(): Promise<void> {
    await browserAudioAdapter.stop();
  }

  resetCooldown(): void {
    this.lastPlayedAt = 0;
  }
}

export const soundAlertService = new SoundAlertService();
