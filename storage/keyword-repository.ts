import { normalizeText, tokenizeWords } from '../engine/text-normalizer';
import {
  APP_VERSION,
  LIMITS,
  STORAGE_KEYS,
} from '../shared/constants';
import type { KeywordDatabaseExport, KeywordEntry } from '../shared/types';
import { storageService } from './storage-service';

export interface KeywordPrefixOverlapWarning {
  shorterEntryId: string;
  shorterPhrase: string;
  longerPhrase: string;
}

/**
 * Pure non-destructive diagnostic helper that detects when an enabled shorter keyword
 * entry is a strict contiguous word-prefix of another custom phrase in the database.
 * Never mutates, deletes, or merges existing records.
 */
export function findShorterPrefixOverlapWarnings(
  keywords: KeywordEntry[]
): KeywordPrefixOverlapWarning[] {
  const tokenized = keywords.map((entry) => ({
    entry,
    tokens: tokenizeWords(normalizeText(entry.phrase)).map((t) => t.value),
  }));

  const warnings: KeywordPrefixOverlapWarning[] = [];
  for (const shorter of tokenized) {
    if (!shorter.entry.enabled || shorter.tokens.length === 0) {
      continue;
    }

    const matchingLonger = tokenized.find((candidate) => {
      if (
        candidate.entry.id === shorter.entry.id ||
        !candidate.entry.enabled ||
        candidate.tokens.length <= shorter.tokens.length
      ) {
        return false;
      }
      for (let i = 0; i < shorter.tokens.length; i += 1) {
        if (candidate.tokens[i] !== shorter.tokens[i]) {
          return false;
        }
      }
      return true;
    });

    if (matchingLonger) {
      warnings.push({
        shorterEntryId: shorter.entry.id,
        shorterPhrase: shorter.entry.phrase,
        longerPhrase: matchingLonger.entry.phrase,
      });
    }
  }

  return warnings;
}

export interface KeywordMutationResult {
  ok: boolean;
  keywords: KeywordEntry[];
  error?: string;
}

export interface KeywordImportResult {
  ok: boolean;
  keywords: KeywordEntry[];
  addedCount: number;
  skippedCount: number;
  error?: string;
}

