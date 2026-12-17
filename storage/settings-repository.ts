import { validateInterventionSettings } from '../intervention/intervention-validator';
import { validateProtectionLockSettings } from '../protection-lock/protection-lock-validator';
import {
  DEFAULT_INTERVENTION_SETTINGS,
  DEFAULT_PROTECTION_LOCK_SETTINGS,
  DEFAULT_SETTINGS,
  LIMITS,
  STORAGE_KEYS,
} from '../shared/constants';
import type {
  BlockingMode,
  ExtensionSettings,
  InterventionSettings,
} from '../shared/types';
import { storageService } from './storage-service';

const VALID_HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^localhost$/i;

function isValidBlockingMode(value: unknown): value is BlockingMode {
  return value === 'block_page' || value === 'go_back';
}

/**
 * Normalizes and validates a user-supplied domain or URL into a canonical lowercase hostname.
 * Rejects empty strings, wildcards, IP-obfuscated fragments, and arbitrary substring tokens.
 */
export function normalizeWhitelistHostname(rawInput: string): string | null {
  if (typeof rawInput !== 'string') {
    return null;
  }

  const trimmed = rawInput.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  let candidateHost = trimmed;
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      candidateHost = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    // Strip optional path/query/port if pasted without scheme (e.g. "example.com/path").
    try {
      const parsed = new URL(`https://${trimmed}`);
      candidateHost = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  // Strip trailing dot and leading www. normalization stays explicit (exact + subdomain match).
  candidateHost = candidateHost.replace(/\.+$/, '');

  if (!VALID_HOSTNAME_RE.test(candidateHost)) {
    return null;
  }

  return candidateHost;
}

/**
 * Safe hostname-based whitelist evaluation.
 * Matches only the exact hostname or valid subdomains (e.g. "sub.example.com" matches "example.com"),
 * never unsafe substrings (e.g. "badexample.com" will NOT match "example.com").
 */
export function isUrlWhitelisted(rawUrl: string, whitelist: string[]): boolean {
  if (!rawUrl || whitelist.length === 0) {
    return false;
  }

  let hostname: string;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return false;
  }

  for (const entry of whitelist) {
    const normalizedEntry = normalizeWhitelistHostname(entry);
    if (!normalizedEntry) {
      continue;
    }

    if (hostname === normalizedEntry || hostname.endsWith(`.${normalizedEntry}`)) {
      return true;
    }
  }

  return false;
}

export function validateSettings(raw: unknown): ExtensionSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_SETTINGS,
      intervention: { ...DEFAULT_INTERVENTION_SETTINGS },
      protectionLock: { ...DEFAULT_PROTECTION_LOCK_SETTINGS },
    };
  }

  const record = raw as Record<string, unknown>;

  const whitelistSet = new Set<string>();
  if (Array.isArray(record.whitelist)) {
    for (const item of record.whitelist) {
      if (whitelistSet.size >= LIMITS.MAX_WHITELIST_ENTRIES) {
        break;
      }
      if (typeof item === 'string') {
        const host = normalizeWhitelistHostname(item);
        if (host) {
          whitelistSet.add(host);
        }
      }
    }
  }

  return {
    protectionEnabled:
      typeof record.protectionEnabled === 'boolean'
        ? record.protectionEnabled
        : DEFAULT_SETTINGS.protectionEnabled,
    searchProtectionEnabled:
      typeof record.searchProtectionEnabled === 'boolean'
        ? record.searchProtectionEnabled
        : DEFAULT_SETTINGS.searchProtectionEnabled,
    pageProtectionEnabled:
      typeof record.pageProtectionEnabled === 'boolean'
        ? record.pageProtectionEnabled
        : DEFAULT_SETTINGS.pageProtectionEnabled,
    websiteProtectionEnabled:
      typeof record.websiteProtectionEnabled === 'boolean'
        ? record.websiteProtectionEnabled
        : DEFAULT_SETTINGS.websiteProtectionEnabled,
    defaultBlockingMode: isValidBlockingMode(record.defaultBlockingMode)
      ? record.defaultBlockingMode
      : DEFAULT_SETTINGS.defaultBlockingMode,
    diagnosticsEnabled:
      typeof record.diagnosticsEnabled === 'boolean'
        ? record.diagnosticsEnabled
        : DEFAULT_SETTINGS.diagnosticsEnabled,
    whitelist: Array.from(whitelistSet),
    intervention: validateInterventionSettings(record.intervention),
    protectionLock: validateProtectionLockSettings(record.protectionLock),
  };
}

