import { logDevWarning } from '../browser/browser-adapter';
import {
  validateAudioFile,
  validateImageFile,
} from '../intervention/intervention-validator';
import { MEDIA_LIMITS } from '../shared/constants';
import type { MediaAsset } from '../shared/types';

interface StoredMediaRecord extends MediaAsset {
  blob: Blob;
}

export interface MediaSaveResult {
  ok: boolean;
  asset?: MediaAsset;
  error?: string;
}

export interface LoadedMediaRecord {
  asset: MediaAsset;
  blob: Blob;
}

const DB_NAME = 'kafaah_extrude_media_db';
const DB_VERSION = 1;
const STORE_NAME = 'media_assets';

function generateMediaId(type: 'image' | 'audio'): string {
  const prefix = type === 'image' ? 'img' : 'aud';
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\r\n\t<>:"/\\|?*]+/g, '_').trim();
  return cleaned.slice(0, 120) || 'untitled';
}

async function blobToDataUrl(blob: Blob, mimeType: string): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }

  return `data:${mimeType};base64,${btoa(binary)}`;
}

/**
 * Local IndexedDB media repository for extension-owned reminder images and alert audio.
 * Never stores large binary payloads in browser.storage.local.
 */
class MediaRepository {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private metadataCache: MediaAsset[] | null = null;

  isSupported(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  async listMedia(filterType?: 'image' | 'audio'): Promise<MediaAsset[]> {
    const all = await this.loadAllMetadata();
    if (!filterType) {
      return all;
    }
    return all.filter((item) => item.type === filterType);
  }

  async getMediaMetadata(id: string): Promise<MediaAsset | null> {
    if (!id) {
      return null;
    }
    const all = await this.loadAllMetadata();
    return all.find((item) => item.id === id) ?? null;
  }

  async getMedia(id: string): Promise<LoadedMediaRecord | null> {
    if (!id || !this.isSupported()) {
      return null;
    }

    try {
      const db = await this.openDatabase();
      const record = await new Promise<StoredMediaRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const request = store.get(id);
        request.onsuccess = () => resolve(request.result as StoredMediaRecord | undefined);
        request.onerror = () => reject(request.error ?? new Error('idb_get_failed'));
      });

      if (!record || !(record.blob instanceof Blob)) {
        return null;
      }

      return {
        asset: {
          id: record.id,
          type: record.type,
          name: record.name,
          mimeType: record.mimeType,
          size: record.size,
          createdAt: record.createdAt,
        },
        blob: record.blob,
      };
    } catch (error) {
      logDevWarning(
        'MediaRepository getMedia failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return null;
    }
  }

