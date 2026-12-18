import { normalizeText, tokenizeWords } from '../engine/text-normalizer';
import {
  DEFAULT_PROTECTION_LOCK_SETTINGS,
  FOREGROUND_LOCK_LIMITS,
  PROTECTION_LOCK_LIMITS,
} from '../shared/constants';
import type {
  ForegroundLockAttempt,
  ForegroundLockAttemptStatus,
  ForegroundLockInvalidationReason,
  ForegroundLockLifecycleState,
  KeywordEntry,
  PendingDelayPolicyPatch,
  PendingKeywordPatch,
  PendingProtectionAction,
  PendingProtectionActionStatus,
  PendingProtectionActionType,
  ProtectionLockSettings,
} from '../shared/types';
import type { StoredForegroundLockState } from './protection-lock-types';

const VALID_ACTION_TYPES = new Set<PendingProtectionActionType>([
  'disable_protection',
  'remove_custom_keyword',
  'disable_custom_keyword',
  'weaken_custom_keyword',
  'change_delay_policy',
]);

const VALID_STATUSES = new Set<PendingProtectionActionStatus>([
  'pending',
  'completed',
  'cancelled',
]);

export function clampDelayMinutes(raw: unknown, maxLimit?: number): number {
  const effectiveMax =
    typeof maxLimit === 'number' && Number.isFinite(maxLimit)
      ? Math.max(
          PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES,
          Math.min(PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES, Math.round(maxLimit))
        )
      : PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES;

  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return Math.min(
      PROTECTION_LOCK_LIMITS.DEFAULT_DEACTIVATION_DELAY_MINUTES,
      effectiveMax
    );
  }

  return Math.max(
    PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES,
    Math.min(effectiveMax, Math.round(raw))
  );
}

export function validateProtectionLockSettings(
  raw: unknown
): ProtectionLockSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PROTECTION_LOCK_SETTINGS };
  }

  const record = raw as Record<string, unknown>;
  const maxDelayMinutes = clampDelayMinutes(
    record.maxDelayMinutes ?? DEFAULT_PROTECTION_LOCK_SETTINGS.maxDelayMinutes,
    PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES
  );

  const deactivationDelayMinutes = clampDelayMinutes(
    record.deactivationDelayMinutes ??
      DEFAULT_PROTECTION_LOCK_SETTINGS.deactivationDelayMinutes,
    maxDelayMinutes
  );

  const keywordRemovalDelayMinutes = clampDelayMinutes(
    record.keywordRemovalDelayMinutes ??
      DEFAULT_PROTECTION_LOCK_SETTINGS.keywordRemovalDelayMinutes,
    maxDelayMinutes
  );

  return {
    enabled:
      typeof record.enabled === 'boolean'
        ? record.enabled
        : DEFAULT_PROTECTION_LOCK_SETTINGS.enabled,
    deactivationDelayMinutes,
    keywordRemovalDelayMinutes,
    maxDelayMinutes,
  };
}

