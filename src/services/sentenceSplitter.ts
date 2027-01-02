export interface TextSpan {
  text: string;
  start: number;
  end: number;
}

const TITLE_ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'rev', 'fr', 'sr', 'st', 'mt', 'ft', 'sgt', 'capt', 'lt',
  'col', 'gen', 'vs', 'approx', 'e.g', 'i.e', 'ca',
]);
/** These can also end a sentence, so the next word decides. */
const TRAILING_ABBREVIATIONS = new Set([
  'jr', 'etc', 'inc', 'co', 'ltd', 'ave', 'blvd', 'rd', 'dept', 'apt', 'a.m', 'p.m',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);
const SENTENCE_OPENERS = new Set([
  'i', 'he', 'she', 'it', 'we', 'they', 'you', 'my', 'our', 'his', 'her', 'their', 'the', 'a', 'an',
  'this', 'that', 'these', 'those', 'then', 'when', 'after', 'before', 'but', 'and', 'so', 'in', 'on',
  'at', 'there', 'now', 'later', 'once', 'every', 'years',
]);

/** `"Yes!" I said.` is one sentence although "I" is a capital. */
const SPEAKER_AFTER_QUOTE =
  /^(?:I|We|My\s+\p{L}+|\p{Lu}\p{L}+)\s+(?:said|asked|told|replied|answered|whispered|shouted|yelled|laughed|added|wrote)\b/u;

/** Marks characters inside double quotation marks that are properly closed. */
function quotedCharacters(text: string): boolean[] {
  const inside = new Array<boolean>(text.length).fill(false);
  for (const match of text.matchAll(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g)) {
    for (let i = match.index; i < match.index + match[0].length; i++) inside[i] = true;
  }
  return inside;
}

/**
 * Splits prose into sentences, keeping offsets so the text can be rendered unchanged.
 * Abbreviations, initials and everything inside one quotation stay together.
 */
export function splitStorySentences(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  const inside = quotedCharacters(text);
  let start = 0;

  const push = (end: number) => {
    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed) {
      const from = start + raw.indexOf(trimmed);
      spans.push({ text: trimmed, start: from, end: from + trimmed.length });
    }
    start = end;
  };

  for (const match of text.matchAll(/\n+|([.!?\u2026]+)(["'\u201d\u2019)\]]*)(?=\s|$)/g)) {
    const end = match.index + match[0].length;
    if (match[0].startsWith('\n')) {
      push(end);
      continue;
    }
    const closesQuote = /["\u201d]/.test(match[2]);
    if (inside[match.index] && !closesQuote) continue;

    const rest = text.slice(end).trimStart();
    const nextWord = rest.match(/^["'\u201c\u2018([]*([\p{L}\p{N}']+)/u)?.[1] ?? '';
    // People often type without capitals, so a small letter can start a sentence. Not after a pause or a quote.
    const isSmallLetter = /^\p{Ll}/u.test(nextWord);
    if (isSmallLetter && (closesQuote || /^(?:\.{2,}|\u2026)$/.test(match[1]))) continue;

    if (closesQuote && SPEAKER_AFTER_QUOTE.test(rest)) continue;

    if (match[1] === '.') {
      const lastWord = (text.slice(start, match.index).match(/[\p{L}.]+$/u)?.[0] ?? '').toLowerCase();
      if (TITLE_ABBREVIATIONS.has(lastWord)) continue;
      if (lastWord === 'no' && /^\d/.test(nextWord)) continue;
      const isInitial = /^(?:\p{L}\.)*\p{L}$/u.test(lastWord) && lastWord !== 'i';
      if (
        (isInitial || TRAILING_ABBREVIATIONS.has(lastWord)) &&
        rest &&
        (isSmallLetter || !SENTENCE_OPENERS.has(nextWord.toLowerCase()))
      ) {
        continue;
      }
    } else if (/^(?:\.{2,}|\u2026)$/.test(match[1]) && nextWord === 'I') {
      continue; // "I... I think": a pause, and "I" is always a capital.
    }
    push(end);
  }
  push(text.length);
  return spans;
}
