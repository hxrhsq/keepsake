/**
 * Evidence helpers.
 *
 * These are deliberately simple, deterministic text checks. They do not try to
 * "understand" language; they answer one narrow question: does a given value,
 * excerpt, or story sentence actually appear in (or follow from the words of)
 * what the user said? Anything that cannot be traced is treated as unverified.
 */

import { KNOWN_PLACES } from './memoryExtractor';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'if', 'of', 'to', 'in', 'on', 'at', 'by', 'for',
  'with', 'from', 'into', 'onto', 'over', 'under', 'up', 'down', 'out', 'off', 'about', 'as',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', "it's", 'this', 'that',
  'these', 'those', 'there', 'here', 'i', "i'm", "i've", "i'd", "i'll", 'me', 'my', 'mine',
  'we', 'us', 'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'they', 'them', 'their',
  'who', 'what', 'when', 'where', 'why', 'how', 'which', 'do', 'does', 'did', 'done', 'have',
  'has', 'had', 'not', 'no', 'yes', 'yeah', 'just', 'very', 'too', 'also', 'then', 'than',
  'some', 'any', 'all', 'one', 'own', 'can', 'could', 'would', 'should', 'will', 'shall', 'may',
  'might', 'must', 'like', 'get', 'got', 'around', 'honestly', 'actually', 'well', 'oh', 'really',
  'maybe', 'perhaps', 'probably', 'think', 'sure', 'guess', 'still', 'ever', 'every', 'each',
  'more', 'most', 'much', 'many', 'such', 'only', 'even', 'again', 'once', 'now', 'way',
  "don't", "didn't", "can't", "wasn't", 'because', 'while', 'after', 'before', 'until',
]);

/**
 * Narrative "glue" words a storyteller may legitimately add around the user's
 * facts. They never count as evidence and never count against a sentence.
 */
const NARRATIVE_GLUE = new Set([
  'remember', 'remembered', 'remembering', 'recall', 'always', 'years', 'year', 'time', 'times',
  'back', 'keep', 'kept', 'keeps', 'memory', 'memories', 'moment', 'moments', 'tied', 'story',
  'stories', 'day', 'days', 'life', 'part', 'thing', 'things', 'still', 'long', 'later', 'first',
  'last', 'little', 'small', 'old', 'new', 'say', 'said', 'tell', 'told', 'come', 'came', 'go',
  'went', 'make', 'made', 'know', 'knew', 'see', 'saw', 'look', 'looked', 'together', 'since',
  'today', 'these', 'something', 'someone', 'anything', 'nothing', 'kind', 'recorded', 'confirmed',
  'yet', 'detail', 'details', 'chapter', 'place', 'carried', 'quiet', 'quietly',
]);

const IRREGULAR_FORMS: Record<string, string> = {
  felt: 'feel',
  feeling: 'feel',
  cried: 'cry',
  crying: 'cry',
  gave: 'give',
  given: 'give',
  took: 'take',
  taken: 'take',
  wore: 'wear',
  worn: 'wear',
  bought: 'buy',
  brought: 'bring',
  found: 'find',
  left: 'leave',
  kept: 'keep',
  held: 'hold',
  drove: 'drive',
  driven: 'drive',
  flew: 'fly',
  wound: 'wind',
  sat: 'sit',
  ran: 'run',
  met: 'meet',
  lost: 'lose',
  died: 'die',
  passed: 'pass',
  mum: 'mom',
  mother: 'mom',
  father: 'dad',
};

