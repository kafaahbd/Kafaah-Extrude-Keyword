import { logDevWarning } from '../browser/browser-adapter';
import { pendingActionRepository } from '../protection-lock/pending-action-repository';
import type { ProtectionStateResponseData } from '../shared/messages';
import type { DetectionResult } from '../shared/types';
import { ayahRepository } from '../storage/ayah-repository';
import { keywordRepository } from '../storage/keyword-repository';
import { settingsRepository } from '../storage/settings-repository';

export class DetectionController {
  async initializeStorage(): Promise<void> {
    try {
      await Promise.all([
        settingsRepository.ensureInitialized(),
        keywordRepository.ensureInitialized(),
        ayahRepository.ensureInitialized(),
        pendingActionRepository.ensureInitialized(),
      ]);
    } catch (error) {
      logDevWarning(
        'Failed to initialize extension storage',
        error instanceof Error ? error.message : 'unknown_error'
      );
    }
  }

  async getProtectionState(): Promise<ProtectionStateResponseData> {
    const [settings, keywords] = await Promise.all([
      settingsRepository.getSettings(),
      keywordRepository.getAll(),
    ]);

    return { settings, keywords };
  }

  recordDetectionEvent(detection: DetectionResult): void {
    // Log only non-sensitive metadata in development mode; never log URLs or page contents.
    logDevWarning(
      'Protection triggered',
      `source=${detection.detectionSource}, category=${detection.keywordCategory}, rule=${detection.matchRule}`
    );
  }
}

export const detectionController = new DetectionController();