export function validateProposedDelayPolicy(
  proposed: Partial<ProtectionLockSettings>,
  current: ProtectionLockSettings,
  protectionEnabled: boolean
): {
  ok: boolean;
  value?: PendingDelayPolicyPatch;
  error?: string;
} {
  const nextMaxRaw = proposed.maxDelayMinutes ?? current.maxDelayMinutes;
  const nextDeactRaw =
    proposed.deactivationDelayMinutes ?? current.deactivationDelayMinutes;
  const nextKwRaw =
    proposed.keywordRemovalDelayMinutes ?? current.keywordRemovalDelayMinutes;
  const nextEnabled =
    typeof proposed.enabled === 'boolean' ? proposed.enabled : current.enabled;

  if (
    typeof nextMaxRaw !== 'number' ||
    !Number.isFinite(nextMaxRaw) ||
    typeof nextDeactRaw !== 'number' ||
    !Number.isFinite(nextDeactRaw) ||
    typeof nextKwRaw !== 'number' ||
    !Number.isFinite(nextKwRaw)
  ) {
    return { ok: false, error: 'Delay durations must be valid numbers in minutes.' };
  }

  if (
    nextMaxRaw < PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES ||
    nextDeactRaw < PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES ||
    nextKwRaw < PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES
  ) {
    return {
      ok: false,
      error: protectionEnabled
        ? 'Setting a delay to 0 minutes while protection is active is prohibited (minimum 1 minute).'
        : 'Delay durations must be at least 1 minute.',
    };
  }

  if (
    nextMaxRaw > PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES ||
    nextDeactRaw > PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES ||
    nextKwRaw > PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES
  ) {
    return {
      ok: false,
      error: `Delay durations cannot exceed ${PROTECTION_LOCK_LIMITS.MAX_DELAY_MINUTES} minutes (24 hours).`,
    };
  }

  const maxDelayMinutes = Math.round(nextMaxRaw);
  const deactivationDelayMinutes = Math.round(nextDeactRaw);
  const keywordRemovalDelayMinutes = Math.round(nextKwRaw);

  if (deactivationDelayMinutes > maxDelayMinutes || keywordRemovalDelayMinutes > maxDelayMinutes) {
    return {
      ok: false,
      error: 'Deactivation and keyword delays cannot exceed the configured maximum delay.',
    };
  }

  return {
    ok: true,
    value: {
      enabled: nextEnabled,
      deactivationDelayMinutes,
      keywordRemovalDelayMinutes,
      maxDelayMinutes,
    },
  };
}

/**
 * Returns true if the proposed policy weakens or shortens any active protection delay.
 * Increasing delays is allowed immediately; reducing delays or disabling the lock requires delay.
 */
export function isDelayPolicyWeakening(
  current: ProtectionLockSettings,
  proposed: PendingDelayPolicyPatch
): boolean {
  if (current.enabled && !proposed.enabled) {
    return true;
  }
  if (proposed.deactivationDelayMinutes < current.deactivationDelayMinutes) {
    return true;
  }
  if (proposed.keywordRemovalDelayMinutes < current.keywordRemovalDelayMinutes) {
    return true;
  }
  if (proposed.maxDelayMinutes < current.maxDelayMinutes) {
    return true;
  }
  return false;
}

/**
 * Checks if replacing `oldPhrase` with `newPhrase` maintains or broadens coverage
 * (for example, shortening "foo bar baz" -> "foo bar" still matches everything "foo bar baz" caught).
 * Otherwise, changing or narrowing a phrase weakens existing detection coverage and requires delay.
 */
export function isPhraseCoveragePreserved(oldPhrase: string, newPhrase: string): boolean {
  const normOld = normalizeText(oldPhrase);
  const normNew = normalizeText(newPhrase);
  if (!normOld || !normNew) {
    return false;
  }
  if (normOld === normNew) {
    return true;
  }

  const oldTokens = tokenizeWords(normOld).map((t) => t.value);
  const newTokens = tokenizeWords(normNew).map((t) => t.value);

  if (newTokens.length === 0 || newTokens.length > oldTokens.length) {
    return false;
  }

  // Exact contiguous token subsequence check: newTokens must match inside oldTokens.
  for (let i = 0; i <= oldTokens.length - newTokens.length; i += 1) {
    let matches = true;
    for (let j = 0; j < newTokens.length; j += 1) {
      if (oldTokens[i + j] !== newTokens[j]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return true;
    }
  }

  return false;
}

export type KeywordChangeClassification =
  | { kind: 'immediate' }
  | { kind: 'disable'; includesPhraseWeaken: boolean }
  | { kind: 'weaken_phrase' };

export function classifyKeywordPatch(
  existing: KeywordEntry,
  patch: Partial<Pick<KeywordEntry, 'phrase' | 'category' | 'enabled'>>
): KeywordChangeClassification {
  if (!existing.enabled) {
    // Re-enabling or modifying an already-paused custom keyword does not weaken active protection.
    return { kind: 'immediate' };
  }

  const phraseChanged =
    patch.phrase !== undefined &&
    normalizeText(patch.phrase) !== normalizeText(existing.phrase);

  const phraseWeakened =
    phraseChanged && !isPhraseCoveragePreserved(existing.phrase, patch.phrase ?? '');

  if (patch.enabled === false) {
    return { kind: 'disable', includesPhraseWeaken: phraseWeakened };
  }

  if (phraseWeakened) {
    return { kind: 'weaken_phrase' };
  }

  return { kind: 'immediate' };
}

function validateKeywordPatch(raw: unknown): PendingKeywordPatch | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.nextPhrase !== 'string' || !rec.nextPhrase.trim()) {
    return undefined;
  }
  return {
    nextPhrase: rec.nextPhrase.trim(),
    ...(typeof rec.nextCategory === 'string' && rec.nextCategory.trim()
      ? { nextCategory: rec.nextCategory.trim() }
      : {}),
  };
}

