import { logDevWarning } from '../browser/browser-adapter';
import {
  websiteProtectionEngine,
  type WebsiteEvaluationResult,
} from '../engine/website-protection-engine';
import { STORAGE_KEYS } from '../shared/constants';
import type { WebsiteDnrSyncStatus } from '../shared/types';
import { settingsRepository } from '../storage/settings-repository';
import { storageService } from '../storage/storage-service';
import { websiteRepository } from '../storage/website-repository';
import { dnrRuleManager } from './dnr-rule-manager';

/**
 * Coordinates website protection storage initialization, legacy migration,
 * serialized DNR rule reconciliation, and URL access fallback checks.
 */
export class WebsiteProtectionController {
  private syncInFlight: Promise<WebsiteDnrSyncStatus> | null = null;
  private syncPending = false;
  private storageSubscribed = false;

  async initialize(): Promise<WebsiteDnrSyncStatus> {
    this.subscribeToStorageChanges();

    try {
      await websiteRepository.ensureInitialized();
    } catch (error) {
      logDevWarning(
        'Failed to initialize website repository',
        error instanceof Error ? error.message : 'unknown_error'
      );
    }

    return this.reconcileRules();
  }

  subscribeToStorageChanges(): void {
    if (this.storageSubscribed) {
      return;
    }
    this.storageSubscribed = true;

    storageService.subscribe((changes) => {
      if (
        Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.WEBSITE_RULES) ||
        Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.WEBSITE_CATEGORIES) ||
        Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.WEBSITE_WHITELIST) ||
        Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.SETTINGS)
      ) {
        void this.reconcileRules();
      }
    });
  }

  async reconcileRules(): Promise<WebsiteDnrSyncStatus> {
    if (this.syncInFlight) {
      this.syncPending = true;
      return this.syncInFlight;
    }

    this.syncInFlight = (async () => {
      let status = dnrRuleManager.getLastStatus();
      try {
        do {
          this.syncPending = false;
          const [settings, websiteState] = await Promise.all([
            settingsRepository.getSettings(),
            websiteRepository.getAll(),
          ]);

          const { specs, truncatedCount } = websiteProtectionEngine.compileDesiredDnrSpecs({
            websiteProtectionEnabled: settings.websiteProtectionEnabled,
            categories: websiteState.categories,
            domains: websiteState.domains,
            whitelist: websiteState.whitelist,
            maxDynamicRules: Math.max(100, dnrRuleManager.getDynamicRuleLimit()),
          });

          status = await dnrRuleManager.syncSpecs(specs, truncatedCount);
        } while (this.syncPending);
      } catch (error) {
        logDevWarning(
          'Website rule reconciliation failed',
          error instanceof Error ? error.message : 'unknown_error'
        );
      } finally {
        this.syncInFlight = null;
      }

      return status;
    })();

    return this.syncInFlight;
  }

  getDnrStatus(): WebsiteDnrSyncStatus {
    return dnrRuleManager.getLastStatus();
  }

  async evaluateUrlAccess(url: string): Promise<WebsiteEvaluationResult> {
    const [settings, websiteState] = await Promise.all([
      settingsRepository.getSettings(),
      websiteRepository.getAll(),
    ]);

    return websiteProtectionEngine.evaluateUrl({
      url,
      websiteProtectionEnabled: settings.websiteProtectionEnabled,
      categories: websiteState.categories,
      domains: websiteState.domains,
      whitelist: websiteState.whitelist,
    });
  }
}

export const websiteProtectionController = new WebsiteProtectionController();
