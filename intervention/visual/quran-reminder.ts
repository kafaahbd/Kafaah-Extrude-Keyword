import { ayahRepository } from '../../storage/ayah-repository';
import type { QuranReminderPayload } from '../intervention-types';

export interface ResolvedQuranReminder {
  payload: QuranReminderPayload | null;
  missing: boolean;
}

export async function resolveQuranReminder(
  selectedAyahId?: string
): Promise<ResolvedQuranReminder> {
  if (!selectedAyahId) {
    return { payload: null, missing: true };
  }

  const ayah = await ayahRepository.getById(selectedAyahId);
  if (!ayah) {
    return { payload: null, missing: true };
  }

  return {
    payload: { ayah },
    missing: false,
  };
}
