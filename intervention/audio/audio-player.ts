import { logDevWarning } from '../../browser/browser-adapter';
import { INTERVENTION_LIMITS } from '../../shared/constants';
import type { SoundAlertType } from '../../shared/types';
import { mediaRepository } from '../../storage/media-repository';
import type { AudioPlaybackStatus } from '../intervention-types';
import { clampNumber } from '../intervention-validator';

export interface PlayAudioRequest {
  soundType: Exclude<SoundAlertType, 'none'>;
  volume: number;
  durationSeconds: number;
  audioId?: string;
}

/**
 * Self-contained DOM Web Audio / HTMLAudioElement player.
 * Guarantees single active playback, capped duration, and complete resource cleanup.
 */
export class AudioPlayer {
  private audioContext: AudioContext | null = null;
  private activeOscillator: OscillatorNode | null = null;
  private activeGain: GainNode | null = null;
  private modulationTimer: ReturnType<typeof setInterval> | null = null;
  private durationTimer: ReturnType<typeof setTimeout> | null = null;
  private activeAudioElement: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private playing = false;

  isAvailableInCurrentContext(): boolean {
    return (
      typeof window !== 'undefined' &&
      (typeof AudioContext !== 'undefined' ||
        typeof (window as unknown as { webkitAudioContext?: unknown })
          .webkitAudioContext !== 'undefined' ||
        typeof Audio !== 'undefined')
    );
  }

  isPlaying(): boolean {
    return this.playing;
  }

