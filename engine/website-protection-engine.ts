import { WEBSITE_LIMITS } from '../shared/constants';
import type {
  WebsiteCategory,
  WebsiteRuleEntry,
  WebsiteWhitelistEntry,
} from '../shared/types';

const DISALLOWED_INPUT_CHARS_RE = /[\s*?\\^$()[\]{}|+,;]/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_LABEL_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

export interface CompiledDnrRuleSpec {
  id: number;
  priority: number;
  actionType: 'redirect' | 'allow';
  redirectPath?: string;
  urlFilter: string;
  isUrlFilterCaseSensitive: false;
  resourceTypes: ['main_frame'];
  sourceEntryId: string;
  sourceKind: 'block' | 'whitelist';
  hostname: string;
  categoryName?: string;
}

export interface WebsiteEvaluationInput {
  url: string;
  websiteProtectionEnabled: boolean;
  categories: WebsiteCategory[];
  domains: WebsiteRuleEntry[];
  whitelist: WebsiteWhitelistEntry[];
}

export interface WebsiteEvaluationResult {
  action: 'block' | 'allow';
  reason:
    | 'website_protection_disabled'
    | 'non_http_url'
    | 'whitelisted'
    | 'blocked_domain'
    | 'no_matching_rule';
  requestHost?: string;
  matchedRule?: WebsiteRuleEntry;
  matchedWhitelist?: WebsiteWhitelistEntry;
  matchedCategory?: string;
}

/**
 * Validates and normalizes user-provided domain or URL input into a canonical lowercase
 * ASCII/punycode hostname (e.g. "MÜNCHEN.de" -> "xn--mnchen-3ya.de").
 * Rejects regexes, wildcards, substring tokens, single-label strings, and IP literals.
 */
export function normalizeDomainHostname(rawInput: string): string | null {
  if (typeof rawInput !== 'string') {
    return null;
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  // Reject wildcard/regex characters or whitespace inside input.
  if (trimmed.includes('@') || trimmed.startsWith('.')) {
    return null;
  }

  // Extract authority/host part before checking regex chars in path/query if a full URL was pasted.
  let parsed: URL;
  if (trimmed.includes('://')) {
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
  } else {
    // Reject obvious regex/wildcard attempts when entering bare domain/pattern input.
    if (DISALLOWED_INPUT_CHARS_RE.test(trimmed)) {
      return null;
    }
    try {
      parsed = new URL(`https://${trimmed}`);
    } catch {
      return null;
    }
  }

  const canonical = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!canonical || canonical.length > 253) {
    return null;
  }

  if (canonical.startsWith('[') || IPV4_LITERAL_RE.test(canonical)) {
    return null;
  }

  const labels = canonical.split('.');
  if (labels.length < 2) {
    return null;
  }

  for (const label of labels) {
    if (!DNS_LABEL_RE.test(label)) {
      return null;
    }
  }

  const tld = labels[labels.length - 1];
  if (!tld || !TLD_LABEL_RE.test(tld)) {
    return null;
  }

  return canonical;
}

/**
 * Extracts a canonical lowercase ASCII/punycode hostname from an HTTP/HTTPS URL.
 * Returns null for non-HTTP(S) schemes (e.g. chrome-extension://, moz-extension://, file://).
 */
export function extractHostnameFromUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    return hostname || null;
  } catch {
    return null;
  }
}

/**
 * Deterministic exact or subdomain hostname comparison.
 * Never performs unsafe substring checks ("notexample.com" does not match "example.com";
 * "example.com.evil.test" does not match "example.com").
 */
export function matchesDomainRule(
  requestHost: string,
  ruleHost: string,
  includeSubdomains: boolean
): boolean {
  const normalizedRequest = requestHost.toLowerCase().replace(/\.+$/, '');
  const normalizedRule = ruleHost.toLowerCase().replace(/\.+$/, '');

  if (!normalizedRequest || !normalizedRule) {
    return false;
  }

  if (normalizedRequest === normalizedRule) {
    return true;
  }

  if (includeSubdomains) {
    return normalizedRequest.endsWith(`.${normalizedRule}`);
  }

  return false;
}

