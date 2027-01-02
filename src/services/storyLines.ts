/**
 * The whole lines of a text: split at line breaks, and after a sentence's end unless what
 * follows starts in lower case or the full stop belongs to a title or an initial ("Mr.", "J.").
 *
 * private.story_lines in migrations/ splits the same way, and the database accepts only these
 * lines as a quote. A change here needs the same change there. This file has no imports, so
 * scripts/family-security-check.mjs can load it and compare the two.
 */
const LINE_BREAK =
  /[ \t\r]*\n[ \t\r\n]*|(?<=[.!?\u2026\u3002\uFF01\uFF1F]|[.!?\u2026\u3002\uFF01\uFF1F]["'\u201D\u2019)\]])(?<!\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|vs|No|[A-Z])\.)[ \t]+(?![a-z \t])/;

export function splitIntoLines(text: string): string[] {
  return text
    .split(LINE_BREAK)
    .map((piece) => piece.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ''))
    .filter(Boolean);
}
