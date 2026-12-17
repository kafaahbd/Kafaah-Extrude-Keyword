import type { CompiledKeywordRule, KeywordMatchHit } from './keyword-matcher';
import type { TextToken } from './text-normalizer';

const ALLOWED_PHRASE_GAP_RE = /^[\s,\-"'()—]+$/;
const MAX_PHRASE_GAP_LENGTH = 6;

/**
 * Matches multi-word phrases across contiguous token sequences.
 * Prevents false positives when words appear scattered across separate sentences or clauses.
 */
export function matchMultiWordPhrase(
  rule: CompiledKeywordRule,
  normalizedText: string,
  tokens: TextToken[]
): KeywordMatchHit | null {
  if (rule.mode !== 'multi_word' || rule.tokens.length < 2) {
    return null;
  }

  const targetTokens = rule.tokens;
  const targetLen = targetTokens.length;

  if (tokens.length < targetLen) {
    return null;
  }

  const firstTarget = targetTokens[0];
  if (!firstTarget) {
    return null;
  }

  for (let i = 0; i <= tokens.length - targetLen; i += 1) {
    const startToken = tokens[i];
    if (!startToken || startToken.value !== firstTarget) {
      continue;
    }

    let matched = true;
    for (let offset = 1; offset < targetLen; offset += 1) {
      const prevToken = tokens[i + offset - 1];
      const currToken = tokens[i + offset];
      const expected = targetTokens[offset];

      if (!prevToken || !currToken || !expected || currToken.value !== expected) {
        matched = false;
        break;
      }

      const gap = normalizedText.slice(prevToken.end, currToken.start);
      if (gap.length > MAX_PHRASE_GAP_LENGTH || !ALLOWED_PHRASE_GAP_RE.test(gap)) {
        matched = false;
        break;
      }
    }

    if (matched) {
      const lastToken = tokens[i + targetLen - 1];
      if (!lastToken) {
        continue;
      }

      return {
        start: startToken.start,
        end: lastToken.end,
        matchRule: rule.matchRule,
      };
    }
  }

  return null;
}