export function normalizeForEvidence(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/'s\b/g, '')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stemWord(word: string): string {
  let w = word.toLowerCase().replace(/'s$/, '');
  if (IRREGULAR_FORMS[w]) return IRREGULAR_FORMS[w];
  if (/^\d+s?$/.test(w)) return w.replace(/s$/, '');
  if (w.length > 4) {
    if (/(?:ies|ied)$/.test(w)) {
      w = `${w.slice(0, -3)}y`;
    } else if (/ing$/.test(w) && w.length > 5) {
      w = w.slice(0, -3);
      if (/([b-df-hj-km-np-tv-z])\1$/.test(w) && !/(?:ll|ss)$/.test(w)) w = w.slice(0, -1);
    } else if (/ed$/.test(w)) {
      w = w.slice(0, -2);
      if (/([b-df-hj-km-np-tv-z])\1$/.test(w) && !/(?:ll|ss)$/.test(w)) w = w.slice(0, -1);
    } else if (/(?:ches|shes|xes|sses)$/.test(w)) {
      w = w.slice(0, -2);
    } else if (/s$/.test(w) && !/ss$/.test(w)) {
      w = w.slice(0, -1);
    }
  } else if (w.length === 4 && /[^s]s$/.test(w)) {
    w = w.slice(0, -1);
  }
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  return IRREGULAR_FORMS[w] ?? w;
}

/** Stemmed, meaningful tokens (no stopwords, no narrative glue). */
export function contentTokens(text: string): string[] {
  const words = normalizeForEvidence(text).split(' ').filter(Boolean);
  const out: string[] = [];
  for (const raw of words) {
    const word = raw.replace(/^'+|'+$/g, '');
    if (!word) continue;
    if (STOPWORDS.has(word) || NARRATIVE_GLUE.has(word)) continue;
    if (!/\d/.test(word) && word.length < 3) continue;
    const stem = stemWord(word);
    if (NARRATIVE_GLUE.has(stem)) continue;
    out.push(stem);
  }
  return out;
}

/** Whole-word, normalization-insensitive phrase containment. */
export function textContainsPhrase(haystack: string, needle: string): boolean {
  const h = ` ${normalizeForEvidence(haystack)} `;
  const n = normalizeForEvidence(needle);
  if (!n) return false;
  return h.includes(` ${n} `);
}

/**
 * True when every meaningful word of `value` is present in `source`
 * (stem match, or a synonym within the same relationship group).
 * Values with no meaningful words fall back to strict phrase containment.
 */
export function allContentWordsPresent(value: string, source: string): boolean {
  const valueTokens = contentTokens(value);
  if (valueTokens.length === 0) {
    return textContainsPhrase(source, value);
  }
  const sourceTokens = new Set(contentTokens(source));
  const sourceGroups = relationshipGroupsIn(source);
  return valueTokens.every((tok) => {
    if (sourceTokens.has(tok)) return true;
    const group = relationshipGroupForToken(tok);
    return group !== null && sourceGroups.has(group);
  });
}

export const HEDGE_REGEX =
  /\b(maybe|perhaps|probably|possibly|i\s+think|i\s+believe|not\s+(?:really\s+|entirely\s+|totally\s+)?sure|might|could\s+have\s+been|around\s+(?:19|20)\d{2}|roughly|i\s+guess|can'?t\s+(?:really\s+)?remember|don'?t\s+(?:really\s+)?remember|if\s+i\s+remember\s+(?:right|correctly)|or\s+so|i\s+suppose|half-?remember\w*|unsure|uncertain)\b/i;

export function hasHedge(text: string): boolean {
  return HEDGE_REGEX.test(text.replace(/[\u2018\u2019]/g, "'"));
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?]["'\u201d\u2019]?)\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const RELATIONSHIP_GROUPS: Array<{ key: string; terms: string[] }> = [
  { key: 'dad', terms: ['dad', 'father', 'pop', 'pops', 'papa', 'daddy'] },
  { key: 'mom', terms: ['mom', 'mother', 'mum', 'mama', 'mommy', 'mummy'] },
  { key: 'grandfather', terms: ['grandfather', 'grandpa', 'granddad', 'grandad', 'opa'] },
  { key: 'grandmother', terms: ['grandmother', 'grandma', 'nana', 'nan', 'gran', 'granny', 'oma'] },
  { key: 'sister', terms: ['sister', 'sis'] },
  { key: 'brother', terms: ['brother'] },
  { key: 'uncle', terms: ['uncle'] },
  { key: 'aunt', terms: ['aunt', 'auntie'] },
  { key: 'cousin', terms: ['cousin'] },
  { key: 'wife', terms: ['wife'] },
  { key: 'husband', terms: ['husband'] },
  { key: 'partner', terms: ['partner', 'spouse'] },
  { key: 'girlfriend', terms: ['girlfriend'] },
  { key: 'boyfriend', terms: ['boyfriend'] },
  { key: 'friend', terms: ['friend', 'bestie'] },
  { key: 'roommate', terms: ['roommate', 'flatmate', 'housemate'] },
  { key: 'son', terms: ['son'] },
  { key: 'daughter', terms: ['daughter'] },
];

const TOKEN_TO_GROUP = new Map<string, string>();
for (const group of RELATIONSHIP_GROUPS) {
  for (const term of group.terms) {
    TOKEN_TO_GROUP.set(stemWord(term), group.key);
    TOKEN_TO_GROUP.set(term, group.key);
  }
}

export function relationshipGroupForToken(token: string): string | null {
  return TOKEN_TO_GROUP.get(token) ?? TOKEN_TO_GROUP.get(stemWord(token)) ?? null;
}

export function relationshipGroupsIn(text: string): Set<string> {
  const groups = new Set<string>();
  for (const word of normalizeForEvidence(text).split(' ')) {
    if (!word) continue;
    const group = relationshipGroupForToken(word);
    if (group) groups.add(group);
  }
  return groups;
}

const EMOTION_TERMS = [
  'felt', 'feel', 'feeling', 'happy', 'happiness', 'sad', 'sadness', 'cried', 'cry', 'tears',
  'heartbroken', 'heartbreak', 'joy', 'joyful', 'grateful', 'gratitude', 'proud', 'pride',
  'nostalgic', 'nostalgia', 'love', 'loved', 'miss', 'missed', 'smile', 'smiled', 'laugh',
  'laughed', 'laughing', 'grief', 'grieve', 'lonely', 'angry', 'scared', 'afraid', 'excited',
  'thrilled', 'devastated', 'overjoyed', 'tender', 'ache', 'longing', 'bittersweet',
];

export const EMOTION_STEMS = new Set(EMOTION_TERMS.map((t) => stemWord(t)));

export function emotionStemsIn(text: string): string[] {
  const found: string[] = [];
  for (const word of normalizeForEvidence(text).split(' ')) {
    if (!word) continue;
    const stem = stemWord(word);
    if (EMOTION_STEMS.has(stem) && !found.includes(stem)) found.push(stem);
  }
  return found;
}

export function knownPlacesIn(text: string): string[] {
  const found: string[] = [];
  for (const place of KNOWN_PLACES) {
    if (textContainsPhrase(text, place)) found.push(place);
  }
  return found;
}

export function numbersIn(text: string): string[] {
  return Array.from(new Set(text.match(/\b\d+(?:s)?\b/g) ?? [])).map((n) => n.replace(/s$/, ''));
}

const SPOKEN_NUMBER_WORDS: Record<string, string> = {
  two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  ten: '10', eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15',
  sixteen: '16', seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20',
  thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90',
};

/** Returns lowercase spelled-out number words (e.g. "seven", "twenty") found in text. */
export function spokenNumberWordsIn(text: string): string[] {
  const norm = normalizeForEvidence(text);
  const found = new Set<string>();
  for (const token of norm.split(' ')) {
    if (SPOKEN_NUMBER_WORDS[token]) found.add(token);
  }
  return Array.from(found);
}

export function spokenNumberDigits(word: string): string | undefined {
  return SPOKEN_NUMBER_WORDS[word.toLowerCase()];
}

export const NEGATION_WORDS = new Set([
  'not', 'never', 'no', 'neither', 'nobody', 'none', 'nowhere',
]);

/** Expands common English contractions so "didn't" is seen as "did not". */
function expandContractions(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\bwon't\b/gi, 'will not')
    .replace(/\bcan't\b/gi, 'can not')
    .replace(/n't\b/gi, ' not');
}

export function hasLocalNegation(text: string): boolean {
  const norm = normalizeForEvidence(expandContractions(text));
  for (const token of norm.split(' ')) {
    if (NEGATION_WORDS.has(token)) return true;
  }
  return false;
}

/**
 * Splits a message into small local clauses at sentence punctuation, commas,
 * dashes and contrast conjunctions, so a hedge/negation about one clause does
 * not bleed into a different clause that states a certain fact.
 */
export function splitEvidenceSegments(text: string): string[] {
  return text
    .split(
      /\s*,\s*(?:but|though|although|however|yet)\s+|\s*,\s*|(?<=[.!?;])\s*|\s*[—–]\s*|\s+(?:but|though|although|however|yet)\s+/i
    )
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * True when `value` is asserted with local negation in `source` (e.g. value
 * "My dad gave me this camera" from "My dad never gave me this camera").
 * A trailing negation belonging to another token ("Seattle not Portland" for
 * value "Seattle") does not negate the leading value.
 */
export function isValueLocallyNegated(value: string, source: string): boolean {
  const valueAnchors = contentTokens(value);
  if (valueAnchors.length === 0) return false;

  const segments = splitEvidenceSegments(source).filter(
    (seg) => textContainsPhrase(seg, value) || allContentWordsPresent(value, seg)
  );
  const toCheck = segments.length > 0 ? segments : [source];

  for (const segment of toCheck) {
    const stems = normalizeForEvidence(expandContractions(segment))
      .split(' ')
      .filter(Boolean)
      .map((w) => stemWord(w));

    // Find ordered positions of the value's content anchors in the segment.
    const positions: number[] = [];
    let cursor = 0;
    let matchedAll = true;
    for (const anchor of valueAnchors) {
      let found = -1;
      for (let i = cursor; i < stems.length; i++) {
        if (stems[i] === anchor || relationshipGroupForToken(stems[i]) === relationshipGroupForToken(anchor) && relationshipGroupForToken(anchor) !== null) {
          found = i;
          break;
        }
      }
      if (found === -1) {
        matchedAll = false;
        break;
      }
      positions.push(found);
      cursor = found + 1;
    }
    if (!matchedAll || positions.length === 0) continue;

    const firstPos = positions[0];
    const lastPos = positions[positions.length - 1];
    const lowerBound = Math.max(0, firstPos - 4);
    for (let i = lowerBound; i <= lastPos && i < stems.length; i++) {
      if (NEGATION_WORDS.has(stems[i])) return true;
    }
  }
  return false;
}

/** Drops a leading possessive like "my"/"our" so "my dad" and "dad" compare equal. */
export function stripPossessive(value: string): string {
  return normalizeForEvidence(value).replace(/^(?:my|our|the|a|an)\s+/, '');
}