  stop(): void {
    this.playing = false;

    if (this.durationTimer !== null) {
      clearTimeout(this.durationTimer);
      this.durationTimer = null;
    }

    if (this.modulationTimer !== null) {
      clearInterval(this.modulationTimer);
      this.modulationTimer = null;
    }

    if (this.activeOscillator) {
      try {
        this.activeOscillator.stop();
      } catch {
        // Ignore already-stopped oscillator.
      }
      try {
        this.activeOscillator.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.activeOscillator = null;
    }

    if (this.activeGain) {
      try {
        this.activeGain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.activeGain = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      void ctx.close().catch(() => {});
    }

    if (this.activeAudioElement) {
      try {
        this.activeAudioElement.pause();
        this.activeAudioElement.removeAttribute('src');
        this.activeAudioElement.load();
      } catch {
        // Ignore audio element cleanup errors.
      }
      this.activeAudioElement = null;
    }

    if (this.activeObjectUrl) {
      try {
        URL.revokeObjectURL(this.activeObjectUrl);
      } catch {
        // Ignore revoke errors.
      }
      this.activeObjectUrl = null;
    }
  }

  async play(request: PlayAudioRequest): Promise<AudioPlaybackStatus> {
    // Always stop existing alert audio before starting another to avoid overlapping sounds.
    this.stop();

    if (!this.isAvailableInCurrentContext()) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: request.soundType,
        reason: 'audio_context_unavailable',
      };
    }

    const volume = clampNumber(
      request.volume,
      INTERVENTION_LIMITS.MIN_VOLUME,
      INTERVENTION_LIMITS.MAX_VOLUME,
      INTERVENTION_LIMITS.DEFAULT_VOLUME
    );
    const durationSeconds = Math.round(
      clampNumber(
        request.durationSeconds,
        INTERVENTION_LIMITS.MIN_DURATION_SECONDS,
        INTERVENTION_LIMITS.MAX_DURATION_SECONDS,
        INTERVENTION_LIMITS.DEFAULT_DURATION_SECONDS
      )
    );

    if (volume <= 0) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: request.soundType,
        reason: 'volume_zero',
      };
    }

    if (request.soundType === 'custom') {
      return this.playCustomAudio(request.audioId, volume, durationSeconds);
    }

    return this.playSynthesizedAlert(request.soundType, volume, durationSeconds);
  }

  private async playSynthesizedAlert(
    mode: 'beep' | 'siren',
    volume: number,
    durationSeconds: number
  ): Promise<AudioPlaybackStatus> {
    const AudioCtxCtor =
      typeof AudioContext !== 'undefined'
        ? AudioContext
        : (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;

    if (!AudioCtxCtor) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: mode,
        reason: 'web_audio_unsupported',
      };
    }

    try {
      const ctx = new AudioCtxCtor();
      this.audioContext = ctx;

      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          this.stop();
          return {
            started: false,
            playing: false,
            blockedByAutoplay: true,
            soundEnabled: true,
            soundType: mode,
            reason: 'autoplay_blocked',
          };
        }
      }

      if ((ctx.state as string) !== 'running') {
        this.stop();
        return {
          started: false,
          playing: false,
          blockedByAutoplay: true,
          soundEnabled: true,
          soundType: mode,
          reason: 'autoplay_blocked',
        };
      }

      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      this.activeOscillator = oscillator;
      this.activeGain = gain;

      const safeGain = Math.min(0.65, volume * 0.65);
      gain.gain.setValueAtTime(safeGain, ctx.currentTime);

      oscillator.connect(gain);
      gain.connect(ctx.destination);

      if (mode === 'beep') {
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(880, ctx.currentTime);

        let highTone = true;
        this.modulationTimer = setInterval(() => {
          if (!this.audioContext || !this.activeOscillator || !this.activeGain) {
            return;
          }
          highTone = !highTone;
          const now = this.audioContext.currentTime;
          this.activeOscillator.frequency.setValueAtTime(highTone ? 880 : 660, now);
          this.activeGain.gain.setValueAtTime(highTone ? safeGain : safeGain * 0.35, now);
        }, 280);
      } else {
        oscillator.type = 'triangle';
        oscillator.frequency.setValueAtTime(620, ctx.currentTime);

        let rising = true;
        this.modulationTimer = setInterval(() => {
          if (!this.audioContext || !this.activeOscillator) {
            return;
          }
          rising = !rising;
          const now = this.audioContext.currentTime;
          this.activeOscillator.frequency.linearRampToValueAtTime(
            rising ? 980 : 540,
            now + 0.35
          );
        }, 380);
      }

      oscillator.start();
      this.playing = true;

      this.durationTimer = setTimeout(() => {
        this.stop();
      }, durationSeconds * 1000);

      return {
        started: true,
        playing: true,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: mode,
        reason: 'playing',
      };
    } catch (error) {
      const blocked =
        error instanceof DOMException && error.name === 'NotAllowedError';
      logDevWarning(
        'Synthesized audio alert failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      this.stop();
      return {
        started: false,
        playing: false,
        blockedByAutoplay: blocked,
        soundEnabled: true,
        soundType: mode,
        reason: blocked ? 'autoplay_blocked' : 'audio_playback_failed',
      };
    }
  }

  private async playCustomAudio(
    audioId: string | undefined,
    volume: number,
    durationSeconds: number
  ): Promise<AudioPlaybackStatus> {
    if (!audioId) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: 'custom',
        reason: 'custom_audio_missing',
      };
    }

    const loaded = await mediaRepository.getMedia(audioId);
    if (!loaded || loaded.asset.type !== 'audio') {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: 'custom',
        reason: 'custom_audio_missing',
      };
    }

    if (typeof Audio === 'undefined') {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: 'custom',
        reason: 'html_audio_unsupported',
      };
    }

    try {
      const objectUrl = URL.createObjectURL(loaded.blob);
      const audio = new Audio(objectUrl);
      audio.volume = volume;
      audio.loop = true;

      this.activeObjectUrl = objectUrl;
      this.activeAudioElement = audio;

      audio.addEventListener(
        'error',
        () => {
          this.stop();
        },
        { once: true }
      );

      await audio.play();
      this.playing = true;

      // Enforce maximum playback duration so custom audio cannot loop indefinitely.
      this.durationTimer = setTimeout(() => {
        this.stop();
      }, durationSeconds * 1000);

      return {
        started: true,
        playing: true,
        blockedByAutoplay: false,
        soundEnabled: true,
        soundType: 'custom',
        reason: 'playing',
      };
    } catch (error) {
      const blocked =
        error instanceof DOMException && error.name === 'NotAllowedError';
      logDevWarning(
        'Custom audio playback failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      this.stop();
      return {
        started: false,
        playing: false,
        blockedByAutoplay: blocked,
        soundEnabled: true,
        soundType: 'custom',
        reason: blocked ? 'autoplay_blocked' : 'audio_playback_failed',
      };
    }
  }
}

export const sharedAudioPlayer = new AudioPlayer();
