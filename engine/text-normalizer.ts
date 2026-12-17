export interface TextToken {
  value: string;
  start: number;
  end: number;
}

const INVISIBLE_FORMAT_CHARS_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;
const SMART_SINGLE_QUOTES_RE = /[\u2018\u2019\u02BC]/g;
const SMART_DOUBLE_QUOTES_RE = /[\u201C\u201D]/g;
const UNICODE_DASHES_RE = /[\u2010-\u2015]/g;
const COLLAPSE_WHITESPACE_RE = /\s+/g;

const WORD_TOKEN_RE = /[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu;
const SINGLE_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const NON_SPACE_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/**
 * Normalizes arbitrary Unicode text deterministically for keyword and phrase matching.
 * - Strips invisible zero-width formatting characters
 * - Applies Unicode NFKC compatibility normalization
 * - Standardizes quotes, dashes, and repeated whitespace
 * - Trims leading/trailing whitespace and lowercases
 */
export function normalizeText(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    return '';
  }

  return input
    .replace(INVISIBLE_FORMAT_CHARS_RE, '')
    .normalize('NFKC')
    .replace(SMART_SINGLE_QUOTES_RE, "'")
    .replace(SMART_DOUBLE_QUOTES_RE, '"')
    .replace(UNICODE_DASHES_RE, '-')
    .replace(COLLAPSE_WHITESPACE_RE, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Escapes special regular-expression metacharacters in literal strings.
 */
export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether a single character is a Unicode letter or digit.
 */
export function isWordCharacter(char: string | undefined): boolean {
  if (!char) {
    return false;
  }
  return SINGLE_WORD_CHAR_RE.test(char);
}

/**
 * Checks whether text uses scripts that commonly omit word-separating spaces.
 */
export function containsNonSpaceDelimitedScript(text: string): boolean {
  return NON_SPACE_SCRIPT_RE.test(text);
}

/**
 * Tokenizes already-normalized text into word/alphanumeric tokens with character offsets.
 * Never compiles user-provided patterns into RegExp.
 */
export function tokenizeWords(normalizedText: string): TextToken[] {
  if (!normalizedText) {
    return [];
  }

  const tokens: TextToken[] = [];
  WORD_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = WORD_TOKEN_RE.exec(normalizedText)) !== null) {
    tokens.push({
      value: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }

  return tokens;
}

/**
 * Extracts a bounded, safe context snippet around a matched region.
 */
export function extractContextSnippet(
  normalizedText: string,
  start: number,
  end: number,
  maxLength = 120
): string {
  if (!normalizedText || start < 0 || end <= start) {
    return '';
  }

  const rawMatch = normalizedText.slice(start, end);
  if (rawMatch.length >= maxLength) {
    return `${rawMatch.slice(0, maxLength - 3)}...`;
  }

  const remainingBudget = maxLength - rawMatch.length;
  const padding = Math.floor(remainingBudget / 2);
  const sliceStart = Math.max(0, start - padding);
  const sliceEnd = Math.min(normalizedText.length, end + padding);

  const prefix = sliceStart > 0 ? '...' : '';
  const suffix = sliceEnd < normalizedText.length ? '...' : '';

  return `${prefix}${normalizedText.slice(sliceStart, sliceEnd).trim()}${suffix}`;
}