class SettingsRepository {
  async getSettings(): Promise<ExtensionSettings> {
    const raw = await storageService.get<unknown>(STORAGE_KEYS.SETTINGS, null);
    return validateSettings(raw);
  }

  async ensureInitialized(): Promise<ExtensionSettings> {
    const raw = await storageService.get<unknown>(STORAGE_KEYS.SETTINGS, null);
    if (raw === null) {
      const initial: ExtensionSettings = {
        ...DEFAULT_SETTINGS,
        intervention: { ...DEFAULT_INTERVENTION_SETTINGS },
        protectionLock: { ...DEFAULT_PROTECTION_LOCK_SETTINGS },
      };
      await storageService.set(STORAGE_KEYS.SETTINGS, initial);
      return initial;
    }
    const validated = validateSettings(raw);
    return validated;
  }

  async updateSettings(
    partial: Partial<ExtensionSettings>
  ): Promise<ExtensionSettings> {
    const current = await this.getSettings();
    const merged = validateSettings({
      ...current,
      ...partial,
      intervention: partial.intervention
        ? { ...current.intervention, ...partial.intervention }
        : current.intervention,
      protectionLock: partial.protectionLock
        ? { ...current.protectionLock, ...partial.protectionLock }
        : current.protectionLock,
    });
    await storageService.set(STORAGE_KEYS.SETTINGS, merged);
    return merged;
  }

  async updateInterventionSettings(
    partial: Partial<InterventionSettings>
  ): Promise<ExtensionSettings> {
    const current = await this.getSettings();
    return this.updateSettings({
      intervention: {
        ...current.intervention,
        ...partial,
      },
    });
  }

  async addWhitelistHost(rawHost: string): Promise<{
    ok: boolean;
    settings: ExtensionSettings;
    hostname?: string;
    error?: string;
  }> {
    const hostname = normalizeWhitelistHostname(rawHost);
    const current = await this.getSettings();

    if (!hostname) {
      return {
        ok: false,
        settings: current,
        error: 'Enter a valid domain hostname such as example.com.',
      };
    }

    if (current.whitelist.includes(hostname)) {
      return {
        ok: false,
        settings: current,
        error: `${hostname} is already in the whitelist.`,
      };
    }

    if (current.whitelist.length >= LIMITS.MAX_WHITELIST_ENTRIES) {
      return {
        ok: false,
        settings: current,
        error: `Whitelist limit of ${LIMITS.MAX_WHITELIST_ENTRIES} hosts reached.`,
      };
    }

    const updated = await this.updateSettings({
      whitelist: [...current.whitelist, hostname],
    });

    return { ok: true, settings: updated, hostname };
  }

  async removeWhitelistHost(hostname: string): Promise<ExtensionSettings> {
    const current = await this.getSettings();
    const normalized = normalizeWhitelistHostname(hostname) ?? hostname.toLowerCase();
    return this.updateSettings({
      whitelist: current.whitelist.filter((item) => item !== normalized),
    });
  }

  async resetSettings(): Promise<ExtensionSettings> {
    const resetValue: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      intervention: { ...DEFAULT_INTERVENTION_SETTINGS },
      protectionLock: { ...DEFAULT_PROTECTION_LOCK_SETTINGS },
    };
    await storageService.set(STORAGE_KEYS.SETTINGS, resetValue);
    return resetValue;
  }
}

export const settingsRepository = new SettingsRepository();
