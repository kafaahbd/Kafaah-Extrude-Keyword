import type { KeywordEntry, MatchRule } from '../shared/types';
import {
  containsNonSpaceDelimitedScript,
  isWordCharacter,
  normalizeText,
  tokenizeWords,
  type TextToken,
} from './text-normalizer';

export type CompiledRuleMode = 'single_word' | 'multi_word' | 'bounded_literal';

export interface CompiledKeywordRule {
  entry: KeywordEntry;
  normalizedPhrase: string;
  tokens: string[];
  mode: CompiledRuleMode;
  matchRule: MatchRule;
  isShortAmbiguous: boolean;
  isNonSpaceScript: boolean;
}

export interface KeywordMatchHit {
  start: number;
  end: number;
  matchRule: MatchRule;
}

const VALID_SHORT_SURROUND_RE = /^[\s.,!?;:()"']*$/;

/**
 * Compiles a user-defined KeywordEntry into a deterministic matching rule.
 * Returns null if the phrase contains no meaningful alphanumeric/script content.
 */
export function compileKeywordRule(entry: KeywordEntry): CompiledKeywordRule | null {
  if (!entry.enabled) {
    return null;
  }

  const normalizedPhrase = normalizeText(entry.phrase);
  if (!normalizedPhrase) {
    return null;
  }

  const tokens = tokenizeWords(normalizedPhrase);
  const isNonSpaceScript = containsNonSpaceDelimitedScript(normalizedPhrase);

  // Reject punctuation-only rules (e.g. "...", "---") to prevent matching noise.
  if (tokens.length === 0 && !isNonSpaceScript) {
    return null;
  }

  let mode: CompiledRuleMode;
  let matchRule: MatchRule;

  if (isNonSpaceScript) {
    mode = 'bounded_literal';
    matchRule = 'exact_normalized_phrase';
  } else if (tokens.length === 1 && tokens[0]?.value === normalizedPhrase) {
    mode = 'single_word';
    matchRule = 'exact_keyword';
  } else if (tokens.length > 1 && tokens.map((t) => t.value).join(' ') === normalizedPhrase) {
    mode = 'multi_word';
    matchRule = 'word_boundary_phrase';
  } else {
    mode = 'bounded_literal';
    matchRule = 'exact_normalized_phrase';
  }

  return {
    entry,
    normalizedPhrase,
    tokens: tokens.map((t) => t.value),
    mode,
    matchRule,
    isShortAmbiguous: !isNonSpaceScript && normalizedPhrase.length <= 2,
    isNonSpaceScript,
  };
}

/**
 * Matches single-word rules and bounded literal rules without executing user regexes.
 */
export function matchKeywordRule(
  rule: CompiledKeywordRule,
  normalizedText: string,
  tokens: TextToken[]
): KeywordMatchHit | null {
  if (rule.mode === 'single_word') {
    const target = rule.normalizedPhrase;

    for (const token of tokens) {
      if (token.value !== target) {
        continue;
      }

      // Extra false-positive guard for 1-2 character terms: require clean spacing/punctuation around them.
      if (rule.isShortAmbiguous) {
        const prevChar = token.start > 0 ? normalizedText[token.start - 1] ?? '' : '';
        const nextChar =
          token.end < normalizedText.length ? normalizedText[token.end] ?? '' : '';
        if (
          (prevChar && !VALID_SHORT_SURROUND_RE.test(prevChar)) ||
          (nextChar && !VALID_SHORT_SURROUND_RE.test(nextChar))
        ) {
          continue;
        }
      }

      return {
        start: token.start,
        end: token.end,
        matchRule: rule.matchRule,
      };
    }

    return null;
  }

  if (rule.mode === 'bounded_literal') {
    return matchBoundedLiteral(rule, normalizedText);
  }

  return null;
}

function matchBoundedLiteral(
  rule: CompiledKeywordRule,
  normalizedText: string
): KeywordMatchHit | null {
  const needle = rule.normalizedPhrase;
  if (!needle) {
    return null;
  }

  const startsWithWord = isWordCharacter(needle[0]);
  const endsWithWord = isWordCharacter(needle[needle.length - 1]);

  let searchFrom = 0;
  while (searchFrom <= normalizedText.length - needle.length) {
    const index = normalizedText.indexOf(needle, searchFrom);
    if (index === -1) {
      return null;
    }

    const end = index + needle.length;
    if (rule.isNonSpaceScript) {
      return {
        start: index,
        end,
        matchRule: rule.matchRule,
      };
    }

    const prevChar = index > 0 ? normalizedText[index - 1] : undefined;
    const nextChar = end < normalizedText.length ? normalizedText[end] : undefined;

    const leftBoundaryOk = !startsWithWord || !isWordCharacter(prevChar);
    const rightBoundaryOk = !endsWithWord || !isWordCharacter(nextChar);

    if (leftBoundaryOk && rightBoundaryOk) {
      return {
        start: index,
        end,
        matchRule: rule.matchRule,
      };
    }

    searchFrom = index + 1;
  }

  return null;
}
