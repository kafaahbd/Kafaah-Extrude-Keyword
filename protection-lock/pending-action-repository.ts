import { PROTECTION_LOCK_LIMITS, STORAGE_KEYS } from '../shared/constants';
import type {
  PendingProtectionAction,
  PendingProtectionActionType,
} from '../shared/types';
import { storageService } from '../storage/storage-service';
import { validatePendingProtectionActionList } from './protection-lock-validator';

const MAX_TERMINAL_HISTORY = 50;

function generateActionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pa_${crypto.randomUUID()}`;
  }
  return `pa_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface CreatePendingActionInput {
  type: PendingProtectionActionType;
  targetId?: string;
  targetLabel?: string;
  keywordPatch?: PendingProtectionAction['keywordPatch'];
  delayPolicyPatch?: PendingProtectionAction['delayPolicyPatch'];
  createdAt: number;
  dueAt: number;
}

export class PendingActionRepository {
  private mutexTail: Promise<void> = Promise.resolve();

  private withLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutexTail.then(task, task);
    this.mutexTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async getAll(): Promise<PendingProtectionAction[]> {
    const raw = await storageService.get<unknown>(
      STORAGE_KEYS.PENDING_PROTECTION_ACTIONS,
      []
    );
    return validatePendingProtectionActionList(raw);
  }

  async getPending(): Promise<PendingProtectionAction[]> {
    const all = await this.getAll();
    return all.filter((item) => item.status === 'pending');
  }

  async ensureInitialized(): Promise<PendingProtectionAction[]> {
    return this.withLock(async () => {
      const raw = await storageService.get<unknown>(
        STORAGE_KEYS.PENDING_PROTECTION_ACTIONS,
        null
      );
      if (raw === null) {
        await storageService.set<PendingProtectionAction[]>(
          STORAGE_KEYS.PENDING_PROTECTION_ACTIONS,
          []
        );
        return [];
      }
      const validated = validatePendingProtectionActionList(raw);
      if (!Array.isArray(raw) || validated.length !== raw.length) {
        await storageService.set<PendingProtectionAction[]>(
          STORAGE_KEYS.PENDING_PROTECTION_ACTIONS,
          validated
        );
      }
      return validated;
    });
  }

  async createPendingAction(input: CreatePendingActionInput): Promise<{
    created: boolean;
    duplicate: boolean;
    action: PendingProtectionAction;
    all: PendingProtectionAction[];
  }> {
    return this.withLock(async () => {
      const all = await this.getAll();

      const existing = all.find(
        (item) =>
          item.status === 'pending' &&
          item.type === input.type &&
          (item.targetId ?? '') === (input.targetId ?? '')
      );
      if (existing) {
        return {
          created: false,
          duplicate: true,
          action: existing,
          all,
        };
      }

      const action: PendingProtectionAction = {
        id: generateActionId(),
        type: input.type,
        ...(input.targetId ? { targetId: input.targetId } : {}),
        ...(input.targetLabel ? { targetLabel: input.targetLabel } : {}),
        ...(input.keywordPatch ? { keywordPatch: input.keywordPatch } : {}),
        ...(input.delayPolicyPatch ? { delayPolicyPatch: input.delayPolicyPatch } : {}),
        createdAt: input.createdAt,
        dueAt: Math.max(input.createdAt, input.dueAt),
        status: 'pending',
      };

      const next = this.pruneTerminalHistory([action, ...all]);
      await storageService.set(STORAGE_KEYS.PENDING_PROTECTION_ACTIONS, next);
      return {
        created: true,
        duplicate: false,
        action,
        all: next,
      };
    });
  }

  /**
   * Atomically transitions a `'pending'` action to `'cancelled'` if still pending.
   */
  async markCancelled(
    actionId: string,
    cancelledAt = Date.now()
  ): Promise<{
    ok: boolean;
    action?: PendingProtectionAction;
    all: PendingProtectionAction[];
    reason?: string;
  }> {
    return this.withLock(async () => {
      const all = await this.getAll();
      const idx = all.findIndex((item) => item.id === actionId);
      if (idx === -1) {
        return { ok: false, all, reason: 'action_not_found' };
      }

      const target = all[idx]!;
      if (target.status !== 'pending') {
        return {
          ok: false,
          action: target,
          all,
          reason: `already_${target.status}`,
        };
      }

      const updated: PendingProtectionAction = {
        ...target,
        status: 'cancelled',
        cancelledAt,
      };

      const next = [...all];
      next[idx] = updated;
      const pruned = this.pruneTerminalHistory(next);
      await storageService.set(STORAGE_KEYS.PENDING_PROTECTION_ACTIONS, pruned);

      return {
        ok: true,
        action: updated,
        all: pruned,
      };
    });
  }

  /**
   * Atomically transitions a `'pending'` action to `'completed'` if `now >= dueAt`.
   * Guarantees idempotent single execution across repeated alarms or restarts.
   */
  async markCompleted(
    actionId: string,
    completedAt = Date.now()
  ): Promise<{
    ok: boolean;
    action?: PendingProtectionAction;
    all: PendingProtectionAction[];
    reason?: string;
  }> {
    return this.withLock(async () => {
      const all = await this.getAll();
      const idx = all.findIndex((item) => item.id === actionId);
      if (idx === -1) {
        return { ok: false, all, reason: 'action_not_found' };
      }

      const target = all[idx]!;
      if (target.status !== 'pending') {
        return {
          ok: false,
          action: target,
          all,
          reason: `already_${target.status}`,
        };
      }

      if (completedAt < target.dueAt) {
        return {
          ok: false,
          action: target,
          all,
          reason: 'deadline_not_reached',
        };
      }

      const updated: PendingProtectionAction = {
        ...target,
        status: 'completed',
        completedAt,
      };

      const next = [...all];
      next[idx] = updated;
      const pruned = this.pruneTerminalHistory(next);
      await storageService.set(STORAGE_KEYS.PENDING_PROTECTION_ACTIONS, pruned);

      return {
        ok: true,
        action: updated,
        all: pruned,
      };
    });
  }

  private pruneTerminalHistory(
    actions: PendingProtectionAction[]
  ): PendingProtectionAction[] {
    const pending = actions.filter((a) => a.status === 'pending');
    const terminal = actions
      .filter((a) => a.status !== 'pending')
      .slice(0, MAX_TERMINAL_HISTORY);

    return [...pending, ...terminal].slice(
      0,
      PROTECTION_LOCK_LIMITS.MAX_PENDING_ACTIONS
    );
  }
}

export const pendingActionRepository = new PendingActionRepository();