function validateDelayPolicyPatch(raw: unknown): PendingDelayPolicyPatch | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const validated = validateProtectionLockSettings(raw);
  return {
    enabled: validated.enabled,
    deactivationDelayMinutes: validated.deactivationDelayMinutes,
    keywordRemovalDelayMinutes: validated.keywordRemovalDelayMinutes,
    maxDelayMinutes: validated.maxDelayMinutes,
  };
}

export function validatePendingProtectionAction(
  raw: unknown
): PendingProtectionAction | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== 'string' || !rec.id.trim()) {
    return null;
  }
  if (
    typeof rec.type !== 'string' ||
    !VALID_ACTION_TYPES.has(rec.type as PendingProtectionActionType)
  ) {
    return null;
  }
  if (
    typeof rec.status !== 'string' ||
    !VALID_STATUSES.has(rec.status as PendingProtectionActionStatus)
  ) {
    return null;
  }
  if (
    typeof rec.createdAt !== 'number' ||
    !Number.isFinite(rec.createdAt) ||
    typeof rec.dueAt !== 'number' ||
    !Number.isFinite(rec.dueAt) ||
    rec.dueAt < rec.createdAt
  ) {
    return null;
  }

  const type = rec.type as PendingProtectionActionType;
  const targetId =
    typeof rec.targetId === 'string' && rec.targetId.trim()
      ? rec.targetId.trim().slice(0, 128)
      : undefined;

  if (
    (type === 'remove_custom_keyword' ||
      type === 'disable_custom_keyword' ||
      type === 'weaken_custom_keyword') &&
    (!targetId || targetId.startsWith('builtin:'))
  ) {
    return null;
  }

  const keywordPatch = validateKeywordPatch(rec.keywordPatch);
  if (type === 'weaken_custom_keyword' && !keywordPatch) {
    return null;
  }

  const delayPolicyPatch = validateDelayPolicyPatch(rec.delayPolicyPatch);
  if (type === 'change_delay_policy' && !delayPolicyPatch) {
    return null;
  }

  return {
    id: rec.id.trim().slice(0, 128),
    type,
    ...(targetId ? { targetId } : {}),
    ...(typeof rec.targetLabel === 'string' && rec.targetLabel.trim()
      ? { targetLabel: rec.targetLabel.trim().slice(0, 200) }
      : {}),
    ...(keywordPatch ? { keywordPatch } : {}),
    ...(delayPolicyPatch ? { delayPolicyPatch } : {}),
    createdAt: rec.createdAt,
    dueAt: rec.dueAt,
    status: rec.status as PendingProtectionActionStatus,
    ...(typeof rec.completedAt === 'number' && Number.isFinite(rec.completedAt)
      ? { completedAt: rec.completedAt }
      : {}),
    ...(typeof rec.cancelledAt === 'number' && Number.isFinite(rec.cancelledAt)
      ? { cancelledAt: rec.cancelledAt }
      : {}),
  };
}

export function validatePendingProtectionActionList(
  raw: unknown
): PendingProtectionAction[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const result: PendingProtectionAction[] = [];
  const seenIds = new Set<string>();
  const seenPendingKeys = new Set<string>();

  for (const item of raw) {
    if (result.length >= PROTECTION_LOCK_LIMITS.MAX_PENDING_ACTIONS) {
      break;
    }

    const valid = validatePendingProtectionAction(item);
    if (!valid || seenIds.has(valid.id)) {
      continue;
    }

    if (valid.status === 'pending') {
      const dedupeKey = `${valid.type}:${valid.targetId ?? '__global__'}`;
      if (seenPendingKeys.has(dedupeKey)) {
        continue;
      }
      seenPendingKeys.add(dedupeKey);
    }

    seenIds.add(valid.id);
    result.push(valid);
  }

  return result;
}