function generateKeywordId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `kw_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function sanitizePhraseInput(rawPhrase: string): string {
  return rawPhrase.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function sanitizeCategoryInput(rawCategory: string): string {
  const cleaned = rawCategory.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return 'General';
  }
  return cleaned.slice(0, LIMITS.MAX_CATEGORY_LENGTH);
}

export function validateKeywordEntry(raw: unknown): KeywordEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.phrase !== 'string') {
    return null;
  }

  const phrase = sanitizePhraseInput(candidate.phrase);
  if (
    phrase.length === 0 ||
    phrase.length > LIMITS.MAX_PHRASE_LENGTH ||
    normalizeText(phrase).length === 0
  ) {
    return null;
  }

  const id =
    typeof candidate.id === 'string' && candidate.id.trim().length > 0
      ? candidate.id.trim().slice(0, 128)
      : generateKeywordId();

  const category =
    typeof candidate.category === 'string'
      ? sanitizeCategoryInput(candidate.category)
      : 'General';

  const enabled = typeof candidate.enabled === 'boolean' ? candidate.enabled : true;

  const now = Date.now();
  const createdAt =
    typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
      ? candidate.createdAt
      : now;
  const updatedAt =
    typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
      ? candidate.updatedAt
      : createdAt;

  return {
    id,
    phrase,
    category,
    enabled,
    createdAt,
    updatedAt,
  };
}

export function validateKeywordList(raw: unknown): KeywordEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const valid: KeywordEntry[] = [];
  const seenIds = new Set<string>();
  const seenNormalizedPhrases = new Set<string>();

  for (const item of raw) {
    if (valid.length >= LIMITS.MAX_KEYWORDS) {
      break;
    }

    const entry = validateKeywordEntry(item);
    if (!entry) {
      continue;
    }

    const norm = normalizeText(entry.phrase);
    if (!norm || seenNormalizedPhrases.has(norm)) {
      continue;
    }

    let uniqueId = entry.id;
    if (seenIds.has(uniqueId)) {
      uniqueId = generateKeywordId();
    }

    seenIds.add(uniqueId);
    seenNormalizedPhrases.add(norm);
    valid.push({ ...entry, id: uniqueId });
  }

  return valid;
}

class KeywordRepository {
  /**
   * Loads stored keywords; initializes to an empty array when storage is empty.
   */
  async getAll(): Promise<KeywordEntry[]> {
    const stored = await storageService.get<unknown>(STORAGE_KEYS.KEYWORDS, []);
    return validateKeywordList(stored);
  }

  async ensureInitialized(): Promise<KeywordEntry[]> {
    const existing = await storageService.get<unknown>(STORAGE_KEYS.KEYWORDS, null);
    if (existing === null) {
      await storageService.set<KeywordEntry[]>(STORAGE_KEYS.KEYWORDS, []);
      return [];
    }
    const validated = validateKeywordList(existing);
    if (!Array.isArray(existing) || validated.length !== existing.length) {
      await storageService.set<KeywordEntry[]>(STORAGE_KEYS.KEYWORDS, validated);
    }
    return validated;
  }

  async add(
    rawPhrase: string,
    rawCategory: string,
    enabled = true
  ): Promise<KeywordMutationResult> {
    const phrase = sanitizePhraseInput(rawPhrase);
    const normalized = normalizeText(phrase);

    if (!phrase || !normalized) {
      return {
        ok: false,
        keywords: await this.getAll(),
        error: 'Enter a valid keyword or phrase containing letters or numbers.',
      };
    }

    if (phrase.length > LIMITS.MAX_PHRASE_LENGTH) {
      return {
        ok: false,
        keywords: await this.getAll(),
        error: `Keyword or phrase must be ${LIMITS.MAX_PHRASE_LENGTH} characters or fewer.`,
      };
    }

    const current = await this.getAll();
    if (current.length >= LIMITS.MAX_KEYWORDS) {
      return {
        ok: false,
        keywords: current,
        error: `Maximum limit of ${LIMITS.MAX_KEYWORDS} keywords reached.`,
      };
    }

    if (current.some((item) => normalizeText(item.phrase) === normalized)) {
      return {
        ok: false,
        keywords: current,
        error: 'This keyword or phrase already exists in your database.',
      };
    }

    const now = Date.now();
    const newEntry: KeywordEntry = {
      id: generateKeywordId(),
      phrase,
      category: sanitizeCategoryInput(rawCategory),
      enabled,
      createdAt: now,
      updatedAt: now,
    };

    const next = [newEntry, ...current];
    const saved = await storageService.set(STORAGE_KEYS.KEYWORDS, next);
    if (!saved) {
      return {
        ok: false,
        keywords: current,
        error: 'Unable to save keyword to local browser storage.',
      };
    }

    return { ok: true, keywords: next };
  }

  async update(
    id: string,
    patch: Partial<Pick<KeywordEntry, 'phrase' | 'category' | 'enabled'>>
  ): Promise<KeywordMutationResult> {
    const current = await this.getAll();
    const index = current.findIndex((item) => item.id === id);

    if (index === -1) {
      return {
        ok: false,
        keywords: current,
        error: 'Keyword entry not found.',
      };
    }

    const existing = current[index]!;
    const nextPhrase =
      patch.phrase !== undefined ? sanitizePhraseInput(patch.phrase) : existing.phrase;
    const normalized = normalizeText(nextPhrase);

    if (!nextPhrase || !normalized) {
      return {
        ok: false,
        keywords: current,
        error: 'Keyword or phrase cannot be empty.',
      };
    }

    if (nextPhrase.length > LIMITS.MAX_PHRASE_LENGTH) {
      return {
        ok: false,
        keywords: current,
        error: `Keyword or phrase must be ${LIMITS.MAX_PHRASE_LENGTH} characters or fewer.`,
      };
    }

    const duplicate = current.some(
      (item) => item.id !== id && normalizeText(item.phrase) === normalized
    );
    if (duplicate) {
      return {
        ok: false,
        keywords: current,
        error: 'Another entry already matches this normalized keyword or phrase.',
      };
    }

    const updated: KeywordEntry = {
      ...existing,
      phrase: nextPhrase,
      category:
        patch.category !== undefined
          ? sanitizeCategoryInput(patch.category)
          : existing.category,
      enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
      updatedAt: Date.now(),
    };

    const next = [...current];
    next[index] = updated;

    const saved = await storageService.set(STORAGE_KEYS.KEYWORDS, next);
    if (!saved) {
      return {
        ok: false,
        keywords: current,
        error: 'Unable to update keyword in local browser storage.',
      };
    }

    return { ok: true, keywords: next };
  }

  async toggle(id: string, enabled: boolean): Promise<KeywordMutationResult> {
    return this.update(id, { enabled });
  }

  async remove(id: string): Promise<KeywordMutationResult> {
    const current = await this.getAll();
    const next = current.filter((item) => item.id !== id);
    if (next.length === current.length) {
      return {
        ok: false,
        keywords: current,
        error: 'Keyword entry not found.',
      };
    }

    const saved = await storageService.set(STORAGE_KEYS.KEYWORDS, next);
    if (!saved) {
      return {
        ok: false,
        keywords: current,
        error: 'Unable to delete keyword from local browser storage.',
      };
    }

    return { ok: true, keywords: next };
  }

  async clearAll(): Promise<boolean> {
    return storageService.set(STORAGE_KEYS.KEYWORDS, []);
  }

  async exportDatabase(): Promise<KeywordDatabaseExport> {
    const keywords = await this.getAll();
    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      keywords,
    };
  }

  async importDatabase(
    rawJsonText: string,
    mode: 'merge' | 'replace' = 'merge'
  ): Promise<KeywordImportResult> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJsonText);
    } catch {
      return {
        ok: false,
        keywords: await this.getAll(),
        addedCount: 0,
        skippedCount: 0,
        error: 'Invalid JSON file. Please provide a valid exported keyword database.',
      };
    }

    let rawKeywords: unknown;
    if (Array.isArray(parsed)) {
      rawKeywords = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      if (record.schemaVersion !== undefined && record.schemaVersion !== 1) {
        return {
          ok: false,
          keywords: await this.getAll(),
          addedCount: 0,
          skippedCount: 0,
          error: `Unsupported database schema version (${String(record.schemaVersion)}).`,
        };
      }
      rawKeywords = record.keywords;
    }

    if (!Array.isArray(rawKeywords)) {
      return {
        ok: false,
        keywords: await this.getAll(),
        addedCount: 0,
        skippedCount: 0,
        error: 'Import payload must contain a valid "keywords" array.',
      };
    }

    const current = await this.getAll();
    const validatedIncoming = validateKeywordList(rawKeywords);
    const invalidCount = Math.max(0, rawKeywords.length - validatedIncoming.length);

    if (mode === 'replace') {
      const saved = await storageService.set(STORAGE_KEYS.KEYWORDS, validatedIncoming);
      if (!saved) {
        return {
          ok: false,
          keywords: current,
          addedCount: 0,
          skippedCount: 0,
          error: 'Failed to save imported keyword database to local storage.',
        };
      }
      return {
        ok: true,
        keywords: validatedIncoming,
        addedCount: validatedIncoming.length,
        skippedCount: invalidCount,
      };
    }

    const merged = [...current];
    const existingNormalized = new Set(current.map((k) => normalizeText(k.phrase)));
    let addedCount = 0;
    let duplicateCount = 0;

    for (const item of validatedIncoming) {
      if (merged.length >= LIMITS.MAX_KEYWORDS) {
        duplicateCount += 1;
        continue;
      }
      const norm = normalizeText(item.phrase);
      if (existingNormalized.has(norm)) {
        duplicateCount += 1;
        continue;
      }
      existingNormalized.add(norm);
      merged.push(item);
      addedCount += 1;
    }

    const saved = await storageService.set(STORAGE_KEYS.KEYWORDS, merged);
    if (!saved) {
      return {
        ok: false,
        keywords: current,
        addedCount: 0,
        skippedCount: 0,
        error: 'Failed to save merged keyword database to local storage.',
      };
    }

    return {
      ok: true,
      keywords: merged,
      addedCount,
      skippedCount: invalidCount + duplicateCount,
    };
  }

  getSchemaInfo(): { version: string; schemaVersion: 1 } {
    return { version: APP_VERSION, schemaVersion: 1 };
  }
}

export const keywordRepository = new KeywordRepository();
