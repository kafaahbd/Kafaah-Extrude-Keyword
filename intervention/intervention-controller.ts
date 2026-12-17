import { LIMITS } from '../shared/constants';
import type { DetectionResult, InterventionSettings } from '../shared/types';
import { settingsRepository } from '../storage/settings-repository';
import { soundAlertService, type PlaySoundOptions } from './audio/sound-alert-service';
import type {
  AudioPlaybackStatus,
  InterventionExecutionResult,
  VisualReminderPayload,
} from './intervention-types';
import { visualReminderService } from './visual/visual-reminder-service';

export interface ExecuteInterventionInput {
  detection: DetectionResult;
  action: 'block_page' | 'go_back';
  documentKey: string;
  triggerAudio: boolean;
}

interface DocumentInterventionState {
  lastDetectionId: string;
  intervenedAt: number;
  audioTriggered: boolean;
}

/**
 * Coordinates post-decision visual and audio intervention responses without altering
 * TextSafetyEngine or BlockDecisionEngine decisions.
 */
export class InterventionController {
  private readonly documentStates = new Map<string, DocumentInterventionState>();

  async execute(input: ExecuteInterventionInput): Promise<InterventionExecutionResult> {
    const settings = await settingsRepository.getSettings();
    const interventionSettings = settings.intervention;

    const existing = this.documentStates.get(input.documentKey);
    const isDuplicateEvent =
      existing?.lastDetectionId === input.detection.detectionId;

    this.recordDocumentState(input.documentKey, {
      lastDetectionId: input.detection.detectionId,
      intervenedAt: Date.now(),
      audioTriggered: existing?.audioTriggered ?? false,
    });

    // For go_back mode, skip loading visual payloads unless navigation later falls back to overlay.
    const visualPromise: Promise<VisualReminderPayload> =
      input.action === 'block_page'
        ? this.resolveVisualSafe(interventionSettings)
        : Promise.resolve(this.createEmptyVisualPayload(interventionSettings));

    const shouldTriggerAudio =
      input.triggerAudio && !isDuplicateEvent && !existing?.audioTriggered;

    const audioPromise: Promise<AudioPlaybackStatus> = shouldTriggerAudio
      ? this.triggerAudioSafe(interventionSettings)
      : Promise.resolve({
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled:
            interventionSettings.soundEnabled &&
            interventionSettings.soundType !== 'none',
          soundType: interventionSettings.soundType,
          reason: shouldTriggerAudio ? 'skipped' : 'duplicate_suppressed',
        });

    const [visualOutcome, audioOutcome] = await Promise.allSettled([
      visualPromise,
      audioPromise,
    ]);

    const visual =
      visualOutcome.status === 'fulfilled'
        ? visualOutcome.value
        : this.createEmptyVisualPayload(interventionSettings);

    const audio: AudioPlaybackStatus =
      audioOutcome.status === 'fulfilled'
        ? audioOutcome.value
        : {
            started: false,
            playing: false,
            blockedByAutoplay: false,
            soundEnabled:
              interventionSettings.soundEnabled &&
              interventionSettings.soundType !== 'none',
            soundType: interventionSettings.soundType,
            reason: 'audio_error',
          };

    if (audio.started) {
      const state = this.documentStates.get(input.documentKey);
      if (state) {
        state.audioTriggered = true;
      }
    }

    return {
      documentKey: input.documentKey,
      visual,
      audio,
    };
  }

  async executeAudioOnly(input: {
    detection: DetectionResult;
    action: 'block_page' | 'go_back';
    documentKey: string;
  }): Promise<AudioPlaybackStatus> {
    const settings = await settingsRepository.getSettings();
    const interventionSettings = settings.intervention;

    const existing = this.documentStates.get(input.documentKey);
    const isDuplicateEvent =
      existing?.lastDetectionId === input.detection.detectionId;

    this.recordDocumentState(input.documentKey, {
      lastDetectionId: input.detection.detectionId,
      intervenedAt: Date.now(),
      audioTriggered: existing?.audioTriggered ?? false,
    });

    if (isDuplicateEvent || existing?.audioTriggered) {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled:
          interventionSettings.soundEnabled &&
          interventionSettings.soundType !== 'none',
        soundType: interventionSettings.soundType,
        reason: 'duplicate_suppressed',
      };
    }

    const audio = await this.triggerAudioSafe(interventionSettings);
    if (audio.started) {
      const state = this.documentStates.get(input.documentKey);
      if (state) {
        state.audioTriggered = true;
      }
    }

    return audio;
  }

  async getVisualReminder(): Promise<VisualReminderPayload> {
    const settings = await settingsRepository.getSettings();
    return this.resolveVisualSafe(settings.intervention);
  }

  async playManualOrPreviewSound(
    options: PlaySoundOptions = {}
  ): Promise<AudioPlaybackStatus> {
    const settings = await settingsRepository.getSettings();
    return soundAlertService.playAlert(settings.intervention, {
      ...options,
      bypassCooldown: options.bypassCooldown ?? true,
    });
  }

  async stopSound(): Promise<void> {
    await soundAlertService.stopAlert();
  }

  clearDocument(documentKey: string): void {
    this.documentStates.delete(documentKey);
  }

  private async resolveVisualSafe(
    interventionSettings: InterventionSettings
  ): Promise<VisualReminderPayload> {
    try {
      return await visualReminderService.resolveVisualReminder(interventionSettings);
    } catch {
      return this.createEmptyVisualPayload(interventionSettings);
    }
  }

  private async triggerAudioSafe(
    interventionSettings: InterventionSettings
  ): Promise<AudioPlaybackStatus> {
    try {
      return await soundAlertService.playAlert(interventionSettings);
    } catch {
      return {
        started: false,
        playing: false,
        blockedByAutoplay: false,
        soundEnabled:
          interventionSettings.soundEnabled &&
          interventionSettings.soundType !== 'none',
        soundType: interventionSettings.soundType,
        reason: 'audio_error',
      };
    }
  }

  private createEmptyVisualPayload(
    interventionSettings: InterventionSettings
  ): VisualReminderPayload {
    return {
      enabled: false,
      type: interventionSettings.visualReminderType,
      image: null,
      ayah: null,
      imageMissingOrInvalid: false,
      ayahMissing: false,
    };
  }

  private recordDocumentState(
    documentKey: string,
    state: DocumentInterventionState
  ): void {
    if (this.documentStates.size >= LIMITS.MAX_PROTECTED_DOCUMENTS_CACHE) {
      const oldestKey = this.documentStates.keys().next().value;
      if (oldestKey !== undefined) {
        this.documentStates.delete(oldestKey);
      }
    }
    this.documentStates.set(documentKey, state);
  }
}

export const interventionController = new InterventionController();
