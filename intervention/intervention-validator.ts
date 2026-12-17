import {
  DEFAULT_INTERVENTION_SETTINGS,
  INTERVENTION_LIMITS,
  MEDIA_LIMITS,
} from '../shared/constants';
import type {
  InterventionSettings,
  QuranAyah,
  SoundAlertType,
  VisualReminderType,
} from '../shared/types';

const VALID_VISUAL_TYPES: readonly VisualReminderType[] = [
  'none',
  'image',
  'quran',
  'image_and_quran',
];

const VALID_SOUND_TYPES: readonly SoundAlertType[] = [
  'none',
  'beep',
  'siren',
  'custom',
];

export interface MediaValidationResult {
  valid: boolean;
  normalizedMimeType: string;
  error?: string;
}

export function isValidVisualReminderType(value: unknown): value is VisualReminderType {
  return (
    typeof value === 'string' &&
    (VALID_VISUAL_TYPES as readonly string[]).includes(value)
  );
}

export function isValidSoundAlertType(value: unknown): value is SoundAlertType {
  return (
    typeof value === 'string' &&
    (VALID_SOUND_TYPES as readonly string[]).includes(value)
  );
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

export function validateInterventionSettings(raw: unknown): InterventionSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_INTERVENTION_SETTINGS };
  }

  const record = raw as Record<string, unknown>;

  const visualReminderType = isValidVisualReminderType(record.visualReminderType)
    ? record.visualReminderType
    : DEFAULT_INTERVENTION_SETTINGS.visualReminderType;

  const soundType = isValidSoundAlertType(record.soundType)
    ? record.soundType
    : DEFAULT_INTERVENTION_SETTINGS.soundType;

  return {
    visualReminderEnabled:
      typeof record.visualReminderEnabled === 'boolean'
        ? record.visualReminderEnabled
        : DEFAULT_INTERVENTION_SETTINGS.visualReminderEnabled,
    visualReminderType,
    selectedImageId:
      typeof record.selectedImageId === 'string' && record.selectedImageId.trim().length > 0
        ? record.selectedImageId.trim()
        : undefined,
    selectedAyahId:
      typeof record.selectedAyahId === 'string' && record.selectedAyahId.trim().length > 0
        ? record.selectedAyahId.trim()
        : undefined,
    soundEnabled:
      typeof record.soundEnabled === 'boolean'
        ? record.soundEnabled
        : DEFAULT_INTERVENTION_SETTINGS.soundEnabled,
    soundType,
    selectedAudioId:
      typeof record.selectedAudioId === 'string' && record.selectedAudioId.trim().length > 0
        ? record.selectedAudioId.trim()
        : undefined,
    soundVolume: clampNumber(
      record.soundVolume,
      INTERVENTION_LIMITS.MIN_VOLUME,
      INTERVENTION_LIMITS.MAX_VOLUME,
      DEFAULT_INTERVENTION_SETTINGS.soundVolume
    ),
    soundDuration: Math.round(
      clampNumber(
        record.soundDuration,
        INTERVENTION_LIMITS.MIN_DURATION_SECONDS,
        INTERVENTION_LIMITS.MAX_DURATION_SECONDS,
        DEFAULT_INTERVENTION_SETTINGS.soundDuration
      )
    ),
    cooldownSeconds: Math.round(
      clampNumber(
        record.cooldownSeconds,
        INTERVENTION_LIMITS.MIN_COOLDOWN_SECONDS,
        INTERVENTION_LIMITS.MAX_COOLDOWN_SECONDS,
        DEFAULT_INTERVENTION_SETTINGS.cooldownSeconds
      )
    ),
  };
}

/**
 * Inspects file MIME type, size, and binary magic bytes for uploaded reminder images.
 * Rejects SVG/HTML/executable payloads disguised as raster images.
 */
export async function validateImageFile(file: File): Promise<MediaValidationResult> {
  if (!file) {
    return { valid: false, normalizedMimeType: '', error: 'No image file provided.' };
  }

  if (file.size <= 0) {
    return { valid: false, normalizedMimeType: '', error: 'Selected image file is empty.' };
  }

  if (file.size > MEDIA_LIMITS.MAX_IMAGE_BYTES) {
    const maxMb = Math.round(MEDIA_LIMITS.MAX_IMAGE_BYTES / (1024 * 1024));
    return {
      valid: false,
      normalizedMimeType: '',
      error: `Image size exceeds the ${maxMb} MB limit.`,
    };
  }

  const declaredMime = file.type.toLowerCase();
  if (!(MEDIA_LIMITS.ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(declaredMime)) {
    return {
      valid: false,
      normalizedMimeType: '',
      error: 'Unsupported image format. Use PNG, JPEG, or WebP.',
    };
  }

  const headerBytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const detectedMime = detectImageMimeFromBytes(headerBytes);

  if (!detectedMime || detectedMime !== declaredMime) {
    return {
      valid: false,
      normalizedMimeType: '',
      error: 'Image file header does not match a valid PNG, JPEG, or WebP file.',
    };
  }

  return {
    valid: true,
    normalizedMimeType: detectedMime,
  };
}

function detectImageMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 12) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Validates custom uploaded alert audio files (WAV, MP3, OGG) via MIME, size, and magic header.
 */