export class WebsiteProtectionEngine {
  /**
   * Deterministic URL evaluation matching DNR priority semantics:
   * 1. Website protection disabled -> allow
   * 2. Non-HTTP(S) URL -> allow
   * 3. Enabled whitelist entry matches -> allow (explicit precedence over block rules)
   * 4. Active category + enabled block entry matches -> block
   */
  evaluateUrl(input: WebsiteEvaluationInput): WebsiteEvaluationResult {
    if (!input.websiteProtectionEnabled) {
      return { action: 'allow', reason: 'website_protection_disabled' };
    }

    const requestHost = extractHostnameFromUrl(input.url);
    if (!requestHost) {
      return { action: 'allow', reason: 'non_http_url' };
    }

    const matchingWhitelists = input.whitelist
      .filter(
        (entry) =>
          entry.enabled &&
          matchesDomainRule(requestHost, entry.hostname, entry.includeSubdomains)
      )
      .sort((a, b) => {
        const aExact = a.hostname === requestHost ? 1 : 0;
        const bExact = b.hostname === requestHost ? 1 : 0;
        if (aExact !== bExact) {
          return bExact - aExact;
        }
        if (a.hostname.length !== b.hostname.length) {
          return b.hostname.length - a.hostname.length;
        }
        return a.ruleId - b.ruleId;
      });

    if (matchingWhitelists[0]) {
      return {
        action: 'allow',
        reason: 'whitelisted',
        requestHost,
        matchedWhitelist: matchingWhitelists[0],
      };
    }

    const categoryMap = new Map<string, WebsiteCategory>();
    for (const category of input.categories) {
      categoryMap.set(category.id, category);
    }

    const matchingBlocks = input.domains
      .filter((entry) => {
        if (!entry.enabled) {
          return false;
        }
        if (entry.categoryId !== null) {
          const category = categoryMap.get(entry.categoryId);
          if (category && !category.enabled) {
            return false;
          }
        }
        return matchesDomainRule(requestHost, entry.hostname, entry.includeSubdomains);
      })
      .sort((a, b) => {
        const aExact = a.hostname === requestHost ? 1 : 0;
        const bExact = b.hostname === requestHost ? 1 : 0;
        if (aExact !== bExact) {
          return bExact - aExact;
        }
        if (a.hostname.length !== b.hostname.length) {
          return b.hostname.length - a.hostname.length;
        }
        return a.ruleId - b.ruleId;
      });

    const bestBlock = matchingBlocks[0];
    if (bestBlock) {
      const matchedCategory =
        bestBlock.categoryId !== null
          ? categoryMap.get(bestBlock.categoryId)?.name ?? 'Uncategorized'
          : 'Uncategorized';

      return {
        action: 'block',
        reason: 'blocked_domain',
        requestHost,
        matchedRule: bestBlock,
        matchedCategory,
      };
    }

    return {
      action: 'allow',
      reason: 'no_matching_rule',
      requestHost,
    };
  }

