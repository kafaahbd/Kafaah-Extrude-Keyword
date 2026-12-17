import type {
  ForegroundLockInvalidationReason,
  PendingProtectionActionType,
} from '../shared/types';

export function formatDelayMinutesLabel(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = minutes / 60;
  if (Number.isInteger(hours)) {
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  const wholeHours = Math.floor(hours);
  const remMins = minutes % 60;
  return `${wholeHours}h ${remMins}m`;
}

export function formatRemainingDurationMs(diffMs: number): string {
  const clamped = Math.max(0, diffMs);
  if (clamped === 0) {
    return '0s';
  }
  const totalSeconds = Math.ceil(clamped / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

export function formatRemainingTime(dueAt: number, now = Date.now()): string {
  const diffMs = Math.max(0, dueAt - now);
  if (diffMs === 0) {
    return 'Applying...';
  }
  return formatRemainingDurationMs(diffMs);
}

export function formatInvalidationReason(
  reason?: ForegroundLockInvalidationReason
): string {
  switch (reason) {
    case 'tab_switched':
      return 'Another tab became active before the countdown completed.';
    case 'window_unfocused':
      return 'The browser window lost focus or was minimized.';
    case 'page_hidden':
      return 'The protection lock page became hidden.';
    case 'window_blurred':
      return 'Focus moved away from the protection lock window.';
    case 'tab_closed':
      return 'The protection lock tab was closed.';
    case 'tab_navigated':
      return 'The tab navigated away from the protection lock page.';
    case 'heartbeat_stale':
      return 'Continuous foreground activity stopped or the system was suspended.';
    case 'browser_startup':
      return 'The browser or extension restarted, invalidating the previous attempt.';
    case 'session_invalidated':
      return 'The browser session changed while the attempt was active.';
    case 'page_unloaded':
      return 'The protection lock page was reloaded or closed.';
    case 'clock_anomaly':
      return 'A system clock jump or timing anomaly interrupted verification.';
    default:
      return 'Uninterrupted foreground verification was interrupted.';
  }
}

export function formatActionTypeLabel(type: PendingProtectionActionType): string {
  switch (type) {
    case 'disable_protection':
      return 'Disable master protection';
    case 'remove_custom_keyword':
      return 'Remove custom keyword';
    case 'disable_custom_keyword':
      return 'Pause custom keyword';
    case 'weaken_custom_keyword':
      return 'Update custom keyword';
    case 'change_delay_policy':
      return 'Reduce protection delay policy';
    default:
      return 'Pending protection change';
  }
}