  async getImageAsDataUrl(id: string): Promise<{
    asset: MediaAsset;
    dataUrl: string;
  } | null> {
    const loaded = await this.getMedia(id);
    if (!loaded || loaded.asset.type !== 'image') {
      return null;
    }

    if (
      !(MEDIA_LIMITS.ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(
        loaded.asset.mimeType
      )
    ) {
      return null;
    }

    try {
      const dataUrl = await blobToDataUrl(loaded.blob, loaded.asset.mimeType);
      return { asset: loaded.asset, dataUrl };
    } catch (error) {
      logDevWarning(
        'Failed to encode reminder image',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return null;
    }
  }

  async saveImage(file: File): Promise<MediaSaveResult> {
    if (!this.isSupported()) {
      return { ok: false, error: 'IndexedDB is unavailable in this browser context.' };
    }

    const validation = await validateImageFile(file);
    if (!validation.valid) {
      return { ok: false, error: validation.error ?? 'Invalid image file.' };
    }

    const existing = await this.listMedia('image');
    if (existing.length >= MEDIA_LIMITS.MAX_IMAGE_ASSETS) {
      return {
        ok: false,
        error: `Image limit of ${MEDIA_LIMITS.MAX_IMAGE_ASSETS} saved files reached. Remove an existing image first.`,
      };
    }

    return this.saveValidatedBlob(file, 'image', validation.normalizedMimeType);
  }

  async saveAudio(file: File): Promise<MediaSaveResult> {
    if (!this.isSupported()) {
      return { ok: false, error: 'IndexedDB is unavailable in this browser context.' };
    }

    const validation = await validateAudioFile(file);
    if (!validation.valid) {
      return { ok: false, error: validation.error ?? 'Invalid audio file.' };
    }

    const existing = await this.listMedia('audio');
    if (existing.length >= MEDIA_LIMITS.MAX_AUDIO_ASSETS) {
      return {
        ok: false,
        error: `Audio limit of ${MEDIA_LIMITS.MAX_AUDIO_ASSETS} saved files reached. Remove an existing file first.`,
      };
    }

    return this.saveValidatedBlob(file, 'audio', validation.normalizedMimeType);
  }

  async replaceImage(existingId: string, file: File): Promise<MediaSaveResult> {
    const saved = await this.saveImage(file);
    if (saved.ok && existingId) {
      await this.deleteMedia(existingId);
    }
    return saved;
  }

  async deleteMedia(id: string): Promise<boolean> {
    if (!id || !this.isSupported()) {
      return false;
    }

    try {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const request = store.delete(id);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error ?? new Error('idb_delete_failed'));
      });
      this.metadataCache = null;
      return true;
    } catch (error) {
      logDevWarning(
        'MediaRepository deleteMedia failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return false;
    }
  }

  async clearAllMedia(): Promise<boolean> {
    if (!this.isSupported()) {
      return false;
    }

    try {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const request = store.clear();
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error ?? new Error('idb_clear_failed'));
      });
      this.metadataCache = [];
      return true;
    } catch (error) {
      logDevWarning(
        'MediaRepository clearAllMedia failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return false;
    }
  }

  invalidateCache(): void {
    this.metadataCache = null;
  }

  private async saveValidatedBlob(
    file: File,
    type: 'image' | 'audio',
    mimeType: string
  ): Promise<MediaSaveResult> {
    try {
      const db = await this.openDatabase();
      const asset: MediaAsset = {
        id: generateMediaId(type),
        type,
        name: sanitizeFilename(file.name),
        mimeType,
        size: file.size,
        createdAt: Date.now(),
      };

      const record: StoredMediaRecord = {
        ...asset,
        blob: file.slice(0, file.size, mimeType),
      };

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const request = store.put(record);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error ?? new Error('idb_put_failed'));
      });

      this.metadataCache = null;
      return { ok: true, asset };
    } catch (error) {
      logDevWarning(
        'MediaRepository save failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return {
        ok: false,
        error: 'Unable to store media locally in IndexedDB.',
      };
    }
  }

  private async loadAllMetadata(): Promise<MediaAsset[]> {
    if (this.metadataCache) {
      return this.metadataCache;
    }

    if (!this.isSupported()) {
      return [];
    }

    try {
      const db = await this.openDatabase();
      const records = await new Promise<StoredMediaRecord[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const request = store.getAll();
        request.onsuccess = () =>
          resolve((request.result as StoredMediaRecord[] | undefined) ?? []);
        request.onerror = () => reject(request.error ?? new Error('idb_list_failed'));
      });

      const list: MediaAsset[] = records
        .map((rec) => ({
          id: rec.id,
          type: rec.type,
          name: rec.name,
          mimeType: rec.mimeType,
          size: rec.size,
          createdAt: rec.createdAt,
        }))
        .sort((a, b) => b.createdAt - a.createdAt);

      this.metadataCache = list;
      return list;
    } catch (error) {
      logDevWarning(
        'MediaRepository metadata list failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return [];
    }
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('by_type', 'type', { unique: false });
          }
        };

        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          resolve(db);
        };

        request.onerror = () => {
          this.dbPromise = null;
          reject(request.error ?? new Error('idb_open_failed'));
        };
      } catch (error) {
        this.dbPromise = null;
        reject(error);
      }
    });

    return this.dbPromise;
  }
}

export const mediaRepository = new MediaRepository();
