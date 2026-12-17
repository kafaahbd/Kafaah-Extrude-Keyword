import { browser } from 'wxt/browser';
import { isExtensionContextValid, logDevWarning } from '../browser/browser-adapter';
import { PROTECTION_LOCK_LIMITS } from '../shared/constants';
import type { PendingProtectionAction } from '../shared/types';
import type {
  AlarmCreateOptions,
  AlarmSchedulerAdapter,
  ScheduledAlarmInfo,
} from './protection-lock-types';

interface BrowserAlarmsLike {
  getAll?: () => Promise<Array<{ name: string; scheduledTime?: number }>>;
  create?: (name: string, info: AlarmCreateOptions) => Promise<void> | void;
  clear?: (name: string) => Promise<boolean> | boolean;
}

function getBrowserAlarmsApi(): BrowserAlarmsLike | null {
  try {
    const fromWxt = (browser as unknown as { alarms?: BrowserAlarmsLike })?.alarms;
    if (fromWxt && typeof fromWxt.create === 'function') {
      return fromWxt;
    }
    const g = globalThis as unknown as {
      browser?: { alarms?: BrowserAlarmsLike };
      chrome?: { alarms?: BrowserAlarmsLike };
    };
    const fromGlobal = g.browser?.alarms ?? g.chrome?.alarms;
    if (fromGlobal && typeof fromGlobal.create === 'function') {
      return fromGlobal;
    }
  } catch {
    return null;
  }
  return null;
}

const DEFAULT_ALARM_ADAPTER: AlarmSchedulerAdapter = {
  isSupported(): boolean {
    return isExtensionContextValid() && getBrowserAlarmsApi() !== null;
  },
  async getAll(): Promise<ScheduledAlarmInfo[]> {
    const api = getBrowserAlarmsApi();
    if (!api || typeof api.getAll !== 'function') {
      return [];
    }
    const list = await api.getAll();
    if (!Array.isArray(list)) {
      return [];
    }
    return list
      .filter((item) => typeof item?.name === 'string')
      .map((item) => ({
        name: item.name,
        scheduledTime:
          typeof item.scheduledTime === 'number' ? item.scheduledTime : 0,
      }));
  },
  async create(name: string, options: AlarmCreateOptions): Promise<void> {
    const api = getBrowserAlarmsApi();
    if (!api || typeof api.create !== 'function') {
      return;
    }
    await api.create(name, options);
  },
  async clear(name: string): Promise<boolean> {
    const api = getBrowserAlarmsApi();
    if (!api || typeof api.clear !== 'function') {
      return false;
    }
    const cleared = await api.clear(name);
    return Boolean(cleared);
  },
};

export function getAlarmNameForAction(actionId: string): string {
  return `${PROTECTION_LOCK_LIMITS.ALARM_PREFIX}${actionId}`;
}

export function isProtectionLockAlarm(alarmName: string): boolean {
  return alarmName.startsWith(PROTECTION_LOCK_LIMITS.ALARM_PREFIX);
}

export function extractActionIdFromAlarmName(alarmName: string): string | null {
  if (!isProtectionLockAlarm(alarmName)) {
    return null;
  }
  if (alarmName === PROTECTION_LOCK_LIMITS.RECONCILE_ALARM_NAME) {
    return null;
  }
  const id = alarmName.slice(PROTECTION_LOCK_LIMITS.ALARM_PREFIX.length);
  return id || null;
}

/**
 * Coordinates cross-browser WebExtensions alarms strictly namespaced to Kafaah Web Parenting.
 * Persisted `dueAt` timestamps remain authoritative; alarms serve only as wake-up triggers.
 */
export class ProtectionLockScheduler {
  private adapter: AlarmSchedulerAdapter;

  constructor(adapter: AlarmSchedulerAdapter = DEFAULT_ALARM_ADAPTER) {
    this.adapter = adapter;
  }

  setAdapter(adapter: AlarmSchedulerAdapter): void {
    this.adapter = adapter;
  }

  isSupported(): boolean {
    return this.adapter.isSupported();
  }

  async scheduleActionAlarm(
    action: PendingProtectionAction,
    now = Date.now()
  ): Promise<boolean> {
    if (action.status !== 'pending' || !this.adapter.isSupported()) {
      return false;
    }

    const alarmName = getAlarmNameForAction(action.id);
    const targetWhen = Math.max(
      action.dueAt,
      now + PROTECTION_LOCK_LIMITS.MIN_ALARM_LEAD_MS
    );

    try {
      await this.adapter.create(alarmName, { when: targetWhen });
      return true;
    } catch (error) {
      logDevWarning(
        'Failed to schedule protection lock alarm',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return false;
    }
  }

  async clearActionAlarm(actionId: string): Promise<boolean> {
    if (!this.adapter.isSupported()) {
      return false;
    }

    try {
      return await this.adapter.clear(getAlarmNameForAction(actionId));
    } catch {
      return false;
    }
  }

  /**
   * Recreates any missing Kafaah protection-lock alarms for active pending actions
   * (e.g., on Firefox startup where session alarms do not persist) and cleans up
   * stale Kafaah alarms without ever touching unrelated extension alarms.
   */
  async syncAlarms(
    pendingActions: PendingProtectionAction[],
    now = Date.now()
  ): Promise<{ recreated: number; clearedOrphans: number }> {
    if (!this.adapter.isSupported()) {
      return { recreated: 0, clearedOrphans: 0 };
    }

    const activePending = pendingActions.filter((a) => a.status === 'pending');
    const desiredNames = new Map<string, PendingProtectionAction>();
    for (const action of activePending) {
      desiredNames.set(getAlarmNameForAction(action.id), action);
    }

    let existingAlarms: ScheduledAlarmInfo[] = [];
    try {
      existingAlarms = await this.adapter.getAll();
    } catch {
      existingAlarms = [];
    }

    const existingNames = new Set<string>();
    let clearedOrphans = 0;

    for (const alarm of existingAlarms) {
      if (!isProtectionLockAlarm(alarm.name)) {
        // Never touch alarms belonging to unrelated extension subsystems.
        continue;
      }
      if (alarm.name === PROTECTION_LOCK_LIMITS.RECONCILE_ALARM_NAME) {
        existingNames.add(alarm.name);
        continue;
      }
      if (!desiredNames.has(alarm.name)) {
        const cleared = await this.clearByName(alarm.name);
        if (cleared) {
          clearedOrphans += 1;
        }
        continue;
      }
      existingNames.add(alarm.name);
    }

    let recreated = 0;
    for (const [alarmName, action] of desiredNames.entries()) {
      if (!existingNames.has(alarmName)) {
        const created = await this.scheduleActionAlarm(action, now);
        if (created) {
          recreated += 1;
        }
      }
    }

    return { recreated, clearedOrphans };
  }

  private async clearByName(name: string): Promise<boolean> {
    if (!isProtectionLockAlarm(name)) {
      return false;
    }
    try {
      return await this.adapter.clear(name);
    } catch {
      return false;
    }
  }
}

export const protectionLockScheduler = new ProtectionLockScheduler();
