import type { InterventionSettings } from '../../shared/types';
import type { VisualReminderPayload } from '../intervention-types';
import { resolveImageReminder } from './image-reminder';
import { resolveQuranReminder } from './quran-reminder';

export class VisualReminderService {
  async resolveVisualReminder(
    settings: InterventionSettings
  ): Promise<VisualReminderPayload> {
    if (!settings.visualReminderEnabled || settings.visualReminderType === 'none') {
      return {
        enabled: false,
        type: 'none',
        image: null,
        ayah: null,
        imageMissingOrInvalid: false,
        ayahMissing: false,
      };
    }

    const needsImage =
      settings.visualReminderType === 'image' ||
      settings.visualReminderType === 'image_and_quran';
    const needsQuran =
      settings.visualReminderType === 'quran' ||
      settings.visualReminderType === 'image_and_quran';

    const [imageResult, quranResult] = await Promise.all([
      needsImage
        ? resolveImageReminder(settings.selectedImageId)
        : Promise.resolve({ payload: null, missingOrInvalid: false }),
      needsQuran
        ? resolveQuranReminder(settings.selectedAyahId)
        : Promise.resolve({ payload: null, missing: false }),
    ]);

    return {
      enabled: true,
      type: settings.visualReminderType,
      image: imageResult.payload,
      ayah: quranResult.payload,
      imageMissingOrInvalid: imageResult.missingOrInvalid,
      ayahMissing: quranResult.missing,
    };
  }
}

export const visualReminderService = new VisualReminderService();
