import { mediaRepository } from '../../storage/media-repository';
import type { ImageReminderPayload } from '../intervention-types';

export interface ResolvedImageReminder {
  payload: ImageReminderPayload | null;
  missingOrInvalid: boolean;
}

export async function resolveImageReminder(
  selectedImageId?: string
): Promise<ResolvedImageReminder> {
  if (!selectedImageId) {
    return { payload: null, missingOrInvalid: true };
  }

  const loaded = await mediaRepository.getImageAsDataUrl(selectedImageId);
  if (!loaded) {
    return { payload: null, missingOrInvalid: true };
  }

  return {
    payload: {
      assetId: loaded.asset.id,
      name: loaded.asset.name,
      mimeType: loaded.asset.mimeType,
      dataUrl: loaded.dataUrl,
    },
    missingOrInvalid: false,
  };
}
