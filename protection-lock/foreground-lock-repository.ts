import { FOREGROUND_LOCK_LIMITS, STORAGE_KEYS } from '../shared/constants';
import type { ForegroundLockAttempt } from '../shared/types';
import { storageService } from '../storage/storage-service';
import type { StoredForegroundLockState } from './protection-lock-types';
import { validateStoredForegroundLockState } from './protection-lock-validator';

export class ForegroundLockRepository {
  private mutexTail: Promise<void> = Promise.resolve();

  private withLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutexTail.then(task, task);
    this.mutexTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async getState(): Promise<StoredForegroundLockState> {
    const raw = await storageService.get<unknown>(
      STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT,
      null
    );
    return validateStoredForegroundLockState(raw);
  }

  async getActiveAttempt(): Promise<ForegroundLockAttempt | null> {
    const state = await this.getState();
    return state.activeAttempt;
  }

  async getAttemptById(attemptId: string): Promise<ForegroundLockAttempt | null> {
    const state = await this.getState();
    if (state.activeAttempt?.attemptId === attemptId) {
      return state.activeAttempt;
    }
    return state.history.find((item) => item.attemptId === attemptId) ?? null;
  }

  async ensureInitialized(): Promise<StoredForegroundLockState> {
    return this.withLock(async () => {
      const raw = await storageService.get<unknown>(
        STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT,
        null
      );
      if (raw === null) {
        const empty: StoredForegroundLockState = { activeAttempt: null, history: [] };
        await storageService.set(STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT, empty);
        return empty;
      }
      const validated = validateStoredForegroundLockState(raw);
      return validated;
    });
  }

  async setState(state: StoredForegroundLockState): Promise<StoredForegroundLockState> {
    return this.withLock(async () => {
      const trimmed: StoredForegroundLockState = {
        activeAttempt: state.activeAttempt,
        history: state.history.slice(0, FOREGROUND_LOCK_LIMITS.MAX_HISTORY_ATTEMPTS),
      };
      await storageService.set(STORAGE_KEYS.FOREGROUND_LOCK_ATTEMPT, trimmed);
      return trimmed;
    });
  }

  async resetAll(): Promise<void> {
    await this.setState({ activeAttempt: null, history: [] });
  }
}

export const foregroundLockRepository = new ForegroundLockRepository();
