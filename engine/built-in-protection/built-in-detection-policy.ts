import type { DetectionSource } from '../../shared/types';
import type { CompiledKeywordRule } from '../keyword-matcher';
import type { BuiltInRuleDefinition } from './built-in-rule-types';

const SEARCH_SOURCES = new Set<DetectionSource>(['search_input', 'search_submit']);
const PAGE_SOURCES = new Set<DetectionSource>([
  'page_title',
  'page_content',
  'dynamic_mutation',
]);

/**
 * Defensive allowlist of standalone generic words that must never be promoted
 * as single-token built-in rules under either search or page policy.
 */
const FORBIDDEN_STANDALONE_WORDS = new Set([
  'girl',
  'girls',
  'hijab',
  'report',
  'reporting',
  'evidence',
  'abuse',
  'harassment',
  'safety',
  'education',
  'research',
  'porn',
  'sex',
  'adult',
]);

/**
 * Evaluates whether a compiled built-in rule is eligible for a given detection source.
 * Enforces separate policies for search queries vs. webpage content and prevents
 * single-word false positives while never bypassing full pages on reporting terms.
 */
export function isBuiltInRuleEligibleForSource(
  definition: BuiltInRuleDefinition,
  compiled: CompiledKeywordRule,
  source: DetectionSource
): boolean {
  // Structural safety check: never evaluate single-word generic terms as built-in rules.
  if (
    compiled.tokens.length < 2 ||
    (compiled.tokens.length === 1 && FORBIDDEN_STANDALONE_WORDS.has(compiled.normalizedPhrase))
  ) {
    return false;
  }

  if (SEARCH_SOURCES.has(source)) {
    return definition.searchEnabled;
  }

  if (PAGE_SOURCES.has(source)) {
    return definition.pageEnabled;
  }

  return false;
}
