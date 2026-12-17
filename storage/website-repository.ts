import { normalizeDomainHostname } from '../engine/website-protection-engine';
import { STORAGE_KEYS, WEBSITE_LIMITS } from '../shared/constants';
import type {
  WebsiteCategory,
  WebsiteRuleEntry,
  WebsiteRuleExport,
  WebsiteWhitelistEntry,
} from '../shared/types';
import { settingsRepository } from './settings-repository';
import { storageService } from './storage-service';

const MAX_ALLOCATED_RULE_ID = 199_999;

export interface WebsiteImportResult {
  ok: boolean;
  categoriesAdded: number;
  domainsAdded: number;
  whitelistAdded: number;
  skippedCount: number;
  categories: WebsiteCategory[];
  domains: WebsiteRuleEntry[];
  whitelist: WebsiteWhitelistEntry[];
  error?: string;
}

interface MigrationState {
  websiteWhitelistMigratedFromSettings?: boolean;
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function allocateNextRuleId(usedRuleIds: Set<number>): number {
  let candidate = 1;
  while (usedRuleIds.has(candidate) && candidate <= MAX_ALLOCATED_RULE_ID) {
    candidate += 1;
  }
  if (candidate > MAX_ALLOCATED_RULE_ID) {
    throw new Error('Maximum internal DNR rule identifier range exceeded.');
  }
  usedRuleIds.add(candidate);
  return candidate;
}

function isValidRuleNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ALLOCATED_RULE_ID
  );
}

export function normalizeCategoryName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, WEBSITE_LIMITS.MAX_CATEGORY_NAME_LENGTH);
}

export function validateCategoryList(raw: unknown): WebsiteCategory[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const result: WebsiteCategory[] = [];

  for (const item of raw) {
    if (result.length >= WEBSITE_LIMITS.MAX_CATEGORIES) {
      break;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Partial<WebsiteCategory>;
    const name = typeof rec.name === 'string' ? normalizeCategoryName(rec.name) : '';
    if (!name) {
      continue;
    }
    const lowerName = name.toLowerCase();
    if (seenNames.has(lowerName)) {
      continue;
    }
    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : generateId('cat');
    if (seenIds.has(id)) {
      continue;
    }

    seenIds.add(id);
    seenNames.add(lowerName);

    const now = Date.now();
    result.push({
      id,
      name,
      enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : now,
      updatedAt:
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : now,
    });
  }

  return result;
}

export function validateWebsiteRuleList(
  raw: unknown,
  validCategoryIds?: Set<string>
): WebsiteRuleEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const seenIds = new Set<string>();
  const seenHosts = new Set<string>();
  const usedRuleIds = new Set<number>();
  const pending: WebsiteRuleEntry[] = [];

  // Reserve existing valid integer ruleIds first so edits don't cause renumbering churn.
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Partial<WebsiteRuleEntry>;
    if (isValidRuleNumber(rec.ruleId) && !usedRuleIds.has(rec.ruleId)) {
      usedRuleIds.add(rec.ruleId);
    }
  }

  const assignedInPass = new Set<number>();

  for (const item of raw) {
    if (pending.length >= WEBSITE_LIMITS.MAX_DOMAIN_RULES) {
      break;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }

    const rec = item as Partial<WebsiteRuleEntry>;
    const hostname =
      typeof rec.hostname === 'string' ? normalizeDomainHostname(rec.hostname) : null;
    if (!hostname || seenHosts.has(hostname)) {
      continue;
    }

    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : generateId('dom');
    if (seenIds.has(id)) {
      continue;
    }

    let ruleId: number;
    if (isValidRuleNumber(rec.ruleId) && !assignedInPass.has(rec.ruleId)) {
      ruleId = rec.ruleId;
      assignedInPass.add(ruleId);
    } else {
      ruleId = allocateNextRuleId(usedRuleIds);
      assignedInPass.add(ruleId);
    }

    let categoryId: string | null =
      typeof rec.categoryId === 'string' && rec.categoryId.trim().length > 0
        ? rec.categoryId.trim()
        : null;
    if (categoryId && validCategoryIds && !validCategoryIds.has(categoryId)) {
      categoryId = null;
    }

    seenIds.add(id);
    seenHosts.add(hostname);

    const now = Date.now();
    pending.push({
      id,
      ruleId,
      hostname,
      includeSubdomains:
        typeof rec.includeSubdomains === 'boolean' ? rec.includeSubdomains : true,
      categoryId,
      enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : now,
      updatedAt:
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : now,
    });
  }

  return pending;
}

