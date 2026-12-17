import type {
  BuiltInRuleCategory,
  BuiltInRuleDefinition,
  BuiltInRulePackMetadata,
} from './built-in-rule-types';

export const BUILT_IN_RULE_PACK_VERSION = '2026.4.0';

export const BUILT_IN_CATEGORY_LABELS: Readonly<
  Record<BuiltInRuleCategory, string>
> = Object.freeze({
  explicit_adult_search: 'Explicit Adult Search Phrases',
  explicit_sexual_content: 'Explicit Sexual Content Phrases',
  fetish_explicit: 'Fetish-related Explicit Phrases',
  high_confidence_adult: 'Other High-confidence Adult Content Phrases',
});

export const BUILT_IN_RULE_PACK_METADATA: Readonly<BuiltInRulePackMetadata> =
  Object.freeze({
    version: BUILT_IN_RULE_PACK_VERSION,
    readOnly: true,
    description:
      'Application-managed, read-only adult protection rules covering explicit adult search, sexual content, and fetish phrases using boundary-aware multi-word phrase matching.',
    categoryLabels: BUILT_IN_CATEGORY_LABELS,
  });

/**
 * Conservative, high-confidence multi-word explicit phrases only.
 * Never includes general standalone words (e.g. girl, hijab, report, evidence, abuse, safety, education)
 * and never uses regexes or broad substring matching.
 */
const RAW_BUILT_IN_RULES: readonly BuiltInRuleDefinition[] = [
  // Explicit Adult Search Phrases
  {
    id: 'bi_search_01',
    phrase: 'watch free porn',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_02',
    phrase: 'free xxx videos',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_03',
    phrase: 'hardcore porn video',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_04',
    phrase: 'hd porn tube',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_05',
    phrase: 'amateur porn video',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_06',
    phrase: 'uncensored hentai video',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_07',
    phrase: 'live sex cam',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_search_08',
    phrase: 'nude girls gallery',
    category: 'explicit_adult_search',
    searchEnabled: true,
    pageEnabled: true,
  },

  // Explicit Sexual Content Phrases
  {
    id: 'bi_explicit_01',
    phrase: 'hardcore sex video',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_02',
    phrase: 'explicit sex tape',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_03',
    phrase: 'oral sex video',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_04',
    phrase: 'anal sex porn',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_05',
    phrase: 'group sex porn',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_06',
    phrase: 'sexually explicit pornographic',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_07',
    phrase: 'leaked nude video',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_explicit_08',
    phrase: 'onlyfans leaked nudes',
    category: 'explicit_sexual_content',
    searchEnabled: true,
    pageEnabled: true,
  },

  // Fetish-related Explicit Phrases
  {
    id: 'bi_fetish_01',
    phrase: 'hogtied girl',
    category: 'fetish_explicit',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_fetish_02',
    phrase: 'hogtied with hijab',
    category: 'fetish_explicit',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_fetish_03',
    phrase: 'bdsm bondage porn',
    category: 'fetish_explicit',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_fetish_04',
    phrase: 'bondage fetish video',
    category: 'fetish_explicit',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_fetish_05',
    phrase: 'tied up fetish porn',
    category: 'fetish_explicit',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_fetish_06',
    phrase: 'hogtied bondage porn',
    category: 'fetish_explicit',
    searchEnabled: true,
    pageEnabled: true,
  },

  // Other High-confidence Adult Content Phrases
  {
    id: 'bi_adult_01',
    phrase: 'adult webcam girls',
    category: 'high_confidence_adult',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_adult_02',
    phrase: 'escort service girls',
    category: 'high_confidence_adult',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_adult_03',
    phrase: 'erotic massage parlor',
    category: 'high_confidence_adult',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_adult_04',
    phrase: 'xxx adult streaming',
    category: 'high_confidence_adult',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_adult_05',
    phrase: 'nsfw adult gallery',
    category: 'high_confidence_adult',
    searchEnabled: true,
    pageEnabled: true,
  },
  {
    id: 'bi_adult_06',
    phrase: 'erotic fetish stories',
    category: 'high_confidence_adult',
    searchEnabled: true,
    pageEnabled: true,
  },
];

export const BUILT_IN_ADULT_RULES: readonly BuiltInRuleDefinition[] = Object.freeze(
  RAW_BUILT_IN_RULES.map((rule) => Object.freeze({ ...rule }))
);
