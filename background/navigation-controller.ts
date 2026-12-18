import { interventionController } from '../intervention/intervention-controller';
import { logDevWarning, navigateTabBack } from '../browser/browser-adapter';
import { LIMITS } from '../shared/constants';
import type { GoBackResponseData } from '../shared/messages';

interface TabNavigationRecord {
  documentKey: string;
  navigationGeneration?: number;
  timestamp: number;
}

const MAX_TRACKED_TABS = 100;

export class NavigationController {
  private readonly lastGoBackByTab = new Map<number, TabNavigationRecord>();

  async handleGoBackRequest(
    tabId: number | undefined,
    documentKey: string,
    navigationGeneration?: number
  ): Promise<GoBackResponseData> {
    if (typeof tabId !== 'number') {
      return {
        navigated: false,
        fallbackAction: 'block_page',
        reason: 'missing_tab_id',
      };
    }

    const now = Date.now();
    const previous = this.lastGoBackByTab.get(tabId);
    const sameGeneration =
      previous?.navigationGeneration === undefined ||
      navigationGeneration === undefined ||
      previous.navigationGeneration === navigationGeneration;
    if (
      previous &&
      previous.documentKey === documentKey &&
      sameGeneration &&
      now - previous.timestamp < LIMITS.GO_BACK_COOLDOWN_MS
    ) {
      return {
        navigated: false,
        fallbackAction: 'block_page',
        reason: 'navigation_loop_prevented',
      };
    }

    this.recordAttempt(tabId, { documentKey, navigationGeneration, timestamp: now });

    await interventionController.stopSound();

    const navResult = await navigateTabBack(tabId);
    if (!navResult.success) {
      logDevWarning('Tab back navigation unavailable', navResult.reason);
      return {
        navigated: false,
        fallbackAction: 'block_page',
        reason: navResult.reason,
      };
    }

    return {
      navigated: true,
      fallbackAction: 'none',
      reason: navResult.reason,
    };
  }

  clearTab(tabId: number): void {
    this.lastGoBackByTab.delete(tabId);
  }

  private recordAttempt(tabId: number, record: TabNavigationRecord): void {
    if (this.lastGoBackByTab.size >= MAX_TRACKED_TABS) {
      const oldest = this.lastGoBackByTab.keys().next().value;
      if (oldest !== undefined) {
        this.lastGoBackByTab.delete(oldest);
      }
    }
    this.lastGoBackByTab.set(tabId, record);
  }
}

export const navigationController = new NavigationController();