export function validateWebsiteWhitelistList(raw: unknown): WebsiteWhitelistEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const seenIds = new Set<string>();
  const seenHosts = new Set<string>();
  const usedRuleIds = new Set<number>();
  const result: WebsiteWhitelistEntry[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Partial<WebsiteWhitelistEntry>;
    if (isValidRuleNumber(rec.ruleId) && !usedRuleIds.has(rec.ruleId)) {
      usedRuleIds.add(rec.ruleId);
    }
  }

  const assignedInPass = new Set<number>();

  for (const item of raw) {
    if (result.length >= WEBSITE_LIMITS.MAX_WHITELIST_RULES) {
      break;
    }
    if (!item || typeof item !== 'object') {
      continue;
    }

    const rec = item as Partial<WebsiteWhitelistEntry>;
    const hostname =
      typeof rec.hostname === 'string' ? normalizeDomainHostname(rec.hostname) : null;
    if (!hostname || seenHosts.has(hostname)) {
      continue;
    }

    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : generateId('wl');
    if (seenIds.has(id)) {
      continue;
    }

    let ruleId: number;
    if (isValidRuleNumber(rec.ruleId) && !assignedInPass.has(rec.ruleId)) {
      ruleId = rec.ruleId;
      assignedInPass.add(ruleId);
    } else {
      ruleId = allocateNextRuleId(usedRuleIds);
      assignedInPass.add(ruleId);
    }

    seenIds.add(id);
    seenHosts.add(hostname);

    const now = Date.now();
    result.push({
      id,
      ruleId,
      hostname,
      includeSubdomains:
        typeof rec.includeSubdomains === 'boolean' ? rec.includeSubdomains : true,
      enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : now,
      updatedAt:
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : now,
    });
  }

  return result;
}

/**
 * Pure non-destructive migration helper converting legacy `settings.whitelist` string entries
 * into structured WebsiteWhitelistEntry records without erasing existing user data.
 */