export async function validateAudioFile(file: File): Promise<MediaValidationResult> {
  if (!file) {
    return { valid: false, normalizedMimeType: '', error: 'No audio file provided.' };
  }

  if (file.size <= 0) {
    return { valid: false, normalizedMimeType: '', error: 'Selected audio file is empty.' };
  }

  if (file.size > MEDIA_LIMITS.MAX_AUDIO_BYTES) {
    const maxMb = Math.round(MEDIA_LIMITS.MAX_AUDIO_BYTES / (1024 * 1024));
    return {
      valid: false,
      normalizedMimeType: '',
      error: `Audio size exceeds the ${maxMb} MB limit.`,
    };
  }

  const declaredMime = file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const hasAllowedMime = (
    MEDIA_LIMITS.ALLOWED_AUDIO_MIME_TYPES as readonly string[]
  ).includes(declaredMime);
  const hasAllowedExt = ext === 'wav' || ext === 'mp3' || ext === 'ogg';

  if (!hasAllowedMime && !hasAllowedExt) {
    return {
      valid: false,
      normalizedMimeType: '',
      error: 'Unsupported audio format. Use WAV, MP3, or OGG.',
    };
  }

  const headerBytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const detectedMime = detectAudioMimeFromBytes(headerBytes);

  if (!detectedMime) {
    return {
      valid: false,
      normalizedMimeType: '',
      error: 'Audio file header does not match a valid WAV, MP3, or OGG file.',
    };
  }

  return {
    valid: true,
    normalizedMimeType: detectedMime,
  };
}

function detectAudioMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 12) {
    return null;
  }

  // WAV: "RIFF" .... "WAVE"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return 'audio/wav';
  }

  // OGG: "OggS"
  if (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return 'audio/ogg';
  }

  // MP3: "ID3" tag or MPEG frame sync (FF FB / FF F3 / FF F2 / FF FA)
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }

  return null;
}

/**
 * Validates a Quran Ayah record without silently altering religious Arabic or Bengali text.
 */
export function validateQuranAyahInput(input: {
  arabicText: string;
  bengaliTranslation: string;
  surahName: string;
  surahNumber: number;
  ayahNumber: number;
  reference?: string;
}): { ok: boolean; error?: string } {
  if (typeof input.arabicText !== 'string' || input.arabicText.trim().length === 0) {
    return { ok: false, error: 'Arabic Ayah text is required.' };
  }

  if (input.arabicText.length > INTERVENTION_LIMITS.MAX_AYAH_TEXT_LENGTH) {
    return {
      ok: false,
      error: `Arabic text must be ${INTERVENTION_LIMITS.MAX_AYAH_TEXT_LENGTH} characters or fewer.`,
    };
  }

  if (
    typeof input.bengaliTranslation !== 'string' ||
    input.bengaliTranslation.trim().length === 0
  ) {
    return { ok: false, error: 'Bengali translation is required.' };
  }

  if (input.bengaliTranslation.length > INTERVENTION_LIMITS.MAX_AYAH_TEXT_LENGTH) {
    return {
      ok: false,
      error: `Bengali translation must be ${INTERVENTION_LIMITS.MAX_AYAH_TEXT_LENGTH} characters or fewer.`,
    };
  }

  if (typeof input.surahName !== 'string' || input.surahName.trim().length === 0) {
    return { ok: false, error: 'Surah name is required.' };
  }

  if (input.surahName.trim().length > INTERVENTION_LIMITS.MAX_SURAH_NAME_LENGTH) {
    return {
      ok: false,
      error: `Surah name must be ${INTERVENTION_LIMITS.MAX_SURAH_NAME_LENGTH} characters or fewer.`,
    };
  }

  if (!Number.isInteger(input.surahNumber) || input.surahNumber < 1 || input.surahNumber > 114) {
    return { ok: false, error: 'Surah number must be a whole number between 1 and 114.' };
  }

  if (!Number.isInteger(input.ayahNumber) || input.ayahNumber < 1 || input.ayahNumber > 286) {
    return { ok: false, error: 'Ayah number must be a valid positive verse number.' };
  }

  if (
    input.reference !== undefined &&
    input.reference.length > INTERVENTION_LIMITS.MAX_REFERENCE_LENGTH
  ) {
    return {
      ok: false,
      error: `Reference must be ${INTERVENTION_LIMITS.MAX_REFERENCE_LENGTH} characters or fewer.`,
    };
  }

  return { ok: true };
}

export function validateStoredQuranAyah(raw: unknown): QuranAyah | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const record = raw as Record<string, unknown>;
  if (
    typeof record.id !== 'string' ||
    !record.id.trim() ||
    typeof record.arabicText !== 'string' ||
    typeof record.bengaliTranslation !== 'string' ||
    typeof record.surahName !== 'string' ||
    typeof record.surahNumber !== 'number' ||
    typeof record.ayahNumber !== 'number'
  ) {
    return null;
  }

  const check = validateQuranAyahInput({
    arabicText: record.arabicText,
    bengaliTranslation: record.bengaliTranslation,
    surahName: record.surahName,
    surahNumber: record.surahNumber,
    ayahNumber: record.ayahNumber,
    reference: typeof record.reference === 'string' ? record.reference : undefined,
  });

  if (!check.ok) {
    return null;
  }

  const now = Date.now();
  return {
    id: record.id.trim(),
    // Preserve exact user-entered Arabic and Bengali text without normalization/alteration.
    arabicText: record.arabicText,
    bengaliTranslation: record.bengaliTranslation,
    surahName: record.surahName.trim(),
    surahNumber: record.surahNumber,
    ayahNumber: record.ayahNumber,
    reference:
      typeof record.reference === 'string' && record.reference.trim().length > 0
        ? record.reference.trim()
        : undefined,
    createdAt:
      typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
        ? record.createdAt
        : now,
    updatedAt:
      typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : now,
  };
}
