/**
 * Shared text-safety helpers.
 *
 * Used by the question-bank build (to REJECT unsafe content) and by the
 * server (to CLEAN untrusted player-supplied names).
 */

/**
 * Characters that are invisible, control, or change text direction.
 * They let content look different from what it really is (Trojan-Source style
 * tricks, hidden text, spoofed names) and silently break answer matching.
 *
 *  - C0/C1 control characters (incl. tab/newline: every field is single-line)
 *  - soft hyphen, Arabic letter mark, Mongolian vowel separator
 *  - zero-width space/joiners, LRM/RLM, line/paragraph separators, bidi overrides/isolates
 *  - word joiner and invisible operators, BOM
 *  - Unicode tag characters and the variation-selector supplement (hidden-text smuggling)
 */
export const UNSAFE_CHARS =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E01EF}]/u;

/** Non-ASCII whitespace that looks like a normal space but is not one. */
export const UNICODE_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;

const UNSAFE_CHARS_GLOBAL = new RegExp(UNSAFE_CHARS.source, 'gu');
const UNICODE_SPACES_GLOBAL = new RegExp(UNICODE_SPACES.source, 'g');

/**
 * Cleans an untrusted display string (player or room name).
 * Returns undefined when the input is not a usable string.
 *
 * Vietnamese-safe: normalises to NFC (precomposed) and keeps at most 3 combining
 * marks in a row (decomposed Vietnamese needs at most 2), which stops "Zalgo" text.
 */
export function cleanDisplayName(input: unknown, maxLength: number): string | undefined {
  if (typeof input !== 'string') return undefined;
  // Bound the work done on hostile input before normalising.
  const bounded = input.slice(0, maxLength * 8);
  const cleaned = bounded
    .replace(UNSAFE_CHARS_GLOBAL, '')
    .replace(UNICODE_SPACES_GLOBAL, ' ')
    .normalize('NFC')
    .replace(/\p{M}{4,}/gu, (run) => run.slice(0, 3))
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return Array.from(cleaned).slice(0, maxLength).join('').trim() || undefined;
}