const VALID_FOREGROUND_STATUSES = new Set<ForegroundLockAttemptStatus>([
  'active',
  'completed',
  'invalidated',
  'cancelled',
  'superseded',
]);

const VALID_LIFECYCLE_STATES = new Set<ForegroundLockLifecycleState>([
  'launching',
  'registering',
  'foreground_active',
  'completed',
  'invalidated',
  'cancelled',
  'superseded',
]);

const VALID_INVALIDATION_REASONS = new Set<ForegroundLockInvalidationReason>([
  'tab_switched',
  'window_unfocused',
  'page_hidden',
  'window_blurred',
  'tab_closed',
  'tab_navigated',
  'heartbeat_stale',
  'browser_startup',
  'session_invalidated',
  'page_unloaded',
  'clock_anomaly',
]);

export function validateForegroundLockAttempt(
  raw: unknown
): ForegroundLockAttempt | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const rec = raw as Record<string, unknown>;
  if (typeof rec.attemptId !== 'string' || !rec.attemptId.trim()) {
    return null;
  }
  if (
    typeof rec.actionType !== 'string' ||
    !VALID_ACTION_TYPES.has(rec.actionType as PendingProtectionActionType)
  ) {
    return null;
  }
  if (
    typeof rec.status !== 'string' ||
    !VALID_FOREGROUND_STATUSES.has(rec.status as ForegroundLockAttemptStatus)
  ) {
    return null;
  }
  if (
    typeof rec.requiredDurationMs !== 'number' ||
    !Number.isFinite(rec.requiredDurationMs) ||
    rec.requiredDurationMs < PROTECTION_LOCK_LIMITS.MIN_DELAY_MINUTES * 60_000
  ) {
    return null;
  }
  if (
    typeof rec.verifiedElapsedMs !== 'number' ||
    !Number.isFinite(rec.verifiedElapsedMs) ||
    rec.verifiedElapsedMs < 0
  ) {
    return null;
  }
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) {
    return null;
  }

  const actionType = rec.actionType as PendingProtectionActionType;
  const targetId =
    typeof rec.targetId === 'string' && rec.targetId.trim()
      ? rec.targetId.trim().slice(0, 128)
      : undefined;

  if (
    (actionType === 'remove_custom_keyword' ||
      actionType === 'disable_custom_keyword' ||
      actionType === 'weaken_custom_keyword') &&
    (!targetId || targetId.startsWith('builtin:'))
  ) {
    return null;
  }

  const keywordPatch = validateKeywordPatch(rec.keywordPatch);
  if (actionType === 'weaken_custom_keyword' && !keywordPatch) {
    return null;
  }

  const delayPolicyPatch = validateDelayPolicyPatch(rec.delayPolicyPatch);
  if (actionType === 'change_delay_policy' && !delayPolicyPatch) {
    return null;
  }

  const invalidationReason =
    typeof rec.invalidationReason === 'string' &&
    VALID_INVALIDATION_REASONS.has(
      rec.invalidationReason as ForegroundLockInvalidationReason
    )
      ? (rec.invalidationReason as ForegroundLockInvalidationReason)
      : undefined;

  const status = rec.status as ForegroundLockAttemptStatus;
  const normalizedElapsed =
    status === 'invalidated' || status === 'cancelled' || status === 'superseded'
      ? 0
      : Math.min(rec.requiredDurationMs, Math.max(0, rec.verifiedElapsedMs));

  const foregroundStartedAt =
    typeof rec.foregroundStartedAt === 'number' && Number.isFinite(rec.foregroundStartedAt)
      ? rec.foregroundStartedAt
      : null;

  const derivedLifecycleState: ForegroundLockLifecycleState =
    typeof rec.lifecycleState === 'string' &&
    VALID_LIFECYCLE_STATES.has(rec.lifecycleState as ForegroundLockLifecycleState)
      ? (rec.lifecycleState as ForegroundLockLifecycleState)
      : status === 'active'
        ? foregroundStartedAt !== null
          ? 'foreground_active'
          : typeof rec.tabId === 'number' && Number.isInteger(rec.tabId) && rec.tabId >= 0
            ? 'registering'
            : 'launching'
        : status;

  return {
    attemptId: rec.attemptId.trim().slice(0, 128),
    actionType,
    ...(targetId ? { targetId } : {}),
    ...(typeof rec.targetLabel === 'string' && rec.targetLabel.trim()
      ? { targetLabel: rec.targetLabel.trim().slice(0, 200) }
      : {}),
    ...(keywordPatch ? { keywordPatch } : {}),
    ...(delayPolicyPatch ? { delayPolicyPatch } : {}),
    requiredDurationMs: rec.requiredDurationMs,
    verifiedElapsedMs: normalizedElapsed,
    status,
    lifecycleState: derivedLifecycleState,
    ...(typeof rec.launchDeadlineAt === 'number' && Number.isFinite(rec.launchDeadlineAt)
      ? { launchDeadlineAt: rec.launchDeadlineAt }
      : rec.launchDeadlineAt === null
        ? { launchDeadlineAt: null }
        : {}),
    ...(invalidationReason ? { invalidationReason } : {}),
    ...(typeof rec.tabId === 'number' && Number.isInteger(rec.tabId) && rec.tabId >= 0
      ? { tabId: rec.tabId }
      : {}),
    ...(typeof rec.windowId === 'number' && Number.isInteger(rec.windowId)
      ? { windowId: rec.windowId }
      : {}),
    ...(typeof rec.lockUrl === 'string' && rec.lockUrl.trim()
      ? { lockUrl: rec.lockUrl.trim().slice(0, 500) }
      : {}),
    ...(typeof rec.browserSessionToken === 'string' && rec.browserSessionToken.trim()
      ? { browserSessionToken: rec.browserSessionToken.trim().slice(0, 128) }
      : {}),
    ...(typeof rec.runtimeBootId === 'string' && rec.runtimeBootId.trim()
      ? { runtimeBootId: rec.runtimeBootId.trim().slice(0, 128) }
      : {}),
    createdAt: rec.createdAt,
    ...(typeof rec.createdPerfMs === 'number' && Number.isFinite(rec.createdPerfMs)
      ? { createdPerfMs: rec.createdPerfMs }
      : rec.createdPerfMs === null
        ? { createdPerfMs: null }
        : {}),
    foregroundStartedAt,
    lastHeartbeatAt:
      typeof rec.lastHeartbeatAt === 'number' && Number.isFinite(rec.lastHeartbeatAt)
        ? rec.lastHeartbeatAt
        : null,
    lastHeartbeatPerfMs:
      typeof rec.lastHeartbeatPerfMs === 'number' &&
      Number.isFinite(rec.lastHeartbeatPerfMs)
        ? rec.lastHeartbeatPerfMs
        : null,
    ...(typeof rec.completedAt === 'number' && Number.isFinite(rec.completedAt)
      ? { completedAt: rec.completedAt }
      : {}),
    ...(typeof rec.invalidatedAt === 'number' && Number.isFinite(rec.invalidatedAt)
      ? { invalidatedAt: rec.invalidatedAt }
      : {}),
    ...(typeof rec.cancelledAt === 'number' && Number.isFinite(rec.cancelledAt)
      ? { cancelledAt: rec.cancelledAt }
      : {}),
  };
}

export function validateStoredForegroundLockState(
  raw: unknown
): StoredForegroundLockState {
  if (!raw || typeof raw !== 'object') {
    return { activeAttempt: null, history: [] };
  }
  const rec = raw as Record<string, unknown>;
  const activeAttempt = validateForegroundLockAttempt(rec.activeAttempt);
  const rawHistory = Array.isArray(rec.history) ? rec.history : [];
  const history: ForegroundLockAttempt[] = [];
  const seen = new Set<string>();

  if (activeAttempt) {
    seen.add(activeAttempt.attemptId);
  }

  for (const item of rawHistory) {
    if (history.length >= FOREGROUND_LOCK_LIMITS.MAX_HISTORY_ATTEMPTS) {
      break;
    }
    const valid = validateForegroundLockAttempt(item);
    if (!valid || seen.has(valid.attemptId)) {
      continue;
    }
    seen.add(valid.attemptId);
    history.push(valid);
  }

  return { activeAttempt, history };
}
