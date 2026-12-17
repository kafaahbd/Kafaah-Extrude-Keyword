import {
  validateQuranAyahInput,
  validateStoredQuranAyah,
} from '../intervention/intervention-validator';
import { INTERVENTION_LIMITS, STORAGE_KEYS } from '../shared/constants';
import type { QuranAyah } from '../shared/types';
import { storageService } from './storage-service';

export interface AyahMutationResult {
  ok: boolean;
  ayahs: QuranAyah[];
  ayah?: QuranAyah;
  error?: string;
}

export interface SaveAyahInput {
  arabicText: string;
  bengaliTranslation: string;
  surahName: string;
  surahNumber: number;
  ayahNumber: number;
  reference?: string;
}

function generateAyahId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ayah_${crypto.randomUUID()}`;
  }
  return `ayah_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function validateQuranAyahList(raw: unknown): QuranAyah[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const valid: QuranAyah[] = [];
  const seenIds = new Set<string>();

  for (const item of raw) {
    if (valid.length >= INTERVENTION_LIMITS.MAX_AYAHS) {
      break;
    }

    const ayah = validateStoredQuranAyah(item);
    if (!ayah || seenIds.has(ayah.id)) {
      continue;
    }

    seenIds.add(ayah.id);
    valid.push(ayah);
  }

  return valid;
}

/**
 * Local repository for user-provided Quran Ayah reminders.
 * Starts empty by design and never alters religious Arabic or Bengali text.
 */
class AyahRepository {
  async getAll(): Promise<QuranAyah[]> {
    const raw = await storageService.get<unknown>(STORAGE_KEYS.AYAHS, []);
    return validateQuranAyahList(raw);
  }

  async ensureInitialized(): Promise<QuranAyah[]> {
    const existing = await storageService.get<unknown>(STORAGE_KEYS.AYAHS, null);
    if (existing === null) {
      await storageService.set<QuranAyah[]>(STORAGE_KEYS.AYAHS, []);
      return [];
    }
    return validateQuranAyahList(existing);
  }

  async getById(id: string): Promise<QuranAyah | null> {
    if (!id) {
      return null;
    }
    const all = await this.getAll();
    return all.find((item) => item.id === id) ?? null;
  }

  async add(input: SaveAyahInput): Promise<AyahMutationResult> {
    const validation = validateQuranAyahInput(input);
    const current = await this.getAll();

    if (!validation.ok) {
      return { ok: false, ayahs: current, error: validation.error };
    }

    if (current.length >= INTERVENTION_LIMITS.MAX_AYAHS) {
      return {
        ok: false,
        ayahs: current,
        error: `Maximum limit of ${INTERVENTION_LIMITS.MAX_AYAHS} saved Ayahs reached.`,
      };
    }

    const now = Date.now();
    const created: QuranAyah = {
      id: generateAyahId(),
      // Exact preservation of user-entered Arabic and Bengali text.
      arabicText: input.arabicText,
      bengaliTranslation: input.bengaliTranslation,
      surahName: input.surahName.trim(),
      surahNumber: input.surahNumber,
      ayahNumber: input.ayahNumber,
      reference:
        input.reference && input.reference.trim().length > 0
          ? input.reference.trim()
          : undefined,
      createdAt: now,
      updatedAt: now,
    };

    const next = [created, ...current];
    const saved = await storageService.set(STORAGE_KEYS.AYAHS, next);
    if (!saved) {
      return {
        ok: false,
        ayahs: current,
        error: 'Unable to save Ayah to local browser storage.',
      };
    }

    return { ok: true, ayahs: next, ayah: created };
  }

  async update(id: string, input: SaveAyahInput): Promise<AyahMutationResult> {
    const current = await this.getAll();
    const index = current.findIndex((item) => item.id === id);

    if (index === -1) {
      return { ok: false, ayahs: current, error: 'Ayah record not found.' };
    }

    const validation = validateQuranAyahInput(input);
    if (!validation.ok) {
      return { ok: false, ayahs: current, error: validation.error };
    }

    const existing = current[index]!;
    const updated: QuranAyah = {
      ...existing,
      arabicText: input.arabicText,
      bengaliTranslation: input.bengaliTranslation,
      surahName: input.surahName.trim(),
      surahNumber: input.surahNumber,
      ayahNumber: input.ayahNumber,
      reference:
        input.reference && input.reference.trim().length > 0
          ? input.reference.trim()
          : undefined,
      updatedAt: Date.now(),
    };

    const next = [...current];
    next[index] = updated;

    const saved = await storageService.set(STORAGE_KEYS.AYAHS, next);
    if (!saved) {
      return {
        ok: false,
        ayahs: current,
        error: 'Unable to update Ayah in local browser storage.',
      };
    }

    return { ok: true, ayahs: next, ayah: updated };
  }

  async remove(id: string): Promise<AyahMutationResult> {
    const current = await this.getAll();
    const next = current.filter((item) => item.id !== id);
    if (next.length === current.length) {
      return { ok: false, ayahs: current, error: 'Ayah record not found.' };
    }

    const saved = await storageService.set(STORAGE_KEYS.AYAHS, next);
    if (!saved) {
      return {
        ok: false,
        ayahs: current,
        error: 'Unable to remove Ayah from local browser storage.',
      };
    }

    return { ok: true, ayahs: next };
  }

  async clearAll(): Promise<boolean> {
    return storageService.set(STORAGE_KEYS.AYAHS, []);
  }
}

export const ayahRepository = new AyahRepository();
