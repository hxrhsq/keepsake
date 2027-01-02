/**
 * Sentence-level provenance.
 *
 * For each story sentence, finds the owner's messages (or photo details) that contain
 * it. No model is involved: this is word matching with a few strict rules, and it is
 * recomputed from the saved conversation whenever a card is shown.
 *
 * A sentence counts as "said" only when every meaningful word in it is found in
 * something the owner said, each clause within ONE of their sentences. On top of that:
 * who did it, whose it was, "not", doubt, and later corrections must agree, and the
 * story verifier must raise no issue. When in doubt the answer is "unsupported":
 * a missing link is harmless, a wrong one is a false promise.
 */

import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  KeepsakeStory,
  PhotoObservation,
  StorySentenceTrace,
  UserCorrection,
} from '../types/keepsake';
import {
  STOPWORDS,
  allContentWordsPresent,
  hasHedge,
  knownPlacesIn,
  normalizeForEvidence,
  relationshipGroupForToken,
  stemWord,
  textContainsPhrase,
} from './evidence';
import { extractConfirmedMemoryRecord, extractPlacesFromText } from './memoryExtractor';
import { verifyStoryAgainstRecord } from './storyVerifier';

export type TraceReason =
  /** Some words of the sentence are nowhere in the owner's messages. */
  | 'not-found'
  /** The words are all there, but never together in one thing the owner said. */
  | 'separate'
  /** The owner said it with doubt; the story states it as fact. */
  | 'uncertain'
  /** The owner corrected this detail later. */
  | 'corrected'
  /** Who did it, whose it was, or a "not" differs from what the owner said. */
  | 'different'
  /** Only the object's name: there is nothing to look up. */
  | 'object-name';

export interface QuotePart {
  text: string;
  highlighted: boolean;
}

export interface TraceQuote {
  messageId: string;
  /** The owner's exact words; joined together they are the message, or whole sentences of it. */
  parts: QuotePart[];
  /** Set when the owner later corrected a detail in this message. */
  correctedLater?: { from: string; to: string };
  isCorrection?: boolean;
  isUncertain?: boolean;
}

export interface TracedSentence {
  trace: StorySentenceTrace;
  quotes: TraceQuote[];
  photos: PhotoObservation[];
  reason?: TraceReason;
  /** Words of the sentence that were not found, as written in the story. */
  missingWords: string[];
}

export interface TextSpan {
  text: string;
  start: number;
  end: number;
}

