import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildNativeDnrRule } from '../background/dnr-rule-manager';
import {
  extractHostnameFromUrl,
  matchesDomainRule,
  normalizeDomainHostname,
  websiteProtectionEngine,
} from '../engine/website-protection-engine';
import { STORAGE_KEYS, WEBSITE_LIMITS } from '../shared/constants';
import type {
  WebsiteCategory,
  WebsiteRuleEntry,
  WebsiteWhitelistEntry,
} from '../shared/types';
import {
  allocateNextRuleId,
  migrateLegacyWhitelistNonDestructively,
  validateCategoryList,
  validateWebsiteRuleList,
} from '../storage/website-repository';

describe('Hostname Validation & IDN/Punycode Normalization', () => {
  it('normalizes valid domains and URLs case-insensitively', () => {
    assert.equal(normalizeDomainHostname('EXAMPLE.COM'), 'example.com');
    assert.equal(normalizeDomainHostname('  Example.Org. '), 'example.org');
    assert.equal(
      normalizeDomainHostname('https://Sub.Example.COM:8443/path?x=1'),
      'sub.example.com'
    );
    assert.equal(normalizeDomainHostname('http://example.com/search'), 'example.com');
  });

  it('normalizes Unicode IDN domains to canonical ASCII Punycode consistently', () => {
    const unicodeForm = normalizeDomainHostname('MÜNCHEN.de');
    const punycodeForm = normalizeDomainHostname('xn--mnchen-3ya.de');
    assert.equal(unicodeForm, 'xn--mnchen-3ya.de');
    assert.equal(unicodeForm, punycodeForm);
  });

  it('rejects arbitrary regexes, wildcards, schemes, credentials, and IP literals', () => {
    assert.equal(normalizeDomainHostname('*.example.com'), null);
    assert.equal(normalizeDomainHostname('^example\\.com$'), null);
    assert.equal(normalizeDomainHostname('example.(com|org)'), null);
    assert.equal(normalizeDomainHostname('example.com/path*'), null);
    assert.equal(normalizeDomainHostname('localhost'), null);
    assert.equal(normalizeDomainHostname('com'), null);
    assert.equal(normalizeDomainHostname('user@example.com'), null);
    assert.equal(normalizeDomainHostname('javascript:alert(1)'), null);
    assert.equal(normalizeDomainHostname('file:///etc/hosts'), null);
    assert.equal(normalizeDomainHostname('192.168.1.1'), null);
    assert.equal(normalizeDomainHostname('[::1]'), null);
    assert.equal(normalizeDomainHostname(''), null);
    assert.equal(normalizeDomainHostname('bad host.com'), null);
  });

  it('extracts hostnames strictly from HTTP/HTTPS URLs', () => {
    assert.equal(
      extractHostnameFromUrl('https://docs.example.com/guide'),
      'docs.example.com'
    );
    assert.equal(extractHostnameFromUrl('chrome-extension://abc/blocked.html'), null);
    assert.equal(extractHostnameFromUrl('moz-extension://abc/blocked.html'), null);
    assert.equal(extractHostnameFromUrl('about:blank'), null);
  });
});

describe('Domain Matching & Subdomain Semantics', () => {
  it('matches exact host only when includeSubdomains is false', () => {
    assert.equal(matchesDomainRule('example.com', 'example.com', false), true);
    assert.equal(matchesDomainRule('sub.example.com', 'example.com', false), false);
    assert.equal(matchesDomainRule('notexample.com', 'example.com', false), false);
    assert.equal(
      matchesDomainRule('example.com.evil.test', 'example.com', false),
      false
    );
  });

  it('matches exact host and subdomains without unsafe substring collisions', () => {
    assert.equal(matchesDomainRule('example.com', 'example.com', true), true);
    assert.equal(matchesDomainRule('sub.example.com', 'example.com', true), true);
    assert.equal(matchesDomainRule('deep.sub.example.com', 'example.com', true), true);
    assert.equal(matchesDomainRule('notexample.com', 'example.com', true), false);
    assert.equal(
      matchesDomainRule('example.com.evil.test', 'example.com', true),
      false
    );
  });
});