  /**
   * Compiles stored domain and whitelist rules into bounded, deterministic DNR rule specs.
   */
  compileDesiredDnrSpecs(params: {
    websiteProtectionEnabled: boolean;
    categories: WebsiteCategory[];
    domains: WebsiteRuleEntry[];
    whitelist: WebsiteWhitelistEntry[];
    maxDynamicRules?: number;
  }): {
    specs: CompiledDnrRuleSpec[];
    truncatedCount: number;
  } {
    if (!params.websiteProtectionEnabled) {
      return { specs: [], truncatedCount: 0 };
    }

    const categoryMap = new Map<string, WebsiteCategory>();
    for (const category of params.categories) {
      categoryMap.set(category.id, category);
    }

    const allowSpecs: CompiledDnrRuleSpec[] = [];
    const seenIds = new Set<number>();

    for (const entry of params.whitelist) {
      if (!entry.enabled) {
        continue;
      }
      const canonicalHost = normalizeDomainHostname(entry.hostname);
      if (!canonicalHost) {
        continue;
      }

      const baseId = WEBSITE_LIMITS.ALLOW_RULE_ID_OFFSET + entry.ruleId * 2;
      if (
        baseId < WEBSITE_LIMITS.ALLOW_RULE_ID_OFFSET ||
        baseId + 1 > WEBSITE_LIMITS.MAX_DYNAMIC_RULE_ID
      ) {
        continue;
      }

      if (entry.includeSubdomains) {
        if (!seenIds.has(baseId)) {
          seenIds.add(baseId);
          allowSpecs.push({
            id: baseId,
            priority: WEBSITE_LIMITS.ALLOW_RULE_PRIORITY,
            actionType: 'allow',
            urlFilter: `||${canonicalHost}^`,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame'],
            sourceEntryId: entry.id,
            sourceKind: 'whitelist',
            hostname: canonicalHost,
          });
        }
      } else {
        const httpId = baseId;
        const httpsId = baseId + 1;
        if (!seenIds.has(httpId)) {
          seenIds.add(httpId);
          allowSpecs.push({
            id: httpId,
            priority: WEBSITE_LIMITS.ALLOW_RULE_PRIORITY,
            actionType: 'allow',
            urlFilter: `|http://${canonicalHost}^`,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame'],
            sourceEntryId: entry.id,
            sourceKind: 'whitelist',
            hostname: canonicalHost,
          });
        }
        if (!seenIds.has(httpsId)) {
          seenIds.add(httpsId);
          allowSpecs.push({
            id: httpsId,
            priority: WEBSITE_LIMITS.ALLOW_RULE_PRIORITY,
            actionType: 'allow',
            urlFilter: `|https://${canonicalHost}^`,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame'],
            sourceEntryId: entry.id,
            sourceKind: 'whitelist',
            hostname: canonicalHost,
          });
        }
      }
    }

    const blockSpecs: CompiledDnrRuleSpec[] = [];
    for (const entry of params.domains) {
      if (!entry.enabled) {
        continue;
      }

      let categoryName = 'Uncategorized';
      if (entry.categoryId !== null) {
        const category = categoryMap.get(entry.categoryId);
        if (category) {
          if (!category.enabled) {
            continue;
          }
          categoryName = category.name;
        }
      }

      const canonicalHost = normalizeDomainHostname(entry.hostname);
      if (!canonicalHost) {
        continue;
      }

      const baseId = WEBSITE_LIMITS.BLOCK_RULE_ID_OFFSET + entry.ruleId * 2;
      if (
        baseId < WEBSITE_LIMITS.BLOCK_RULE_ID_OFFSET ||
        baseId + 1 >= WEBSITE_LIMITS.ALLOW_RULE_ID_OFFSET
      ) {
        continue;
      }

      const redirectPath = `/blocked.html?host=${encodeURIComponent(canonicalHost)}&cat=${encodeURIComponent(categoryName)}`;

      if (entry.includeSubdomains) {
        if (!seenIds.has(baseId)) {
          seenIds.add(baseId);
          blockSpecs.push({
            id: baseId,
            priority: WEBSITE_LIMITS.SUBDOMAIN_BLOCK_RULE_PRIORITY,
            actionType: 'redirect',
            redirectPath,
            urlFilter: `||${canonicalHost}^`,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame'],
            sourceEntryId: entry.id,
            sourceKind: 'block',
            hostname: canonicalHost,
            categoryName,
          });
        }
      } else {
        const httpId = baseId;
        const httpsId = baseId + 1;
        if (!seenIds.has(httpId)) {
          seenIds.add(httpId);
          blockSpecs.push({
            id: httpId,
            priority: WEBSITE_LIMITS.EXACT_BLOCK_RULE_PRIORITY,
            actionType: 'redirect',
            redirectPath,
            urlFilter: `|http://${canonicalHost}^`,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame'],
            sourceEntryId: entry.id,
            sourceKind: 'block',
            hostname: canonicalHost,
            categoryName,
          });
        }
        if (!seenIds.has(httpsId)) {
          seenIds.add(httpsId);
          blockSpecs.push({
            id: httpsId,
            priority: WEBSITE_LIMITS.EXACT_BLOCK_RULE_PRIORITY,
            actionType: 'redirect',
            redirectPath,
            urlFilter: `|https://${canonicalHost}^`,
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame'],
            sourceEntryId: entry.id,
            sourceKind: 'block',
            hostname: canonicalHost,
            categoryName,
          });
        }
      }
    }

    // Prioritize keeping allow rules intact first if approaching dynamic rule quota.
    const combined = [...allowSpecs, ...blockSpecs];
    const maxRules = params.maxDynamicRules ?? 5000;
    if (combined.length <= maxRules) {
      return { specs: combined, truncatedCount: 0 };
    }

    return {
      specs: combined.slice(0, maxRules),
      truncatedCount: combined.length - maxRules,
    };
  }
}

export const websiteProtectionEngine = new WebsiteProtectionEngine();