// ---------------------------------------------------------------------------
// Sentence splitting
// ---------------------------------------------------------------------------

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
export function splitStorySentences(text: string, options?: { casualPunctuation?: boolean }): TextSpan[] {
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
    if (/^\p{Ll}/u.test(nextWord) && !(options?.casualPunctuation && !closesQuote)) continue;

    if (closesQuote && SPEAKER_AFTER_QUOTE.test(rest)) continue;

    if (match[1] === '.') {
      const lastWord = (text.slice(start, match.index).match(/[\p{L}.]+$/u)?.[0] ?? '').toLowerCase();
      if (TITLE_ABBREVIATIONS.has(lastWord)) continue;
      if (lastWord === 'no' && /^\d/.test(nextWord)) continue;
      const isInitial = /^(?:\p{L}\.)*\p{L}$/u.test(lastWord) && lastWord !== 'i';
      if (
        (isInitial || TRAILING_ABBREVIATIONS.has(lastWord)) &&
        rest &&
        !SENTENCE_OPENERS.has(nextWord.toLowerCase())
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

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** Ordinary stopwords that still change what a sentence claims. */
const CLAIM_STOPWORDS = new Set([
  'every', 'each', 'all', 'only', 'once', 'most', 'many', 'before', 'after', 'until', 'because',
]);

/** Words a storyteller may add without claiming anything. */
const FRAMING_WORDS = new Set([
  'remember', 'remembers', 'remembered', 'remembering', 'recall', 'recalled', 'memory', 'memories',
  'moment', 'moments', 'tied', 'story', 'stories', 'recorded', 'confirmed', 'detail', 'details',
  'chapter', 'thing', 'things', 'kind', 'today', 'back', 'later', 'though', 'however', 'anyway',
  'yep', 'nope', 'hmm', 'okay',
]);

const NEGATIONS = new Set([
  'not', 'no', 'never', 'without', 'cannot', 'nobody', 'nothing', 'neither', 'nor', 'none',
]);

/** "I wanted to give it to her" does not mean I gave it to her. */
const UNREALISED = new Set([
  'want', 'wanted', 'wants', 'try', 'tried', 'trying', 'plan', 'planned', 'hope', 'hoped', 'meant', 'supposed',
  'almost', 'nearly', 'wish', 'wished', 'if', 'promised', 'offered', 'refused', 'failed', 'should', 'thought',
  'believed', 'assumed', 'claimed', 'dreamed', 'dreamt', 'pretended', 'joked', 'imagined', 'imagine',
]);
const ASKED_TO = new Set(['told', 'tells', 'tell', 'asked', 'asks', 'begged', 'invited', 'encouraged', 'wanted']);
/** Negation and wishes do not reach past these words. */
const CLAUSE_START = /^(?:but|and|because|so|when|while|who|that|where|which|after|before|until)$/;
const REACH = 8;

/** Different surface forms of the same plain word. Deliberately short. */
const SAME_WORD: Record<string, string> = {
  gift: 'giv', gifts: 'giv', gifted: 'giv', handed: 'giv',
  photo: 'photo', photos: 'photo', photograph: 'photo', photographs: 'photo', photographed: 'photo',
  picture: 'photo', pictures: 'photo', snapshot: 'photo', snapshots: 'photo',
  said: 'say', says: 'say', saying: 'say', say: 'say', tell: 'say', tells: 'say', told: 'say', telling: 'say',
  begin: 'start', begins: 'start', began: 'start', begun: 'start', beginning: 'start',
  purchased: 'buy', journey: 'trip', graduation: 'graduat', laughter: 'laugh', each: 'every',
  kid: 'child', kids: 'child', children: 'child',
  went: 'go', goes: 'go', going: 'go', gone: 'go', go: 'go', came: 'com', made: 'mak', saw: 'see', seen: 'see',
  knew: 'know', known: 'know', taught: 'teach', wrote: 'writ', written: 'writ', writing: 'writ',
  sent: 'send', stood: 'stand', heard: 'hear', threw: 'throw', thrown: 'throw', grew: 'grow', grown: 'grow',
  spoke: 'speak', spoken: 'speak', ate: 'eat', eaten: 'eat', drank: 'drink', sang: 'sing', sung: 'sing',
  slept: 'sleep', broke: 'break', broken: 'break', won: 'win', paid: 'pay', sold: 'sell', built: 'build',
  hung: 'hang', stole: 'steal', stolen: 'steal', woke: 'wak', rode: 'rid', spent: 'spend', caught: 'catch',
  fell: 'fall', forgot: 'forget', forgotten: 'forget', chose: 'choos', chosen: 'choos', stuck: 'stick',
};

const VERB_KEYS = new Set(
  (
    'give take wear buy find leave keep hold drive fly wind sit run meet lose die teach tell write send make see ' +
    'know go come bring put hang sing play read hear feel love miss use sleep break stand wake steal start win pay ' +
    'sell build fix wash carry cry laugh live stay belong want need set cut speak eat drink grow throw show stop ' +
    'help call ask walk work open close stick fall ride spend catch choose forget'
  )
    .split(' ')
    .map(wordKey)
);
const NOT_VERBS = new Set([
  'morning', 'evening', 'something', 'anything', 'everything', 'nothing', 'during', 'string', 'wedding',
  'building', 'clothing', 'ceiling', 'earring', 'hundred', 'sacred', 'beloved', 'gift', 'gifts',
]);
const AUXILIARIES = new Set([
  'is', 'was', 'were', 'are', 'am', 'be', 'been', "i'm", "it's", "he's", "she's", 'had', 'has', 'have',
  'did', 'does', 'do', 'got', 'get', 'could', 'would', 'should', 'will', 'can', 'might',
]);
const GIVING_KEYS = new Set(['giv', 'send', 'leav', 'writ', 'say', 'buy', 'sell', 'show', 'teach']);
/** Words that only point at the photo, e.g. "In the photo, you can see…". */
const PHOTO_POINTERS = new Set(['photo', 'see', 'show', 'visibl', 'imag']);

const MODIFIERS = new Set([
  'my', 'our', 'his', 'her', 'their', 'your', 'the', 'a', 'an', 'this', 'that', 'old', 'best', 'dear',
  'late', 'own', 'older', 'younger', 'little', 'big', 'good', 'favorite', 'favourite', 'first',
]);
/** "best" in "best friend" describes the person, so it is checked along with them. */
const PERSON_MODIFIERS = new Set(['best', 'late', 'older', 'younger', 'little']);
const PREPOSITIONS = new Set([
  'to', 'with', 'for', 'of', 'from', 'by', 'on', 'in', 'at', 'about', 'near', 'beside', 'behind', 'without',
]);
const CALENDAR = new Set([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october',
  'november', 'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'christmas', 'easter', 'thanksgiving',
]);

const MALE = new Set(['dad', 'grandfather', 'brother', 'uncle', 'husband', 'boyfriend', 'son']);
const FEMALE = new Set(['mom', 'grandmother', 'sister', 'aunt', 'wife', 'girlfriend', 'daughter']);

type Gender = 'male' | 'female';

/** Who a verb or possessive belongs to, as far as plain word order shows it. */
type Who =
  | { kind: 'owner' }
  | { kind: 'thing' }
  | { kind: 'person'; gender?: Gender; relation?: string; name?: string; pronoun: boolean };

interface Word {
  raw: string;
  norm: string;
  key: string;
  start: number;
  end: number;
  /** Carries meaning that needs a source. */
  claim: boolean;
  isObject: boolean;
  relation: string | null;
  isName: boolean;
  isVerb: boolean;
  negated: boolean;
  /** Wanted, tried, imagined or advised rather than done; or a number given as approximate. */
  unrealised: boolean;
  hedged: boolean;
  doer: Who | null;
  possessor: Who | null;
  recipient: Who | null;
  /** Set when a later correction put this word here. */
  correction?: UserCorrection;
}

interface Unit {
  messageId: string;
  /** Position of the owner's sentence in the whole conversation. */
  order: number;
  messageOrder: number;
  start: number;
  words: Word[];
}

interface Lexicon {
  objectKeys: Set<string>;
  names: Set<string>;
  places: Set<string>;
}

function wordKey(norm: string): string {
  const same = SAME_WORD[norm];
  if (same) return same;
  const relation = relationshipGroupForToken(norm);
  if (relation) return `person:${relation}`;
  const stem = stemWord(norm);
  return stem.length > 3 && stem.endsWith('e') ? stem.slice(0, -1) : stem;
}

function plainWord(raw: string): string {
  const lower = raw.toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");
  // normalizeForEvidence only knows a-z, so keep words in other scripts whole.
  return /^[a-z0-9']+$/.test(lower) ? normalizeForEvidence(lower) || lower : lower;
}

function isStopword(norm: string): boolean {
  return STOPWORDS.has(norm) || STOPWORDS.has(norm.replace(/'(?:d|ll|re|ve|m)$/, ''));
}

const isNegation = (norm: string) => NEGATIONS.has(norm) || /n't$/.test(norm);

function looksLikeVerb(norm: string, key: string): boolean {
  if (NOT_VERBS.has(norm)) return false;
  return VERB_KEYS.has(key) || (norm.length > 4 && /ed$/.test(norm)) || (norm.length > 5 && /ing$/.test(norm));
}

function pronounWho(norm: string): Who | null {
  switch (norm) {
    case 'i': case "i'm": case "i've": case "i'd": case "i'll": case 'we': case "we'd": case "we've":
    case 'me': case 'us': case 'my': case 'our': case 'mine':
      return { kind: 'owner' };
    case 'he': case "he'd": case "he'll": case 'him': case 'his':
      return { kind: 'person', gender: 'male', pronoun: true };
    case 'she': case "she'd": case "she'll": case 'her': case 'hers':
      return { kind: 'person', gender: 'female', pronoun: true };
    case 'they': case "they'd": case 'them': case 'their':
      return { kind: 'person', pronoun: true };
    case 'it': case 'you': case "you've": case "you're":
      return { kind: 'thing' };
    default:
      return null;
  }
}

const SUBJECT_FORMS = /^(?:i|we|he|she|they)(?:'|$)/;

function personWho(word: Word): Who | null {
  if (word.relation) {
    const gender = MALE.has(word.relation) ? 'male' : FEMALE.has(word.relation) ? 'female' : undefined;
    return { kind: 'person', relation: word.relation, gender, pronoun: false };
  }
  return word.isName ? { kind: 'person', name: word.key, pronoun: false } : null;
}

/** Index of the word a noun phrase hangs on: for "with my old friend Jess", "with". */
function beforePhrase(words: Word[], index: number): number {
  let i = index - 1;
  while (i >= 0 && (MODIFIERS.has(words[i].norm) || words[i].relation || words[i].isObject)) i--;
  return i;
}

function findDoer(text: string, words: Word[], index: number): Who | null {
  const passive =
    !/ing$/.test(words[index].norm) &&
    words.slice(Math.max(0, index - 2), index).some((w) => /^(?:is|was|were|been|being|be|are|got|get|gets)$/.test(w.norm));
  const isGift = /^gifts?$/.test(words[index].norm);
  if (passive || isGift) {
    for (let i = index + 1; i < Math.min(words.length, index + 9); i++) {
      if (words[i].norm !== 'by' && !(words[i].norm === 'from' && words[index].key === 'giv')) continue;
      for (let j = i + 1; j < Math.min(words.length, i + 5); j++) {
        const who = personWho(words[j]) ?? (MODIFIERS.has(words[j].norm) ? null : pronounWho(words[j].norm));
        if (who) return who;
        if (!MODIFIERS.has(words[j].norm)) break;
      }
    }
    return null;
  }

  for (let i = index - 1; i >= 0; i--) {
    if (/[;:]/.test(text.slice(words[i].end, words[i + 1].start))) return null;
    const word = words[i];
    const adjacent = i === index - 1 || (i === index - 2 && words[index - 1].norm === 'who');
    // "told me to start": I am the one starting.
    const isToldTo = words[i + 1].norm === 'to' && words[i + 2]?.isVerb && /^(?:me|him|her|us|them)$/.test(word.norm);
    if (!SUBJECT_FORMS.test(word.norm) && !adjacent && !isToldTo) {
      // "gave him", "with my friend": an object, not the one acting.
      const head = words[beforePhrase(words, i)];
      if (head && (head.isVerb || PREPOSITIONS.has(head.norm))) continue;
    }
    if (/^(?:my|our|his|their|mine)$/.test(word.norm)) continue;
    if (word.norm === 'her' && !adjacent && !isToldTo) continue;
    const who = personWho(word) ?? pronounWho(word.norm) ?? (word.isObject ? ({ kind: 'thing' } as const) : null);
    if (!who) continue;
    // "the bear bought in 1962": bought by someone, not by the bear.
    const isReducedPassive =
      who.kind === 'thing' && adjacent && word.isObject && PREPOSITIONS.has(words[index + 1]?.norm ?? '');
    return isReducedPassive ? null : who;
  }
  return null;
}

function findPossessor(words: Word[], index: number): Who | null {
  if (words[index].isVerb) return null;
  for (let i = index - 1; i >= Math.max(0, index - 3); i--) {
    const word = words[i];
    if (/['\u2019]s$/i.test(word.raw)) return personWho(word) ?? pronounWho(word.norm);
    if (/^(?:my|our|his|her|their)$/.test(word.norm)) return pronounWho(word.norm);
    if (word.relation || word.isName) return null;
    if (/^(?:the|a|an|this|that|your)$/.test(word.norm) || word.isVerb || PREPOSITIONS.has(word.norm)) return null;
  }
  return null;
}

function findRecipient(words: Word[], index: number): Who | null {
  for (let i = index + 1; i < Math.min(words.length, index + 8); i++) {
    const direct = i === index + 1;
    if (!direct && !/^(?:to|for)$/.test(words[i].norm)) continue;
    for (let j = direct && !/^(?:to|for)$/.test(words[i].norm) ? i : i + 1; j < Math.min(words.length, i + 4); j++) {
      const who = personWho(words[j]) ?? (MODIFIERS.has(words[j].norm) ? null : pronounWho(words[j].norm));
      if (who && who.kind !== 'thing') return who;
      if (words[j].norm === 'her' && !personWho(words[j + 1] ?? words[j])) return pronounWho('her');
      if (!MODIFIERS.has(words[j].norm)) break;
    }
  }
  return null;
}

function readWords(text: string, lexicon: Lexicon): Word[] {
  return Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu), (match) => {
    const raw = match[0];
    const norm = plainWord(raw);
    const key = wordKey(norm);
    const relation = relationshipGroupForToken(norm);
    return {
      raw,
      norm,
      key,
      start: match.index,
      end: match.index + raw.length,
      claim: false,
      isObject: !relation && lexicon.objectKeys.has(key) && !isStopword(norm),
      relation,
      isName: lexicon.names.has(norm) && /^\p{Lu}/u.test(raw),
      isVerb: looksLikeVerb(norm, key),
      negated: false,
      unrealised: false,
      hedged: false,
      doer: null,
      possessor: null,
      recipient: null,
    };
  });
}

/** "I think about him" is not doubt; "I think it was him" is. */
function soundsUnsure(text: string): boolean {
  return hasHedge(text.replace(/\bI\s+think\s+(?:about|of)\b/gi, ' '));
}

/** Doubt with nothing else in it, which therefore refers to what was said just before. */
const BARE_DOUBT =
  /^(?:but|and|though)?[\s,]*(?:honestly|actually)?[\s,]*(?:i'?m|i\s+am)?\s*(?:(?:still\s+)?not\s+(?:\w+\s+)?(?:sure|certain)|i\s+(?:could|might|may)\s+be\s+wrong|i\s+can'?t\s+be\s+(?:sure|certain)|i\s+(?:don'?t|can'?t)\s+(?:really\s+|quite\s+)?remember)(?:\s+(?:about|of)\s+(?:that|it|this))?(?:[\s,]+(?:exactly|anymore|for\s+sure|clearly|well|though|now))*[\s.!\u2026]*$/i;

const isBareDoubt = (text: string) => BARE_DOUBT.test(text.replace(/\u2019/g, "'").trim());

function isClaim(word: Word): boolean {
  if (word.isObject || isNegation(word.norm)) return false;
  if (FRAMING_WORDS.has(word.norm)) return word.negated;
  return CLAIM_STOPWORDS.has(word.norm) || !isStopword(word.norm);
}

/** Fills in everything that depends on the neighbouring words. */
function annotate(text: string, words: Word[]): Word[] {
  words.forEach((word, i) => {
    let sawTo = false;
    for (let j = i - 1; j >= Math.max(0, i - REACH); j--) {
      if (/[,;:.!?\u2014\u2013]/.test(text.slice(words[j].end, words[j + 1].start))) break;
      const { norm } = words[j];
      if (word.isVerb && (UNREALISED.has(norm) || (sawTo && ASKED_TO.has(norm)))) word.unrealised = true;
      if (/^\d/.test(word.norm) && j === i - 1 && /^(?:almost|nearly|about|under|over)$/.test(norm)) word.unrealised = true;
      if (isNegation(norm)) word.negated = true;
      if (CLAUSE_START.test(norm)) break;
      sawTo ||= norm === 'to';
    }
  });
  words.forEach((word, i) => {
    word.claim = isClaim(word);
    // "passed away" means died; "passed" alone may not.
    if (word.key === 'pass' && /^(?:away|on)$/.test(words[i + 1]?.norm ?? '')) word.key = 'die';
    if (word.norm === 'away' && words[i - 1]?.key === 'die') word.claim = false;
    word.doer = findDoer(text, words, i);
    word.possessor = findPossessor(words, i);
    word.recipient = GIVING_KEYS.has(word.key) ? findRecipient(words, i) : null;
  });

  // Doubt covers its part of the sentence; a bare "but I'm not sure" covers what came before.
  const segments: Word[][] = [[]];
  const segmentText: string[] = [];
  let from = 0;
  words.forEach((word, i) => {
    const breaks = i > 0 && (word.norm === 'but' || text.slice(words[i - 1].end, word.start).includes(';'));
    if (breaks) {
      segmentText.push(text.slice(from, word.start));
      from = word.start;
      segments.push([]);
    }
    segments[segments.length - 1].push(word);
  });
  segmentText.push(text.slice(from));
  for (let s = segments.length - 1; s >= 0; s--) {
    const bare = isBareDoubt(segmentText[s]);
    const isQuestion = /\?["'\u201d\u2019)]*\s*$/.test(segmentText[s]);
    if (!bare && !isQuestion && !soundsUnsure(segmentText[s])) continue;
    for (const word of segments[s]) word.hedged = true;
    if (s > 0 && bare) {
      for (const word of segments[s - 1]) word.hedged = true;
    }
  }
  return words;
}

// ---------------------------------------------------------------------------
// Clauses
// ---------------------------------------------------------------------------

const JOINS_A_NEW_STATEMENT = new Set(['and', 'but', 'where', 'who', 'which']);
/** These words state a relation between two things, so one source must hold both. */
const TIES_TWO_THINGS = new Set([
  'when', 'while', 'because', 'after', 'before', 'until', 'since', 'if', 'as', 'so',
]);

const hasVerb = (words: Word[]) => words.some((w) => w.isVerb || AUXILIARIES.has(w.norm));

/** Cuts a sentence at commas, dashes and joining words. */
function splitPieces(text: string, words: Word[]): Word[][] {
  const pieces: Word[][] = [];
  words.forEach((word, i) => {
    const gap = i > 0 ? text.slice(words[i - 1].end, word.start) : '';
    if (i === 0 || /[,;:\u2014\u2013]/.test(gap) || JOINS_A_NEW_STATEMENT.has(word.norm)) pieces.push([]);
    pieces[pieces.length - 1].push(word);
  });
  return pieces;
}

/** Groups the pieces into statements that may each come from a different message. */
function splitClauses(text: string, words: Word[]): Word[][][] {
  const pieces = splitPieces(text, words);

  const dependsOnNeighbour = (piece: Word[]) => {
    const claims = piece.filter((w) => w.claim);
    const first = piece.find((w) => !JOINS_A_NEW_STATEMENT.has(w.norm)) ?? piece[0];
    const previous = words[words.indexOf(piece[0]) - 1];
    const isAddedItem =
      previous && piece[0].norm === 'and' && claims.length >= 2 && text.slice(previous.end, piece[0].start).includes(',');
    return (
      claims.length === 0 ||
      (!hasVerb(piece) && !isAddedItem) ||
      TIES_TWO_THINGS.has(first.norm) ||
      claims.every((w) => w.key === 'say')
    );
  };

  const clauses: Word[][][] = [];
  let pending: Word[][] = [];
  for (const piece of pieces) {
    if (dependsOnNeighbour(piece)) {
      if (clauses.length > 0 && pending.length === 0) clauses[clauses.length - 1].push(piece);
      else pending.push(piece);
    } else {
      clauses.push([...pending, piece]);
      pending = [];
    }
  }
  if (pending.length > 0) clauses.push(pending);
  return clauses;
}

/** "Remembered with my dad and my best friend." → its two items, or null if it says more. */
function listItems(sentence: string, words: Word[]): Word[][] | null {
  const body = words.filter((w, i) => !(i === 0 && /^(?:remembered|tied)$/.test(w.norm)));
  const lead = body[0]?.norm;
  const items = /^(?:with|to)$/.test(lead ?? '') && body.length < words.length ? body.slice(1) : body;
  if (items.length === 0 || hasVerb(items)) return null;
  const result: Word[][] = [[]];
  items.forEach((word, i) => {
    const gap = i > 0 ? sentence.slice(items[i - 1].end, word.start) : '';
    if (word.norm === 'and') {
      result.push([]);
      return;
    }
    if (gap.includes(',')) result.push([]);
    result[result.length - 1].push(word);
  });
  return result.filter((item) => item.length > 0);
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

interface Hit {
  unit: Unit;
  words: Word[];
}

interface ClauseMatch {
  hits: Hit[];
}

type Mismatch = 'missing' | 'uncertain' | 'different';

const spansOf = (sentence: string) => sentence.replace(/\s+/g, ' ').trim();

/** Word sequence with every mention of the object ("you", "it", "the old camera") made equal. */
function canonicalSequence(words: Word[]): string {
  const out: string[] = [];
  for (const word of words) {
    const isObject = word.isObject || /^(?:you|it)$/.test(word.norm);
    if (!isObject) {
      out.push(word.norm);
      continue;
    }
    while (/^(?:the|this|my|a|an)$/.test(out[out.length - 1] ?? '') && word.isObject) out.pop();
    if (out[out.length - 1] !== '<object>') out.push('<object>');
  }
  return ` ${out.join(' ')} `;
}

/**
 * "It was Seattle, not Portland" corrects an earlier "Portland" even without "actually".
 * Only facts that are easy to recognise: capitalised names, years, and relationships.
 */
function findPlainCorrections(messages: ConversationMessage[]): UserCorrection[] {
  const isFact = (raw: string) =>
    /^\d/.test(raw) || relationshipGroupForToken(plainWord(raw)) !== null ||
    (/^\p{Lu}/u.test(raw) && !isStopword(plainWord(raw)));
  const found: UserCorrection[] = [];
  const fact = "((?:\\p{Lu}[\\p{L}]+(?:\\s+\\p{Lu}[\\p{L}]+)*)|\\d+s?|\\p{Ll}+)";
  const small = '(?:(?:in|from|at|by|to|my|our|the|with)\\s+)*';
  const pattern = new RegExp(`${fact},?\\s+not\\s+${small}${fact}`, 'gu');
  messages.forEach((message, order) => {
    for (const match of message.text.matchAll(pattern)) {
      const [, correctedValue, replacedValue] = match;
      if (!isFact(correctedValue) || !isFact(replacedValue)) continue;
      const isKnown = messages.slice(0, order).some((m) => textContainsPhrase(m.text, replacedValue));
      if (!isKnown) continue;
      found.push({
        sourceMessageId: message.id,
        replacedValue,
        correctedValue,
        category: 'detail',
        rawText: message.text,
      });
    }
  });
  return found;
}

class StoryTracer {
  private readonly units: Unit[] = [];
  private readonly photoUnits: Array<{ photo: PhotoObservation; words: Word[] }>;
  private readonly lexicon: Lexicon;
  private readonly record: ConfirmedMemoryRecord;
  private readonly corrections: UserCorrection[];
  private readonly messages: ConversationMessage[];
  private readonly objectName: string;
  private readonly photos: PhotoObservation[];
  private readonly originalSentences: Set<string> | null;

  constructor(story: KeepsakeStory) {
    this.messages = (story.conversation ?? []).filter((m) => m.sender === 'person' && m.text?.trim());
    this.photos = (story.photoObservations ?? []).filter((p) => p.status !== 'dismissed' && p.detail?.trim());
    this.objectName = story.textBeforeEdits?.objectName ?? story.objectName;
    this.record = this.buildRecord(story.memoryRecord);
    this.corrections = this.record.userCorrections.filter((c) => c.replacedValue);

    const before = story.textBeforeEdits;
    this.originalSentences = before
      ? new Set(
          [before.introduction, before.body]
            .flatMap((text) => splitStorySentences(text))
            .map((s) => spansOf(s.text))
        )
      : null;

    this.lexicon = this.buildLexicon();
    this.messages.forEach((message, messageOrder) => this.addUnits(message, messageOrder));
    this.photoUnits = this.photos.map((photo) => ({
      photo,
      words: annotate(photo.detail, readWords(photo.detail, this.lexicon)),
    }));
  }

  /**
   * Facts come from the messages alone; a saved record may only add corrections.
   * Doubt is judged here per clause (see `annotate`), because the record marks a whole
   * message as uncertain when only one clause of it is.
   */
  private buildRecord(saved?: ConfirmedMemoryRecord): ConfirmedMemoryRecord {
    const record = extractConfirmedMemoryRecord(this.messages);
    const ids = new Set(this.messages.map((m) => m.id));
    const sameCorrection = (a: UserCorrection, b: UserCorrection) =>
      a.sourceMessageId === b.sourceMessageId && a.replacedValue?.toLowerCase() === b.replacedValue?.toLowerCase();
    return {
      ...record,
      userCorrections: [...(saved?.userCorrections ?? []), ...findPlainCorrections(this.messages)]
        .filter((c) => ids.has(c.sourceMessageId))
        .reduce((all, c) => (all.some((known) => sameCorrection(known, c)) ? all : [...all, c]), record.userCorrections),
      uncertainDetails: [],
    };
  }

  private buildLexicon(): Lexicon {
    const places = new Set<string>();
    const names = new Set<string>();
    const texts = this.messages.map((m) => m.text);
    for (const text of texts) {
      for (const place of [...knownPlacesIn(text), ...extractPlacesFromText(text)]) {
        for (const word of place.split(/\s+/)) places.add(plainWord(word));
      }
      for (const match of text.matchAll(/\b(?:in|at|near|across|through|around|outside)\s+((?:\p{Lu}[\p{L}]+\s*)+)/gu)) {
        for (const word of match[1].trim().split(/\s+/)) places.add(plainWord(word));
      }
    }
    const objectKeys = new Set(
      Array.from(this.objectName.matchAll(/[\p{L}\p{N}'\u2019]+/gu), (m) => plainWord(m[0]))
        .filter((w) => !isStopword(w))
        .map(wordKey)
    );
    for (const text of texts) {
      for (const sentence of splitStorySentences(text, { casualPunctuation: true })) {
        const words = Array.from(sentence.text.matchAll(/[\p{L}]+(?:['\u2019][\p{L}]+)*/gu), (m) => m[0]);
        words.forEach((raw, i) => {
          const norm = plainWord(raw);
          if (!/^\p{Lu}\p{Ll}+/u.test(raw) || isStopword(norm) || isNegation(norm)) return;
          if (places.has(norm) || CALENDAR.has(norm) || relationshipGroupForToken(norm)) return;
          if (objectKeys.has(wordKey(norm)) || FRAMING_WORDS.has(norm)) return;
          const next = plainWord(words[i + 1] ?? '');
          const startsLikeAName =
            !looksLikeVerb(norm, wordKey(norm)) && (looksLikeVerb(next, wordKey(next)) || AUXILIARIES.has(next));
          if (i > 0 || startsLikeAName) names.add(norm);
        });
      }
    }
    return { objectKeys, names, places };
  }

  private addUnits(message: ConversationMessage, messageOrder: number): void {
    const sentences = splitStorySentences(message.text, { casualPunctuation: true });
    const units = sentences.map((sentence) => {
      const words = this.applyCorrections(sentence.text, readWords(sentence.text, this.lexicon), message, messageOrder);
      return {
        text: sentence.text,
        unit: {
          messageId: message.id,
          order: 0,
          messageOrder,
          start: sentence.start,
          words: annotate(sentence.text, words),
        } satisfies Unit,
      };
    });
    units.forEach(({ text, unit }, i) => {
      // "It was 2015. I'm not sure, though."
      if (i > 0 && isBareDoubt(text)) {
        for (const word of units[i - 1].unit.words) word.hedged = true;
      }
      unit.order = this.units.length;
      this.units.push(unit);
    });
    // A corrected detail carries the certainty of the correction, not of the first attempt.
    for (const { unit } of units) {
      for (const word of unit.words) if (word.correction) word.hedged = false;
    }
  }

  /** Reads an earlier statement the way the owner later corrected it. */
  private applyCorrections(
    text: string,
    words: Word[],
    message: ConversationMessage,
    messageOrder: number
  ): Word[] {
    let current = words;
    for (const correction of this.corrections) {
      const correctionOrder = this.messages.findIndex((m) => m.id === correction.sourceMessageId);
      if (correctionOrder < messageOrder) continue;
      const oldWords = (correction.replacedValue ?? '').split(/\s+/).map(plainWord).filter(Boolean);
      const newWords = readWords(correction.correctedValue, this.lexicon);
      if (oldWords.length === 0 || newWords.length === 0) continue;
      const isCorrectingSentence =
        message.id === correction.sourceMessageId &&
        newWords.every((n) => words.some((w) => w.norm === n.norm));
      if (isCorrectingSentence) continue;

      const next: Word[] = [];
      for (let i = 0; i < current.length; i++) {
        const matches = oldWords.every((old, k) => current[i + k]?.norm === old);
        const negated = i > 0 && isNegation(current[i - 1].norm);
        if (!matches || negated) {
          next.push(current[i]);
          continue;
        }
        const start = current[i].start;
        const end = current[i + oldWords.length - 1].end;
        next.push(...newWords.map((w) => ({ ...w, start, end, correction })));
        i += oldWords.length - 1;
      }
      current = next;
    }
    return current.length > 0 ? current : readWords(text, this.lexicon);
  }

  // --- people -------------------------------------------------------------

  /** True when the owner used both for one person, as in "my roommate Jess". */
  private areSamePerson(relation: string, name: string): boolean {
    return this.units.some((u) =>
      u.words.some((w, i) => w.relation === relation && u.words.slice(i + 1, i + 3).some((n) => n.isName && n.key === name))
    );
  }

  private samePerson(a: Who, b: Who): boolean {
    if (a.kind !== 'person' || b.kind !== 'person') return a.kind === b.kind;
    if (a.gender && b.gender && a.gender !== b.gender) return false;
    if (a.relation && b.relation) return a.relation === b.relation;
    if (a.name && b.name) return a.name === b.name;
    if (a.relation && b.name) return this.areSamePerson(a.relation, b.name);
    if (a.name && b.relation) return this.areSamePerson(b.relation, a.name);
    return true;
  }

  /** The last person the owner had mentioned who fits a "he" or "she" in this sentence. */
  private personBefore(unit: Unit, pronoun: Who, position = Infinity): { unit: Unit; word: Word; who: Who } | null {
    for (let u = unit.order; u >= 0; u--) {
      const words = this.units[u].words;
      for (let i = words.length - 1; i >= 0; i--) {
        if (u === unit.order && words[i].start >= position) continue;
        const who = personWho(words[i]);
        if (who && !words[i].negated && this.samePerson(who, pronoun)) return { unit: this.units[u], word: words[i], who };
      }
    }
    return null;
  }

  /** Does the story's "who" agree with the source's? Unknown on either side is no conflict. */
  private agree(inStory: Who | null, inSource: Who | null, unit: Unit, at: Word): boolean {
    if (!inStory || !inSource) return true;
    if (!this.samePerson(inStory, inSource)) return false;
    if (inStory.kind === 'person' && inSource.kind === 'person' && !inStory.pronoun && inSource.pronoun) {
      const earlier = this.personBefore(unit, inSource, at.start);
      return earlier !== null && this.samePerson(earlier.who, inStory);
    }
    return true;
  }

  /** Finds a person named in the story who the source only calls "he", "she" or "we". */
  private resolvePerson(storyWord: Word, unit: Unit): Hit | null {
    const wanted = personWho(storyWord);
    if (!wanted) return null;
    // "My grandmother stitched" from "Rose stitched", given "my grandmother Rose" earlier on.
    if (unit.words.some((w) => w.claim && personWho(w) !== null && this.samePerson(personWho(w) as Who, wanted))) {
      for (const other of this.units) {
        const introduced = other.words.filter((w) => w.relation || w.isName);
        const pair = introduced.filter((w) => this.samePerson(personWho(w) as Who, wanted));
        if (pair.length > 1 && pair.some((w) => w.key === storyWord.key) && !pair.some((w) => w.hedged || w.negated)) {
          return { unit: other, words: pair };
        }
      }
    }
    for (const word of unit.words) {
      const pronoun = /^(?:we|us|our)\b/.test(word.norm)
        ? ({ kind: 'person', pronoun: true } as const)
        : pronounWho(word.norm);
      if (!pronoun || pronoun.kind !== 'person') continue;
      const earlier = this.personBefore(unit, pronoun, word.start);
      if (!earlier || earlier.unit === unit || !this.samePerson(earlier.who, wanted)) continue;
      const named = earlier.unit.words.filter(
        (w) => w.key === storyWord.key || (w === earlier.word && this.samePerson(earlier.who, wanted))
      );
      if (!named.some((w) => w.key === storyWord.key)) continue;
      if (named.some((w) => w.hedged) && !storyWord.hedged) continue;
      const first = earlier.unit.words.indexOf(named[0]);
      const withModifiers = earlier.unit.words.slice(
        Math.max(0, first - 2),
        first
      ).filter((w) => MODIFIERS.has(w.norm));
      return { unit: earlier.unit, words: [...withModifiers, ...named] };
    }
    return null;
  }

  // --- words --------------------------------------------------------------

  /** The owner later said "it wasn't Portland", without giving another place. */
  private isWithdrawn(word: Word, unit: Unit): boolean {
    if (word.negated || !(word.isName || /^\d/.test(word.norm) || this.lexicon.places.has(word.norm))) return false;
    return this.units.slice(unit.order + 1).some((later) =>
      later.words.some((w, i) => {
        if (w.key !== word.key || !w.negated) return false;
        let before = i - 1;
        while (before >= 0 && (PREPOSITIONS.has(later.words[before].norm) || later.words[before].norm === word.norm)) before--;
        return /^(?:not|wasn't|isn't|never)$/.test(later.words[before]?.norm ?? '');
      })
    );
  }

  private matchWord(storyWord: Word, unit: Unit): { word: Word } | { mismatch: Mismatch } {
    let mismatch: Mismatch = 'missing';
    for (const word of unit.words) {
      if (word.key !== storyWord.key) continue;
      if (this.isWithdrawn(word, unit)) {
        if (mismatch === 'missing') mismatch = 'different';
        continue;
      }
      const sameRoles =
        word.negated === storyWord.negated &&
        (!word.unrealised || storyWord.unrealised) &&
        (!storyWord.isVerb && !/^gifts?$/.test(storyWord.norm) ? true : this.agree(storyWord.doer, word.doer, unit, word)) &&
        this.agree(storyWord.possessor, word.possessor, unit, word) &&
        this.agree(storyWord.recipient, word.recipient, unit, word);
      if (!sameRoles) {
        if (mismatch === 'missing') mismatch = 'different';
        continue;
      }
      if (word.hedged && !storyWord.hedged) {
        mismatch = 'uncertain';
        continue;
      }
      return { word };
    }
    return { mismatch };
  }

  private matchClause(clause: Word[], unit: Unit): { match: ClauseMatch } | { mismatches: Map<Word, Mismatch> } {
    const claims = clause.filter((w) => w.claim);
    const mismatches = new Map<Word, Mismatch>();
    const hits: Hit[] = [{ unit, words: [] }];
    let borrowedPeople = 0;

    for (const claim of claims) {
      const result = this.matchWord(claim, unit);
      if ('word' in result) {
        hits[0].words.push(result.word);
        continue;
      }
      const person = claim.relation || claim.isName ? claim : this.describedPerson(clause, claim);
      const resolved = result.mismatch === 'missing' && person ? this.resolvePerson(person, unit) : null;
      const describes = person === claim || resolved?.unit.words.some((w) => w.key === claim.key);
      if (resolved && describes) {
        hits.push(resolved);
        borrowedPeople++;
        continue;
      }
      mismatches.set(claim, result.mismatch);
    }
    if (mismatches.size > 0) return { mismatches };

    // A single word is weak evidence, so then the whole phrase must be there.
    if (claims.length - borrowedPeople < 2) {
      const connector = /^(?:and|but|then|so|where|who|which)$/;
      const phrase = clause.slice(clause.findIndex((w) => !connector.test(w.norm)));
      if (!canonicalSequence(unit.words).includes(canonicalSequence(phrase))) {
        for (const claim of claims) mismatches.set(claim, 'missing');
        return { mismatches };
      }
    }
    return { match: { hits } };
  }

  /** For "best" in "best friend", the word "friend". */
  private describedPerson(clause: Word[], word: Word): Word | null {
    if (!PERSON_MODIFIERS.has(word.norm)) return null;
    const next = clause[clause.indexOf(word) + 1];
    return next && (next.relation || next.isName) ? next : null;
  }

  private bestUnit(clause: Word[], units = this.units): { match: ClauseMatch | null; attempts: Map<Word, Mismatch>[] } {
    let best: { match: ClauseMatch; score: number } | null = null;
    const attempts: Map<Word, Mismatch>[] = [];
    for (const unit of units) {
      const result = this.matchClause(clause, unit);
      if ('mismatches' in result) {
        attempts.push(result.mismatches);
        continue;
      }
      const present = new Set(unit.words.map((w) => w.norm));
      const score = clause.filter((w) => present.has(w.norm)).length - result.match.hits.length * 2;
      if (!best || score > best.score) best = { match: result.match, score };
    }
    return { match: best?.match ?? null, attempts };
  }

  /** "She bought it in 1962, as a present for Mom" may join two sentences of one message. */
  private matchWithinOneMessage(pieces: Word[][]): Hit[] | null {
    const withClaims = pieces.filter((piece) => piece.some((w) => w.claim));
    if (withClaims.length < 2) return null;
    if (withClaims.some((piece) => TIES_TWO_THINGS.has(piece[0].norm) && hasVerb(piece))) return null;
    for (const message of this.messages) {
      const units = this.units.filter((u) => u.messageId === message.id);
      const hits: Hit[] = [];
      const complete = withClaims.every((piece) => {
        const { match } = this.bestUnit(piece, units);
        if (match) hits.push(...match.hits);
        return match !== null;
      });
      if (complete) return hits;
    }
    return null;
  }

  private matchPhoto(clause: Word[]): PhotoObservation | null {
    const claims = clause.filter((w) => w.claim && !PHOTO_POINTERS.has(w.key));
    if (claims.length === 0) return null;
    for (const { photo, words } of this.photoUnits) {
      const all = claims.every((c) =>
        words.some((w) => w.key === c.key && w.negated === c.negated && (!w.hedged || c.hedged))
      );
      const enough = claims.length >= 2 || canonicalSequence(words).includes(canonicalSequence(clause));
      if (all && enough) return photo;
    }
    return null;
  }

  private matchList(items: Word[][]): Hit[] | null {
    const hits: Hit[] = [];
    for (const item of items) {
      const claims = item.filter((w) => w.claim);
      if (claims.length === 0) return null;
      const isFact = claims.some(
        (w) => w.relation || w.isName || /\d/.test(w.norm) || this.lexicon.places.has(w.norm)
      );
      if (!isFact && claims.length < 2) return null;
      const phrase = canonicalSequence(item);
      const matching = this.units.filter(
        (u) => canonicalSequence(u.words).includes(phrase) && claims.every((c) => 'word' in this.matchWord(c, u))
      );
      // Prefer a sentence that says it outright over one that was corrected later.
      const unit = matching.find((u) => !u.words.some((w) => w.correction)) ?? matching[0];
      if (!unit) return null;
      hits.push({
        unit,
        words: claims.flatMap((c) => {
          const found = this.matchWord(c, unit);
          return 'word' in found ? [found.word] : [];
        }),
      });
    }
    return hits.length > 0 ? hits : null;
  }

  // --- result -------------------------------------------------------------

  private unsupported(sentence: string, reason: TraceReason, missingWords: string[] = []): TracedSentence {
    return {
      trace: { sentence, sourceMessageIds: [], photoObservationIds: [], kind: 'unsupported' },
      quotes: [],
      photos: [],
      reason,
      missingWords,
    };
  }

  trace(sentence: string): TracedSentence {
    if (this.originalSentences && !this.originalSentences.has(spansOf(sentence))) {
      return {
        trace: { sentence, sourceMessageIds: [], photoObservationIds: [], kind: 'edited' },
        quotes: [],
        photos: [],
        missingWords: [],
      };
    }

    const withoutArticle = (text: string) => normalizeForEvidence(text).replace(/^(?:a|an|the|my|this)\s+/, '');
    if (withoutArticle(sentence) && withoutArticle(sentence) === withoutArticle(this.objectName)) {
      return this.unsupported(sentence, 'object-name');
    }

    const words = annotate(sentence, readWords(sentence, this.lexicon));
    if (words.length === 0) return this.unsupported(sentence, 'not-found');

    const hits: Hit[] = [];
    const photos = new Set<PhotoObservation>();
    const items = listItems(sentence, words);
    const listed = items ? this.matchList(items) : null;
    if (listed) {
      hits.push(...listed);
    } else {
      const failed: Array<{ clause: Word[]; attempts: Map<Word, Mismatch>[] }> = [];
      for (const pieces of splitClauses(sentence, words)) {
        const clause = pieces.flat();
        const { match, attempts } = this.bestUnit(clause);
        const found = match?.hits ?? this.matchWithinOneMessage(pieces);
        if (found) {
          hits.push(...found);
          continue;
        }
        const photo = this.matchPhoto(clause);
        if (photo) photos.add(photo);
        else failed.push({ clause, attempts });
      }
      if (failed.length > 0) return this.explainFailure(sentence, failed);
    }

    const verification = verifyStoryAgainstRecord(
      { title: '', introduction: '', body: sentence },
      this.record,
      this.objectName,
      { extraUserText: this.photos.map((p) => p.detail).join('\n') }
    );
    if (!verification.passed) {
      const kinds = new Set(verification.issues.map((i) => i.kind));
      if (kinds.has('superseded_detail')) return this.unsupported(sentence, 'corrected');
      if (kinds.has('uncertain_presented_as_fact')) return this.unsupported(sentence, 'uncertain');
      return this.unsupported(sentence, 'not-found');
    }

    const quotes = this.buildQuotes(hits);
    return {
      trace: {
        sentence,
        sourceMessageIds: quotes.map((q) => q.messageId),
        photoObservationIds: Array.from(photos, (p) => p.id),
        kind: photos.size > 0 ? 'photo' : 'said',
      },
      quotes,
      photos: Array.from(photos),
      missingWords: [],
    };
  }

  /**
   * For the example card, whose lines name their source message. The link is still
   * checked: every meaningful word must be in that message or the object's name.
   */
  traceCited(sentence: string, messageId: string): TracedSentence | null {
    const message = this.messages.find((m) => m.id === messageId);
    if (!message || !allContentWordsPresent(sentence, `${message.text} ${this.objectName}`)) return null;
    const keys = new Set(readWords(sentence, this.lexicon).filter(isClaim).map((w) => w.key));
    const quotes = this.buildQuotes(
      this.units
        .filter((unit) => unit.messageId === messageId)
        .map((unit) => ({ unit, words: unit.words.filter((w) => w.claim && keys.has(w.key)) }))
    );
    return {
      trace: { sentence, sourceMessageIds: [messageId], photoObservationIds: [], kind: 'said' },
      quotes,
      photos: [],
      missingWords: [],
    };
  }

  private explainFailure(
    sentence: string,
    failed: Array<{ clause: Word[]; attempts: Map<Word, Mismatch>[] }>
  ): TracedSentence {
    const superseded = this.corrections.some((c) => {
      const value = ` ${normalizeForEvidence(c.replacedValue ?? '').replace(/^(?:my|our)\s+/, '')} `;
      return value.trim() && ` ${normalizeForEvidence(sentence)} `.includes(value);
    });
    if (superseded) return this.unsupported(sentence, 'corrected');

    const known = new Set(this.units.flatMap((u) => u.words.map((w) => w.key)));
    const missing = failed.flatMap(({ clause }) => clause.filter((w) => w.claim && !known.has(w.key)));
    if (missing.length > 0 || failed.every(({ clause }) => !clause.some((w) => w.claim))) {
      return this.unsupported(sentence, 'not-found', Array.from(new Set(missing.map((w) => w.raw))));
    }
    // Every word exists somewhere. If one sentence had them all but meant it differently, say so.
    const closest = failed.flatMap(({ attempts }) =>
      attempts.filter((a) => !Array.from(a.values()).includes('missing')).map((a) => Array.from(a.values()))
    );
    if (closest.some((kinds) => kinds.every((k) => k === 'uncertain'))) return this.unsupported(sentence, 'uncertain');
    if (closest.length > 0) return this.unsupported(sentence, 'different');
    return this.unsupported(sentence, 'separate');
  }

  private buildQuotes(hits: Hit[]): TraceQuote[] {
    const byMessage = new Map<string, { units: Map<Unit, Set<Word>>; correction?: UserCorrection }>();
    const entry = (id: string) => {
      const found = byMessage.get(id) ?? { units: new Map<Unit, Set<Word>>() };
      byMessage.set(id, found);
      return found;
    };
    const addWords = (unit: Unit, words: Word[]) => {
      const units = entry(unit.messageId).units;
      const set = units.get(unit) ?? new Set<Word>();
      words.forEach((w) => set.add(w));
      units.set(unit, set);
    };

    for (const { unit, words } of hits) {
      addWords(unit, words.filter((w) => !w.correction));
      for (const correction of new Set(words.flatMap((w) => (w.correction ? [w.correction] : [])))) {
        entry(unit.messageId).correction = correction;
        const wanted = new Set(correction.correctedValue.split(/\s+/).map(plainWord));
        const source =
          this.units.find(
            (u) =>
              u.messageId === correction.sourceMessageId &&
              u.words.some((w) => !w.correction && !w.negated && wanted.has(w.norm))
          );
        if (source) addWords(source, source.words.filter((w) => !w.correction && !w.negated && wanted.has(w.norm)));
      }
    }

    const correctionIds = new Set(
      Array.from(byMessage.values(), (e) => e.correction?.sourceMessageId).filter(Boolean)
    );
    return this.messages.flatMap((message) => {
      const found = byMessage.get(message.id);
      if (!found) return [];
      const ranges = Array.from(found.units, ([unit, words]) => this.highlightRanges(message, unit, words)).flat();
      const correction = found.correction;
      return [
        {
          messageId: message.id,
          parts: quoteParts(message.text, ranges),
          correctedLater:
            correction && correction.sourceMessageId !== message.id
              ? { from: correction.replacedValue ?? '', to: correction.correctedValue }
              : undefined,
          isCorrection: correctionIds.has(message.id) || undefined,
          isUncertain:
            Array.from(found.units.values()).some((set) => Array.from(set).some((w) => w.hedged)) || undefined,
        },
      ];
    });
  }

  /** Joins matched words into readable stretches, stopping at words that did not support anything. */
  private highlightRanges(
    message: ConversationMessage,
    unit: Unit,
    matched: Set<Word>
  ): Array<{ start: number; end: number }> {
    const ranges: Array<{ start: number; end: number }> = [];
    let run: { start: number; end: number } | null = null;
    let leading: Word[] = [];
    for (const word of unit.words) {
      const supports = matched.has(word);
      const filler = !word.claim && !word.correction;
      if (supports) {
        if (!run) {
          run = { start: leading[0]?.start ?? word.start, end: word.end };
          ranges.push(run);
        }
        run.end = word.end;
        leading = [];
      } else if (filler) {
        // Small words join a highlight only when a matched word follows.
        leading.push(word);
      } else {
        run = null;
        leading = [];
      }
      if (/[,;:\u2014\u2013]/.test(message.text.slice(unit.start + word.end, unit.start + word.end + 2)) && !run) {
        leading = [];
      }
    }
    return ranges.map((r) => ({ start: unit.start + r.start, end: unit.start + r.end }));
  }
}

const LONG_MESSAGE = 320;

/** Cuts a message into highlighted and plain parts, dropping unrelated sentences of a long one. */
function quoteParts(text: string, ranges: Array<{ start: number; end: number }>): QuotePart[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let from = 0;
  let to = text.length;
  if (text.length > LONG_MESSAGE && sorted.length > 0) {
    const used = splitStorySentences(text, { casualPunctuation: true }).filter((s) =>
      sorted.some((r) => r.start < s.end && r.end > s.start)
    );
    from = used[0]?.start ?? 0;
    to = used[used.length - 1]?.end ?? text.length;
  }
  const parts: QuotePart[] = [];
  const push = (value: string, highlighted: boolean) => {
    if (value) parts.push({ text: value, highlighted });
  };
  if (from > 0) push('\u2026 ', false);
  let position = from;
  for (const range of sorted) {
    if (range.end <= position) continue;
    push(text.slice(position, Math.max(position, range.start)), false);
    push(text.slice(Math.max(position, range.start), range.end), true);
    position = range.end;
  }
  push(text.slice(position, to), false);
  if (to < text.length) push(' \u2026', false);
  return parts;
}

/** Returns a function that traces one sentence of this story at a time. */
export function createSentenceTracer(
  story: KeepsakeStory
): (sentence: string, citedMessageId?: string) => TracedSentence {
  const tracer = new StoryTracer(story);
  return (sentence, citedMessageId) =>
    (citedMessageId && tracer.traceCited(sentence, citedMessageId)) || tracer.trace(sentence);
}

export interface TracedBlock {
  kind: 'introduction' | 'paragraph';
  text: string;
  sentences: TracedSentence[];
  /** Set for an example-card line that could not be traced: shown with its old label instead. */
  fallbackLabel?: string;
}

export interface TracedStory {
  blocks: TracedBlock[];
  /** Sentences that should be reviewed, because nothing the owner said was found behind them. */
  unsupportedCount: number;
  editedCount: number;
  photoCount: number;
  hasConversation: boolean;
  /** The card was edited before Keepsake kept the earlier text, so those edits cannot be told apart. */
  hasUnknownEdits: boolean;
}

/** Traces the introduction and every paragraph of a card, in reading order. */
export function traceStory(story: KeepsakeStory): TracedStory {
  const trace = createSentenceTracer(story);
  const traceText = (kind: TracedBlock['kind'], text: string): TracedBlock => ({
    kind,
    text,
    sentences: splitStorySentences(text).map((span) => trace(span.text)),
  });

  const blocks: TracedBlock[] = [];
  if (story.introduction?.trim()) blocks.push(traceText('introduction', story.introduction.trim()));
  if (!story.hasManualEdits && story.provenanceLines?.length) {
    for (const line of story.provenanceLines) {
      const block = line.sourceMessageId
        ? { kind: 'paragraph' as const, text: line.text, sentences: [trace(line.text, line.sourceMessageId)] }
        : traceText('paragraph', line.text);
      const isTraced = block.sentences.every((s) => s.trace.kind !== 'unsupported');
      blocks.push(isTraced ? block : { ...block, sentences: [], fallbackLabel: line.label });
    }
  } else {
    for (const paragraph of (story.body ?? '').split(/\n{2,}/)) {
      if (paragraph.trim()) blocks.push(traceText('paragraph', paragraph.trim()));
    }
  }

  const all = blocks.flatMap((block) => block.sentences);
  const count = (kind: StorySentenceTrace['kind']) =>
    all.filter((s) => s.trace.kind === kind && s.reason !== 'object-name').length;
  return {
    blocks,
    unsupportedCount: count('unsupported'),
    editedCount: count('edited'),
    photoCount: count('photo'),
    hasConversation: (story.conversation ?? []).some((m) => m.sender === 'person'),
    hasUnknownEdits: Boolean(
      story.hasManualEdits && (!story.textBeforeEdits || story.textBeforeEdits.hadEarlierEdits)
    ),
  };
}

/** Keeps the text from before the first edit, so edited sentences can be recognised later. */
export function rememberTextBeforeEdits(story: KeepsakeStory): KeepsakeStory['textBeforeEdits'] {
  if (story.textBeforeEdits) return story.textBeforeEdits;
  return {
    objectName: story.objectName,
    introduction: story.introduction,
    body: story.body,
    ...(story.hasManualEdits ? { hadEarlierEdits: true } : {}),
  };
}