describe('WebsiteProtectionEngine Evaluation & Whitelist Precedence', () => {
  const categories: WebsiteCategory[] = [
    {
      id: 'cat_restricted',
      name: 'Restricted Websites',
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'cat_paused',
      name: 'Custom Category',
      enabled: false,
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];

  const domains: WebsiteRuleEntry[] = [
    {
      id: 'dom_1',
      ruleId: 1,
      hostname: 'example.com',
      includeSubdomains: true,
      categoryId: 'cat_restricted',
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'dom_2',
      ruleId: 2,
      hostname: 'example.org',
      includeSubdomains: false,
      categoryId: null,
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'dom_paused_cat',
      ruleId: 3,
      hostname: 'pausedcat.example.net',
      includeSubdomains: true,
      categoryId: 'cat_paused',
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];

  const whitelist: WebsiteWhitelistEntry[] = [
    {
      id: 'wl_1',
      ruleId: 1,
      hostname: 'docs.example.com',
      includeSubdomains: false,
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];

  it('blocks exact, subdomain, and uncategorized active domains accurately', () => {
    const resExact = websiteProtectionEngine.evaluateUrl({
      url: 'https://example.com/home',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(resExact.action, 'block');
    assert.equal(resExact.matchedCategory, 'Restricted Websites');

    const resSub = websiteProtectionEngine.evaluateUrl({
      url: 'http://media.example.com/page',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(resSub.action, 'block');

    const resExactOnly = websiteProtectionEngine.evaluateUrl({
      url: 'https://example.org/test',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(resExactOnly.action, 'block');
    assert.equal(resExactOnly.matchedCategory, 'Uncategorized');

    const resExactOnlySub = websiteProtectionEngine.evaluateUrl({
      url: 'https://sub.example.org/test',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(resExactOnlySub.action, 'allow');
  });

  it('never blocks unrelated or lookalike hostnames', () => {
    for (const url of [
      'https://notexample.com/',
      'https://example.com.evil.test/',
      'https://anotherdomain.org/',
    ]) {
      const res = websiteProtectionEngine.evaluateUrl({
        url,
        websiteProtectionEnabled: true,
        categories,
        domains,
        whitelist,
      });
      assert.equal(res.action, 'allow');
    }
  });

  it('gives enabled whitelist rules explicit precedence without over-allowing lookalikes', () => {
    const allowed = websiteProtectionEngine.evaluateUrl({
      url: 'https://docs.example.com/guide',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(allowed.action, 'allow');
    assert.equal(allowed.reason, 'whitelisted');

    // Exact whitelist does not whitelist subdomains of docs.example.com
    const subOfExactWl = websiteProtectionEngine.evaluateUrl({
      url: 'https://sub.docs.example.com/guide',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(subOfExactWl.action, 'block');
  });

  it('respects category enable/disable and master switch', () => {
    const pausedCat = websiteProtectionEngine.evaluateUrl({
      url: 'https://pausedcat.example.net/',
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });
    assert.equal(pausedCat.action, 'allow');

    const masterOff = websiteProtectionEngine.evaluateUrl({
      url: 'https://example.com/',
      websiteProtectionEnabled: false,
      categories,
      domains,
      whitelist,
    });
    assert.equal(masterOff.action, 'allow');
    assert.equal(masterOff.reason, 'website_protection_disabled');
  });
});

describe('DNR Compilation, Priorities, Storage Migration & Key Preservation', () => {
  it('compiles deterministic DNR specs with higher allow priority and bounded rule IDs', () => {
    const categories: WebsiteCategory[] = [
      {
        id: 'c1',
        name: 'Restricted Websites',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const domains: WebsiteRuleEntry[] = [
      {
        id: 'd_sub',
        ruleId: 1,
        hostname: 'example.com',
        includeSubdomains: true,
        categoryId: 'c1',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'd_exact',
        ruleId: 2,
        hostname: 'example.org',
        includeSubdomains: false,
        categoryId: null,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const whitelist: WebsiteWhitelistEntry[] = [
      {
        id: 'w1',
        ruleId: 1,
        hostname: 'docs.example.com',
        includeSubdomains: false,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ];

    const { specs } = websiteProtectionEngine.compileDesiredDnrSpecs({
      websiteProtectionEnabled: true,
      categories,
      domains,
      whitelist,
    });

    // 2 allow rules (http+https) + 1 subdomain block rule + 2 exact block rules = 5 specs
    assert.equal(specs.length, 5);

    const allowRules = specs.filter((s) => s.actionType === 'allow');
    const blockRules = specs.filter((s) => s.actionType === 'redirect');
    assert.equal(allowRules.length, 2);
    assert.equal(blockRules.length, 3);

    for (const s of specs) {
      assert.ok(s.id >= WEBSITE_LIMITS.MIN_DYNAMIC_RULE_ID);
      assert.ok(s.id <= WEBSITE_LIMITS.MAX_DYNAMIC_RULE_ID);
    }

    for (const allow of allowRules) {
      for (const block of blockRules) {
        assert.ok(allow.priority > block.priority);
      }
    }

    const subSpec = blockRules.find((r) => r.hostname === 'example.com')!;
    assert.equal(subSpec.urlFilter, '||example.com^');
    const redirectNative = buildNativeDnrRule(subSpec, true);
    assert.equal(redirectNative.action.type, 'redirect');
    assert.equal(
      redirectNative.action.redirect?.extensionPath,
      '/blocked.html?host=example.com&cat=Restricted%20Websites'
    );

    const blockFallback = buildNativeDnrRule(subSpec, false);
    assert.equal(blockFallback.action.type, 'block');
  });

  it('allocates collision-free internal rule IDs and validates malformed entries safely', () => {
    const used = new Set<number>([1, 2]);
    assert.equal(allocateNextRuleId(used), 3);

    const cats = validateCategoryList([
      { id: 'c1', name: 'Restricted Websites', enabled: true },
      { id: 'c2', name: 'restricted websites', enabled: true }, // duplicate name dropped
      { id: 'c3', name: '   ', enabled: true }, // empty dropped
    ]);
    assert.equal(cats.length, 1);

    const validatedRules = validateWebsiteRuleList(
      [
        { hostname: 'example.com', ruleId: 99999999, categoryId: 'nonexistent' },
        { hostname: '*.evil.com', ruleId: 5 },
        { hostname: 'EXAMPLE.COM', ruleId: 6 }, // duplicate dropped
      ],
      new Set(cats.map((c) => c.id))
    );
    assert.equal(validatedRules.length, 1);
    assert.equal(validatedRules[0]!.hostname, 'example.com');
    assert.equal(validatedRules[0]!.ruleId, 1); // sanitized from out-of-range ruleId
    assert.equal(validatedRules[0]!.categoryId, null); // orphaned category reassigned safely
  });

  it('performs non-destructive legacy whitelist migration without duplicates', () => {
    const migrated = migrateLegacyWhitelistNonDestructively(
      ['DOCS.EXAMPLE.COM', 'invalid_host', 'example.org'],
      [
        {
          id: 'existing',
          ruleId: 1,
          hostname: 'docs.example.com',
          includeSubdomains: false,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ]
    );
    assert.equal(migrated.length, 2);
    assert.equal(migrated[0]!.hostname, 'docs.example.com');
    assert.equal(migrated[0]!.includeSubdomains, false);
    assert.equal(migrated[1]!.hostname, 'example.org');
    assert.equal(migrated[1]!.ruleId, 2);
  });

  it('preserves existing Phase 1 and Phase 2 internal storage keys', () => {
    assert.equal(STORAGE_KEYS.SETTINGS, 'kafaah_settings_v1');
    assert.equal(STORAGE_KEYS.KEYWORDS, 'kafaah_keywords_v1');
    assert.equal(STORAGE_KEYS.AYAHS, 'kafaah_ayahs_v1');
  });
});
