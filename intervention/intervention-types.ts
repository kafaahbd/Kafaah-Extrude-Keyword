import type { QuranAyah, SoundAlertType, VisualReminderType } from '../shared/types';

export interface ImageReminderPayload {
  assetId: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

export interface QuranReminderPayload {
  ayah: QuranAyah;
}

export interface VisualReminderPayload {
  enabled: boolean;
  type: VisualReminderType;
  image: ImageReminderPayload | null;
  ayah: QuranReminderPayload | null;
  imageMissingOrInvalid: boolean;
  ayahMissing: boolean;
}

export interface AudioPlaybackStatus {
  started: boolean;
  playing: boolean;
  blockedByAutoplay: boolean;
  soundEnabled: boolean;
  soundType: SoundAlertType;
  reason: string;
}

export interface InterventionExecutionResult {
  documentKey: string;
  visual: VisualReminderPayload;
  audio: AudioPlaybackStatus;
}
