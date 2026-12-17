import { browser } from 'wxt/browser';
import { isExtensionContextValid, logDevWarning } from '../browser/browser-adapter';

export type StorageChangeCallback = (changes: Record<string, unknown>) => void;

class StorageService {
  isAvailable(): boolean {
    return isExtensionContextValid() && Boolean(browser?.storage?.local);
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    if (!this.isAvailable()) {
      return fallback;
    }

    try {
      const result = await browser.storage.local.get(key);
      if (result && Object.prototype.hasOwnProperty.call(result, key)) {
        const value = result[key];
        return value !== undefined ? (value as T) : fallback;
      }
      return fallback;
    } catch (error) {
      logDevWarning(
        `Storage read failed for "${key}"`,
        error instanceof Error ? error.message : 'unknown_error'
      );
      return fallback;
    }
  }

  async getMany(keys: string[]): Promise<Record<string, unknown>> {
    if (!this.isAvailable() || keys.length === 0) {
      return {};
    }

    try {
      return (await browser.storage.local.get(keys)) as Record<string, unknown>;
    } catch (error) {
      logDevWarning(
        'Storage batch read failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return {};
    }
  }

  async set<T>(key: string, value: T): Promise<boolean> {
    if (!this.isAvailable()) {
      return false;
    }

    try {
      await browser.storage.local.set({ [key]: value });
      return true;
    } catch (error) {
      logDevWarning(
        `Storage write failed for "${key}"`,
        error instanceof Error ? error.message : 'unknown_error'
      );
      return false;
    }
  }

  async setMany(entries: Record<string, unknown>): Promise<boolean> {
    if (!this.isAvailable()) {
      return false;
    }

    try {
      await browser.storage.local.set(entries);
      return true;
    } catch (error) {
      logDevWarning(
        'Storage batch write failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return false;
    }
  }

  subscribe(callback: StorageChangeCallback): () => void {
    if (!isExtensionContextValid() || !browser?.storage?.onChanged) {
      return () => {};
    }

    const listener = (
      changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
      areaName: string
    ) => {
      if (areaName !== 'local') {
        return;
      }

      const normalizedChanges: Record<string, unknown> = {};
      for (const [key, change] of Object.entries(changes)) {
        normalizedChanges[key] = change.newValue;
      }
      callback(normalizedChanges);
    };

    try {
      browser.storage.onChanged.addListener(listener);
    } catch (error) {
      logDevWarning(
        'Storage subscription failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return () => {};
    }

    return () => {
      try {
        if (isExtensionContextValid() && browser?.storage?.onChanged) {
          browser.storage.onChanged.removeListener(listener);
        }
      } catch {
        // Ignore cleanup failures if context already invalidated.
      }
    };
  }
}

export const storageService = new StorageService();