export function migrateLegacyWhitelistNonDestructively(
  legacyHosts: string[],
  existingWhitelist: WebsiteWhitelistEntry[]
): WebsiteWhitelistEntry[] {
  const existingHosts = new Set(existingWhitelist.map((entry) => entry.hostname));
  const usedRuleIds = new Set(existingWhitelist.map((entry) => entry.ruleId));
  const next = [...existingWhitelist];

  for (const rawHost of legacyHosts) {
    if (next.length >= WEBSITE_LIMITS.MAX_WHITELIST_RULES) {
      break;
    }
    const normalized = normalizeDomainHostname(rawHost);
    if (!normalized || existingHosts.has(normalized)) {
      continue;
    }
    existingHosts.add(normalized);
    const now = Date.now();
    next.push({
      id: generateId('wl'),
      ruleId: allocateNextRuleId(usedRuleIds),
      hostname: normalized,
      includeSubdomains: true,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  return next;
}

class WebsiteRepository {
  async ensureInitialized(): Promise<{
    categories: WebsiteCategory[];
    domains: WebsiteRuleEntry[];
    whitelist: WebsiteWhitelistEntry[];
  }> {
    const stored = await storageService.getMany([
      STORAGE_KEYS.WEBSITE_CATEGORIES,
      STORAGE_KEYS.WEBSITE_RULES,
      STORAGE_KEYS.WEBSITE_WHITELIST,
      STORAGE_KEYS.MIGRATIONS,
    ]);

    const rawCategories = stored[STORAGE_KEYS.WEBSITE_CATEGORIES];
    const categories = validateCategoryList(rawCategories);
    if (rawCategories === undefined) {
      await storageService.set(STORAGE_KEYS.WEBSITE_CATEGORIES, categories);
    }

    const validCatIds = new Set(categories.map((c) => c.id));
    const rawDomains = stored[STORAGE_KEYS.WEBSITE_RULES];
    const domains = validateWebsiteRuleList(rawDomains, validCatIds);
    if (rawDomains === undefined) {
      await storageService.set(STORAGE_KEYS.WEBSITE_RULES, domains);
    }

    const rawWhitelist = stored[STORAGE_KEYS.WEBSITE_WHITELIST];
    let whitelist = validateWebsiteWhitelistList(rawWhitelist);

    const migrationsRaw = stored[STORAGE_KEYS.MIGRATIONS];
    const migrations: MigrationState =
      migrationsRaw && typeof migrationsRaw === 'object'
        ? (migrationsRaw as MigrationState)
        : {};

    if (!migrations.websiteWhitelistMigratedFromSettings && rawWhitelist === undefined) {
      const settings = await settingsRepository.getSettings();
      whitelist = migrateLegacyWhitelistNonDestructively(settings.whitelist, whitelist);
      await storageService.setMany({
        [STORAGE_KEYS.WEBSITE_WHITELIST]: whitelist,
        [STORAGE_KEYS.MIGRATIONS]: {
          ...migrations,
          websiteWhitelistMigratedFromSettings: true,
        },
      });
    } else if (rawWhitelist === undefined) {
      await storageService.set(STORAGE_KEYS.WEBSITE_WHITELIST, whitelist);
    }

    return { categories, domains, whitelist };
  }

  async getAll(): Promise<{
    categories: WebsiteCategory[];
    domains: WebsiteRuleEntry[];
    whitelist: WebsiteWhitelistEntry[];
  }> {
    const stored = await storageService.getMany([
      STORAGE_KEYS.WEBSITE_CATEGORIES,
      STORAGE_KEYS.WEBSITE_RULES,
      STORAGE_KEYS.WEBSITE_WHITELIST,
    ]);
    const categories = validateCategoryList(stored[STORAGE_KEYS.WEBSITE_CATEGORIES]);
    const validCatIds = new Set(categories.map((c) => c.id));
    const domains = validateWebsiteRuleList(
      stored[STORAGE_KEYS.WEBSITE_RULES],
      validCatIds
    );
    const whitelist = validateWebsiteWhitelistList(
      stored[STORAGE_KEYS.WEBSITE_WHITELIST]
    );
    return { categories, domains, whitelist };
  }

  async getCategories(): Promise<WebsiteCategory[]> {
    const raw = await storageService.get<unknown>(STORAGE_KEYS.WEBSITE_CATEGORIES, []);
    return validateCategoryList(raw);
  }

  async getDomains(): Promise<WebsiteRuleEntry[]> {
    const { domains } = await this.getAll();
    return domains;
  }

  async getWhitelist(): Promise<WebsiteWhitelistEntry[]> {
    const raw = await storageService.get<unknown>(STORAGE_KEYS.WEBSITE_WHITELIST, []);
    return validateWebsiteWhitelistList(raw);
  }

  async addCategory(
    rawName: string,
    enabled = true
  ): Promise<{
    ok: boolean;
    categories: WebsiteCategory[];
    category?: WebsiteCategory;
    error?: string;
  }> {
    const categories = await this.getCategories();
    const name = normalizeCategoryName(rawName);

    if (!name) {
      return { ok: false, categories, error: 'Category name cannot be empty.' };
    }

    if (categories.length >= WEBSITE_LIMITS.MAX_CATEGORIES) {
      return {
        ok: false,
        categories,
        error: `Category limit of ${WEBSITE_LIMITS.MAX_CATEGORIES} reached.`,
      };
    }

    if (categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      return {
        ok: false,
        categories,
        error: `Category "${name}" already exists.`,
      };
    }

    const now = Date.now();
    const created: WebsiteCategory = {
      id: generateId('cat'),
      name,
      enabled,
      createdAt: now,
      updatedAt: now,
    };
    const next = [...categories, created];
    await storageService.set(STORAGE_KEYS.WEBSITE_CATEGORIES, next);
    return { ok: true, categories: next, category: created };
  }

  async renameCategory(
    id: string,
    rawName: string
  ): Promise<{
    ok: boolean;
    categories: WebsiteCategory[];
    error?: string;
  }> {
    const categories = await this.getCategories();
    const targetIndex = categories.findIndex((c) => c.id === id);
    if (targetIndex === -1) {
      return { ok: false, categories, error: 'Category not found.' };
    }

    const name = normalizeCategoryName(rawName);
    if (!name) {
      return { ok: false, categories, error: 'Category name cannot be empty.' };
    }

    const duplicate = categories.some(
      (c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase()
    );
    if (duplicate) {
      return {
        ok: false,
        categories,
        error: `Category "${name}" already exists.`,
      };
    }

    const next = categories.map((cat) =>
      cat.id === id ? { ...cat, name, updatedAt: Date.now() } : cat
    );
    await storageService.set(STORAGE_KEYS.WEBSITE_CATEGORIES, next);
    return { ok: true, categories: next };
  }

  async toggleCategory(
    id: string,
    enabled: boolean
  ): Promise<{
    ok: boolean;
    categories: WebsiteCategory[];
  }> {
    const categories = await this.getCategories();
    const next = categories.map((cat) =>
      cat.id === id ? { ...cat, enabled, updatedAt: Date.now() } : cat
    );
    await storageService.set(STORAGE_KEYS.WEBSITE_CATEGORIES, next);
    return { ok: true, categories: next };
  }

  /**
   * Deletes a category and deterministically reassigns associated domains to Uncategorized (null),
   * never deleting user-created domain rules.
   */
  async deleteCategory(id: string): Promise<{
    ok: boolean;
    categories: WebsiteCategory[];
    domains: WebsiteRuleEntry[];
  }> {
    const { categories, domains } = await this.getAll();
    const nextCategories = categories.filter((c) => c.id !== id);
    const now = Date.now();
    const nextDomains = domains.map((d) =>
      d.categoryId === id ? { ...d, categoryId: null, updatedAt: now } : d
    );

    await storageService.setMany({
      [STORAGE_KEYS.WEBSITE_CATEGORIES]: nextCategories,
      [STORAGE_KEYS.WEBSITE_RULES]: nextDomains,
    });

    return { ok: true, categories: nextCategories, domains: nextDomains };
  }

  async addDomain(input: {
    hostname: string;
    includeSubdomains?: boolean;
    categoryId?: string | null;
    enabled?: boolean;
  }): Promise<{
    ok: boolean;
    domains: WebsiteRuleEntry[];
    domain?: WebsiteRuleEntry;
    error?: string;
  }> {
    const { categories, domains } = await this.getAll();
    const hostname = normalizeDomainHostname(input.hostname);

    if (!hostname) {
      return {
        ok: false,
        domains,
        error: 'Enter a valid domain such as example.com (no wildcards or regex).',
      };
    }

    if (domains.some((d) => d.hostname === hostname)) {
      return {
        ok: false,
        domains,
        error: `${hostname} is already in your website blocklist.`,
      };
    }

    if (domains.length >= WEBSITE_LIMITS.MAX_DOMAIN_RULES) {
      return {
        ok: false,
        domains,
        error: `Domain limit of ${WEBSITE_LIMITS.MAX_DOMAIN_RULES} entries reached.`,
      };
    }

    const validCategoryIds = new Set(categories.map((c) => c.id));
    const categoryId =
      input.categoryId && validCategoryIds.has(input.categoryId)
        ? input.categoryId
        : null;

    const usedRuleIds = new Set(domains.map((d) => d.ruleId));
    const now = Date.now();

    const created: WebsiteRuleEntry = {
      id: generateId('dom'),
      ruleId: allocateNextRuleId(usedRuleIds),
      hostname,
      includeSubdomains: input.includeSubdomains ?? true,
      categoryId,
      enabled: input.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    };

    const next = [created, ...domains];
    await storageService.set(STORAGE_KEYS.WEBSITE_RULES, next);
    return { ok: true, domains: next, domain: created };
  }

  async updateDomain(
    id: string,
    patch: {
      hostname?: string;
      includeSubdomains?: boolean;
      categoryId?: string | null;
      enabled?: boolean;
    }
  ): Promise<{
    ok: boolean;
    domains: WebsiteRuleEntry[];
    error?: string;
  }> {
    const { categories, domains } = await this.getAll();
    const existing = domains.find((d) => d.id === id);
    if (!existing) {
      return { ok: false, domains, error: 'Domain rule not found.' };
    }

    let nextHostname = existing.hostname;
    if (patch.hostname !== undefined) {
      const normalized = normalizeDomainHostname(patch.hostname);
      if (!normalized) {
        return {
          ok: false,
          domains,
          error: 'Enter a valid domain such as example.com.',
        };
      }
      if (domains.some((d) => d.id !== id && d.hostname === normalized)) {
        return {
          ok: false,
          domains,
          error: `${normalized} is already in your website blocklist.`,
        };
      }
      nextHostname = normalized;
    }

    const validCategoryIds = new Set(categories.map((c) => c.id));
    const nextCategoryId =
      patch.categoryId !== undefined
        ? patch.categoryId && validCategoryIds.has(patch.categoryId)
          ? patch.categoryId
          : null
        : existing.categoryId;

    const next = domains.map((entry) =>
      entry.id === id
        ? {
            ...entry,
            hostname: nextHostname,
            includeSubdomains: patch.includeSubdomains ?? entry.includeSubdomains,
            categoryId: nextCategoryId,
            enabled: patch.enabled ?? entry.enabled,
            updatedAt: Date.now(),
          }
        : entry
    );

    await storageService.set(STORAGE_KEYS.WEBSITE_RULES, next);
    return { ok: true, domains: next };
  }

  async toggleDomain(id: string, enabled: boolean): Promise<{
    ok: boolean;
    domains: WebsiteRuleEntry[];
  }> {
    const result = await this.updateDomain(id, { enabled });
    return { ok: result.ok, domains: result.domains };
  }

  async removeDomain(id: string): Promise<{
    ok: boolean;
    domains: WebsiteRuleEntry[];
  }> {
    const domains = await this.getDomains();
    const next = domains.filter((d) => d.id !== id);
    await storageService.set(STORAGE_KEYS.WEBSITE_RULES, next);
    return { ok: true, domains: next };
  }

  async addWhitelistEntry(input: {
    hostname: string;
    includeSubdomains?: boolean;
    enabled?: boolean;
  }): Promise<{
    ok: boolean;
    whitelist: WebsiteWhitelistEntry[];
    entry?: WebsiteWhitelistEntry;
    error?: string;
  }> {
    const whitelist = await this.getWhitelist();
    const hostname = normalizeDomainHostname(input.hostname);

    if (!hostname) {
      return {
        ok: false,
        whitelist,
        error: 'Enter a valid domain such as example.com.',
      };
    }

    if (whitelist.some((w) => w.hostname === hostname)) {
      return {
        ok: false,
        whitelist,
        error: `${hostname} is already in the website whitelist.`,
      };
    }

    if (whitelist.length >= WEBSITE_LIMITS.MAX_WHITELIST_RULES) {
      return {
        ok: false,
        whitelist,
        error: `Whitelist limit of ${WEBSITE_LIMITS.MAX_WHITELIST_RULES} entries reached.`,
      };
    }

    const usedRuleIds = new Set(whitelist.map((w) => w.ruleId));
    const now = Date.now();
    const created: WebsiteWhitelistEntry = {
      id: generateId('wl'),
      ruleId: allocateNextRuleId(usedRuleIds),
      hostname,
      includeSubdomains: input.includeSubdomains ?? true,
      enabled: input.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    };

    const next = [created, ...whitelist];
    await storageService.set(STORAGE_KEYS.WEBSITE_WHITELIST, next);
    return { ok: true, whitelist: next, entry: created };
  }

  async updateWhitelistEntry(
    id: string,
    patch: {
      includeSubdomains?: boolean;
      enabled?: boolean;
    }
  ): Promise<{
    ok: boolean;
    whitelist: WebsiteWhitelistEntry[];
  }> {
    const whitelist = await this.getWhitelist();
    const next = whitelist.map((entry) =>
      entry.id === id
        ? {
            ...entry,
            includeSubdomains: patch.includeSubdomains ?? entry.includeSubdomains,
            enabled: patch.enabled ?? entry.enabled,
            updatedAt: Date.now(),
          }
        : entry
    );
    await storageService.set(STORAGE_KEYS.WEBSITE_WHITELIST, next);
    return { ok: true, whitelist: next };
  }

  async removeWhitelistEntry(id: string): Promise<{
    ok: boolean;
    whitelist: WebsiteWhitelistEntry[];
  }> {
    const whitelist = await this.getWhitelist();
    const next = whitelist.filter((w) => w.id !== id);
    await storageService.set(STORAGE_KEYS.WEBSITE_WHITELIST, next);
    return { ok: true, whitelist: next };
  }

  async exportData(): Promise<WebsiteRuleExport> {
    const { categories, domains, whitelist } = await this.getAll();
    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      categories,
      domains,
      whitelist,
    };
  }

  async importData(
    rawJson: string,
    mode: 'merge' | 'replace'
  ): Promise<WebsiteImportResult> {
    const current = await this.getAll();

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return {
        ok: false,
        categoriesAdded: 0,
        domainsAdded: 0,
        whitelistAdded: 0,
        skippedCount: 0,
        ...current,
        error: 'Invalid JSON file format.',
      };
    }

    if (!parsed || typeof parsed !== 'object') {
      return {
        ok: false,
        categoriesAdded: 0,
        domainsAdded: 0,
        whitelistAdded: 0,
        skippedCount: 0,
        ...current,
        error: 'Website protection backup must be a JSON object.',
      };
    }

    const record = parsed as Partial<WebsiteRuleExport>;
    if (record.schemaVersion !== 1 || !Array.isArray(record.domains)) {
      return {
        ok: false,
        categoriesAdded: 0,
        domainsAdded: 0,
        whitelistAdded: 0,
        skippedCount: 0,
        ...current,
        error: 'Unsupported backup schema or missing domains array.',
      };
    }

    const importedCategories = validateCategoryList(record.categories ?? []);
    const importedCategoryIdSet = new Set(importedCategories.map((c) => c.id));
    const importedDomains = validateWebsiteRuleList(record.domains, importedCategoryIdSet);
    const importedWhitelist = validateWebsiteWhitelistList(record.whitelist ?? []);

    if (mode === 'replace') {
      await storageService.setMany({
        [STORAGE_KEYS.WEBSITE_CATEGORIES]: importedCategories,
        [STORAGE_KEYS.WEBSITE_RULES]: importedDomains,
        [STORAGE_KEYS.WEBSITE_WHITELIST]: importedWhitelist,
      });

      const totalRaw =
        (Array.isArray(record.categories) ? record.categories.length : 0) +
        record.domains.length +
        (Array.isArray(record.whitelist) ? record.whitelist.length : 0);
      const kept =
        importedCategories.length + importedDomains.length + importedWhitelist.length;

      return {
        ok: true,
        categoriesAdded: importedCategories.length,
        domainsAdded: importedDomains.length,
        whitelistAdded: importedWhitelist.length,
        skippedCount: Math.max(0, totalRaw - kept),
        categories: importedCategories,
        domains: importedDomains,
        whitelist: importedWhitelist,
      };
    }

    // Merge mode: remap category IDs cleanly when matching existing category names.
    const nextCategories = [...current.categories];
    const existingCatByName = new Map<string, string>();
    for (const c of nextCategories) {
      existingCatByName.set(c.name.toLowerCase(), c.id);
    }

    const catIdRemap = new Map<string, string>();
    let categoriesAdded = 0;

    for (const impCat of importedCategories) {
      const existingId = existingCatByName.get(impCat.name.toLowerCase());
      if (existingId) {
        catIdRemap.set(impCat.id, existingId);
      } else if (nextCategories.length < WEBSITE_LIMITS.MAX_CATEGORIES) {
        const safeId = nextCategories.some((c) => c.id === impCat.id)
          ? generateId('cat')
          : impCat.id;
        catIdRemap.set(impCat.id, safeId);
        existingCatByName.set(impCat.name.toLowerCase(), safeId);
        nextCategories.push({ ...impCat, id: safeId });
        categoriesAdded += 1;
      }
    }

    const nextDomains = [...current.domains];
    const existingDomainHosts = new Set(nextDomains.map((d) => d.hostname));
    const usedDomainRuleIds = new Set(nextDomains.map((d) => d.ruleId));
    let domainsAdded = 0;

    for (const impDom of importedDomains) {
      if (nextDomains.length >= WEBSITE_LIMITS.MAX_DOMAIN_RULES) {
        break;
      }
      if (existingDomainHosts.has(impDom.hostname)) {
        continue;
      }
      existingDomainHosts.add(impDom.hostname);
      const mappedCatId =
        impDom.categoryId !== null
          ? (catIdRemap.get(impDom.categoryId) ?? null)
          : null;
      nextDomains.push({
        ...impDom,
        id: nextDomains.some((d) => d.id === impDom.id) ? generateId('dom') : impDom.id,
        ruleId: allocateNextRuleId(usedDomainRuleIds),
        categoryId: mappedCatId,
      });
      domainsAdded += 1;
    }

    const nextWhitelist = [...current.whitelist];
    const existingWhitelistHosts = new Set(nextWhitelist.map((w) => w.hostname));
    const usedWhitelistRuleIds = new Set(nextWhitelist.map((w) => w.ruleId));
    let whitelistAdded = 0;

    for (const impWl of importedWhitelist) {
      if (nextWhitelist.length >= WEBSITE_LIMITS.MAX_WHITELIST_RULES) {
        break;
      }
      if (existingWhitelistHosts.has(impWl.hostname)) {
        continue;
      }
      existingWhitelistHosts.add(impWl.hostname);
      nextWhitelist.push({
        ...impWl,
        id: nextWhitelist.some((w) => w.id === impWl.id) ? generateId('wl') : impWl.id,
        ruleId: allocateNextRuleId(usedWhitelistRuleIds),
      });
      whitelistAdded += 1;
    }

    await storageService.setMany({
      [STORAGE_KEYS.WEBSITE_CATEGORIES]: nextCategories,
      [STORAGE_KEYS.WEBSITE_RULES]: nextDomains,
      [STORAGE_KEYS.WEBSITE_WHITELIST]: nextWhitelist,
    });

    const totalRaw =
      (Array.isArray(record.categories) ? record.categories.length : 0) +
      record.domains.length +
      (Array.isArray(record.whitelist) ? record.whitelist.length : 0);

    return {
      ok: true,
      categoriesAdded,
      domainsAdded,
      whitelistAdded,
      skippedCount: Math.max(0, totalRaw - (categoriesAdded + domainsAdded + whitelistAdded)),
      categories: nextCategories,
      domains: nextDomains,
      whitelist: nextWhitelist,
    };
  }

  async resetWebsiteData(): Promise<void> {
    await storageService.setMany({
      [STORAGE_KEYS.WEBSITE_CATEGORIES]: [],
      [STORAGE_KEYS.WEBSITE_RULES]: [],
      [STORAGE_KEYS.WEBSITE_WHITELIST]: [],
    });
  }
}

export const websiteRepository = new WebsiteRepository();
