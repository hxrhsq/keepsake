/**
 * The owner's own words, and when to ask them to check a sentence against those words.
 *
 * Nothing here decides that a sentence is true. It finds the closest thing the owner said and
 * lists crude reasons to look twice. The checks are kept simple on purpose: a needless reason
 * costs the owner a glance, a missing one hides a mistake. An empty list of reasons means
 * "nothing was noticed", never "this is right", so don't build a claim on it.
 *
 * Known limits: an answer that contradicts an earlier one without any sign of it ("My mom bought
 * it." … "My aunt did.") is not noticed, and the warning signs are English only.
 */

import type { ConversationMessage } from '../types/keepsake';
import { STOPWORDS, hasHedge, knownPlacesIn, relationshipGroupForToken } from './evidence';
import { splitStorySentences } from './sentenceSplitter';

export type CheckReason =
  /** The owner sounded unsure, asked a question, or passed on what someone said, thought or wished. */
  | 'doubt'
  /** There is a "not", "never", "only" or similar nearby. */
  | 'negation'
  /** The owner corrected something here, or later. */
  | 'correction'
  /** More than one person, place, date or number, so they may have been mixed up. */
  | 'several'
  /** The story sentence has a word that is not in the quote. */
  | 'new-words'
  /** The words are in the quote, but in another order or with some left out. */
  | 'reordered'
  /** The sentence needs more than one of the owner's statements. */
  | 'several-quotes';

/** One sentence in the owner's own words. */
export interface OwnerStatement {
  /** Message ID and position in that message, so it stays the same when more answers follow. */
  id: string;
  /** 'message': from the conversation. 'edited': the owner reworded it later. 'note': their note on the object. */
  source: 'message' | 'note' | 'edited';
  /** The message it comes from, also after the owner reworded it. */
  messageId?: string;
  /** Exactly as the owner wrote it, or reworded it. */
  text: string;
  /** What to watch out for, whatever the story does with it. Later answers can add to this. */
  reasons: CheckReason[];
}

export interface TextRange {
  start: number;
  end: number;
}

export interface ClosestStatement {
  statement: OwnerStatement;
  /** The parts of `statement.text` that the story sentence uses. */
  highlights: TextRange[];
  /** Words of the story sentence that are not in the statement, in lower case. */
  newWords: string[];
  /** Reasons to check the story sentence against this statement, including the statement's own. */
  reasons: CheckReason[];
}

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

// ---------------------------------------------------------------------------
// Warning signs
// ---------------------------------------------------------------------------

const DOUBT =
  /\b(?:maybe|perhaps|probably|possibly|might|guess|suppose|unsure|uncertain|apparently|supposedly|allegedly|seems?|seemed|somehow|somewhere|something like|or|as far as i know|no idea|not (?:\w+ )?(?:sure|certain)|(?:don't|can't|didn't|couldn't) (?:\w+ )?(?:know|remember|recall|think|believe))\b|\bi (?:think|believe)\b(?! (?:about|of)\b)/;
/** What follows was said, thought, wished or advised, and need not have happened. */
const REPORTED =
  /\b(?:said|says|say|tell|tells|told|heard|hear|thought|thinks|believed|believes|claimed|claims|assumed|imagined?|imagine|pretend(?:ed|s)?|dreams?|dreamed|dreamt|wish(?:ed|es)?|hoped?|wanted|want|tried|planned|promised|offered|refused|supposed|meant|if|unless|whether|almost|nearly|should|would|could|like|myth|rumou?r|story|movie|joked?)\b/;
const NEGATION =
  /\b(?:not|no|never|none|nobody|nothing|nowhere|neither|nor|without|hardly|barely|rarely|only|except|cannot|false|untrue|doubt|doubted|deny|denied)\b|n't\b/;
const CORRECTION =
  /\b(?:actually|sorry|correction|i mean|i meant|wait|wrong|mistaken?|mixed up|rather|instead|scratch that|made (?:that|it) up|kidding|joking|lied|a lie|never mind)\b|^(?:no|nah|nope)\b|[,;]\s*not\b|\bnot\b.*\bbut\b|\bnot true\b|\b(?:was|is)(?: not|n't)\b/;

const plain = (text: string) => text.toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const OBJECT = '<object>';
const ARTICLES = set('a an the');
const SAME_FORM: Record<string, string> = {
  is: 'be', are: 'be', am: 'be', were: 'was', has: 'have', does: 'do', "i'm": 'i be', "it's": 'it be', "can't": 'can not',
  cannot: 'can not', "won't": 'will not',
};
const PRONOUNS = set('he him his she her hers they them their');
const NUMBER_WORDS = set(
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty hundred thousand once twice dozen'
);
const DATES = set(
  'january february march april june july august september october november december monday tuesday wednesday thursday friday saturday sunday christmas easter thanksgiving'
);
const PEOPLE = set(
  'man woman boy girl guy lady boss neighbor neighbour nurse doctor teacher baby kid kids child children parents someone somebody everyone people nephew niece grandson granddaughter stepdad stepmom stranger coach friends'
);

interface Word {
  /** Comparable form. Different keys are different words. */
  key: string;
  raw: string;
  start: number;
  end: number;
  /** Punctuation stands right before this word. */
  breakBefore: boolean;
}

/**
 * Reads the words to compare. Only these rewrites are free: articles are dropped, "you", "it"
 * and the object's name are the same thing, and "You sit" equals "The bear sits".
 */
function readWords(text: string, objectName: string): Word[] {
  const objectWords = (plain(objectName).match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => !ARTICLES.has(w));
  const head = objectWords[objectWords.length - 1];
  const words: Word[] = [];
  let previousEnd = 0;
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:['\u2019\u02bc][\p{L}\p{N}]+)*/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    const norm = plain(match[0]);
    const breakBefore = /[^\s"\u201c\u201d]/.test(text.slice(previousEnd, start));
    previousEnd = end;
    if (ARTICLES.has(norm)) continue;
    const forms = (SAME_FORM[norm] ?? norm.replace(/n't$/, ' not')).split(' ');
    forms.forEach((form, i) => {
      let key = form;
      if (key === 'you' || key === 'it') key = OBJECT;
      if (key === 'your' || key === 'its' || key === `${head}'s`) key = `${OBJECT}'s`;
      if (key === head) key = OBJECT;
      // "You sit" and "The bear sits".
      if (words[words.length - 1]?.key === OBJECT && /[a-z]{2}[^s]s$/.test(key)) key = key.slice(0, -1);
      if (key === OBJECT || key === `${OBJECT}'s`) {
        // "this old film camera" is one mention of the object.
        while (words.length > 0 && !breakBefore && norm.startsWith(head ?? '\0') &&
          (objectWords.includes(words[words.length - 1].raw) || words[words.length - 1].raw === 'this')) {
          words.pop();
        }
      }
      words.push({ key, raw: norm, start, end, breakBefore: breakBefore && i === 0 });
    });
  }
  return words;
}

const isSmall = (word: Word) => word.key.startsWith('<') || (STOPWORDS.has(word.key) && !NUMBER_WORDS.has(word.key)) || word.key === 'be';

interface Facts {
  people: Set<string>;
  places: Set<string>;
  numbers: Set<string>;
}

/** Counts people, places and numbers by their look alone. Counting one too many is fine. */
function readFacts(text: string): Facts {
  const facts: Facts = { people: new Set(), places: new Set(knownPlacesIn(text).map(plain)), numbers: new Set() };
  const placeWords = new Set([...facts.places].flatMap((p) => p.split(' ')));
  const words = Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['\u2019\u02bc][\p{L}\p{N}]+)*/gu), (m) => m[0]);
  words.forEach((raw, i) => {
    const norm = plain(raw).replace(/'s$/, '');
    const before = plain(words[i - 1] ?? '');
    if (/^\d/.test(norm) || NUMBER_WORDS.has(norm)) {
      facts.numbers.add(norm);
    } else if (DATES.has(norm)) {
      facts.numbers.add(norm);
    } else if (relationshipGroupForToken(norm) || PEOPLE.has(norm)) {
      facts.people.add(norm);
    } else if (/^\p{Lu}\p{Ll}/u.test(raw) && !STOPWORDS.has(norm) && !placeWords.has(norm)) {
      // "my roommate Jess" is one person; "from Jess" could be a person or a place.
      if (/^(?:in|at|near|from|to|across)$/.test(before)) facts.places.add(norm);
      if (!/^(?:in|at|near|across)$/.test(before) && !relationshipGroupForToken(before)) facts.people.add(norm);
    }
  });
  return facts;
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

/**
 * Adds the warning signs. A sign also marks the earlier statements it may be about. With
 * `isSettled`, a "not" in the next statement only counts if both share a word.
 */
function readSigns(list: OwnerStatement[], isSettled = false): OwnerStatement[] {
  const statements = list.map((statement) => ({
    statement,
    facts: readFacts(statement.text),
    words: new Set(readWords(statement.text, '').filter((w) => !isSmall(w)).map((w) => w.key)),
  }));
  const mark = (target: OwnerStatement, reason: CheckReason) => {
    if (!target.reasons.includes(reason)) target.reasons.push(reason);
  };
  statements.forEach(({ statement, facts, words }, i) => {
    const text = plain(statement.text);
    if (REPORTED.test(text)) mark(statement, 'doubt');
    if (facts.people.size > 1 || facts.places.size > 1 || facts.numbers.size > 1) mark(statement, 'several');

    const isCorrection = CORRECTION.test(text);
    const signs: Array<[boolean, CheckReason]> = [
      [hasHedge(text) || DOUBT.test(text) || text.includes('?'), 'doubt'],
      [NEGATION.test(text), 'negation'],
      [isCorrection, 'correction'],
    ];
    for (const [isPresent, reason] of signs) {
      if (!isPresent) continue;
      mark(statement, reason);
      statements.slice(0, i).forEach((earlier, j) => {
        // "I'm not sure, though" may be about the whole answer before it.
        const isJustBefore =
          (j === i - 1 && !(isSettled && reason === 'negation')) || (reason !== 'negation' && earlier.statement.messageId === statements[i - 1].statement.messageId);
        const sharesWord = [...words].some((w) => earlier.words.has(w));
        // "Actually, it was Boston" may replace any earlier place.
        const sharesKind =
          isCorrection &&
          (['people', 'places', 'numbers'] as const).some((kind) => facts[kind].size > 0 && earlier.facts[kind].size > 0);
        if (isJustBefore || sharesWord || sharesKind) mark(earlier.statement, reason);
      });
    }
  });
  return list;
}

/** The owner's sentences in order, with their warning signs. The object's messages are left out. */
export function listOwnerStatements(messages: ConversationMessage[]): OwnerStatement[] {
  return readSigns(
    (messages ?? [])
      .filter((m) => m?.sender === 'person' && m.text?.trim())
      .flatMap((message) =>
        splitStorySentences(message.text, { casualPunctuation: true }).map((span, i) => ({
          id: `${message.id}:${i}`,
          source: 'message' as const,
          messageId: message.id,
          text: span.text,
          reasons: [],
        }))
      )
  );
}

/** The statement after the owner reworded it. Only signs in the new wording count from here on. */
export function rewordStatement(statement: OwnerStatement, text: string): OwnerStatement {
  const [read] = readSigns([{ ...statement, source: 'edited', text: text.trim(), reasons: [] }]);
  return read;
}

// ---------------------------------------------------------------------------
// The closest statement
// ---------------------------------------------------------------------------

/** Where the story's words stand in the quote as one unbroken stretch, or -1. */
function findRun(quote: Word[], story: Word[]): number {
  return quote.findIndex((_, i) => story.every((word, k) => quote[i + k]?.key === word.key));
}

function highlight(quote: Word[], used: (word: Word, index: number) => boolean): TextRange[] {
  const ranges: TextRange[] = [];
  let isOpen = false;
  quote.forEach((word, i) => {
    if (!used(word, i)) {
      isOpen = false;
      return;
    }
    if (isOpen) ranges[ranges.length - 1].end = word.end;
    else ranges.push({ start: word.start, end: word.end });
    isOpen = true;
  });
  return ranges;
}

/** Then "he" or "she" could mean more than one person. */
export function namesSeveralPeople(statements: OwnerStatement[]): boolean {
  return new Set(statements.flatMap((s) => [...readFacts(s.text).people])).size > 1;
}

interface Prepared {
  objectName: string;
  quotes: Array<{
    statement: OwnerStatement;
    quote: Word[];
    keys: Set<string>;
    /** Signs that come from another statement in the list, such as a later "I'm not sure, though". */
    fromOthers: CheckReason[];
  }>;
  hasSeveralPeople: boolean;
}

/** A card compares many sentences with the same list, so its words are read once. */
const preparedLists = new WeakMap<OwnerStatement[], Prepared>();

function prepare(statements: OwnerStatement[], objectName: string): Prepared {
  const known = preparedLists.get(statements);
  if (known?.objectName === objectName) return known;
  const inContext = readSigns(statements.map((s) => ({ ...s, reasons: [] })), true);
  const prepared: Prepared = {
    objectName,
    quotes: statements.map((statement, i) => {
      const quote = readWords(statement.text, objectName);
      const own = rewordStatement(statement, statement.text).reasons;
      const fromOthers = inContext[i].reasons.filter((r) => !own.includes(r));
      return { statement, quote, keys: new Set(quote.map((w) => w.key)), fromOthers };
    }),
    hasSeveralPeople: namesSeveralPeople(statements),
  };
  preparedLists.set(statements, prepared);
  return prepared;
}

/**
 * Same words in the same order, with nothing added or left out. Only the object and "to" may
 * move: "gave you to me" is "gave me this camera".
 */
function restates(story: Word[], quote: Word[]): boolean {
  const order = (words: Word[]) => words.filter((w) => w.key !== OBJECT && w.key !== 'to').map((w) => w.key).join(' ');
  const count = (words: Word[]) => words.filter((w) => w.key === OBJECT).length;
  return order(story) === order(quote) && count(story) === count(quote);
}

/**
 * Finds the one statement that shares most with a story sentence, or null when none shares
 * enough to be worth showing.
 *
 * With `isSettled`, the owner has read these statements and kept them. Then a sentence that
 * repeats a whole statement needs no check for doubt or denial in it, because the words of
 * doubt and denial are repeated too. Anything less than the whole statement still does.
 */
export function closestStatement(
  storySentence: string,
  statements: OwnerStatement[],
  objectName: string,
  { isSettled = false }: { isSettled?: boolean } = {}
): ClosestStatement | null {
  const story = readWords(storySentence, objectName);
  const meaningful = new Set(story.filter((w) => !isSmall(w)).map((w) => w.key));
  if (story.length === 0) return null;

  const { quotes, hasSeveralPeople } = prepare(statements, objectName);
  const isQuestion = (text: string) => text.includes('?');
  const candidates = quotes.map(({ statement, quote, keys, fromOthers }) => ({
    statement,
    quote,
    keys,
    fromOthers,
    isRestated:
      isSettled && restates(story, quote) && isQuestion(storySentence) === isQuestion(statement.text),
    run: findRun(quote, story),
    shared: [...meaningful].filter((key) => keys.has(key)).length,
    missing: story.filter((w) => !keys.has(w.key)),
  }));
  type Candidate = (typeof candidates)[number];
  const isCloser = (a: Candidate, b: Candidate) =>
    Number(a.isRestated) - Number(b.isRestated) ||
    Number(a.run >= 0) - Number(b.run >= 0) ||
    a.shared - b.shared ||
    b.missing.length - a.missing.length ||
    // Said twice, once with doubt: show the doubt.
    a.statement.reasons.length - b.statement.reasons.length;
  const best = candidates.reduce<Candidate | null>((top, c) => (!top || isCloser(c, top) > 0 ? c : top), null);
  if (!best || (best.run < 0 && (best.shared === 0 || (best.shared < 2 && best.shared * 2 < meaningful.size)))) return null;

  const inRun = (i: number) => i >= best.run && i < best.run + story.length;
  const highlights = highlight(best.quote, (word, i) => (best.run >= 0 ? inRun(i) : meaningful.has(word.key)));
  if (best.isRestated) return { statement: best.statement, highlights, newWords: [], reasons: best.fromOthers };

  let reasons = [...best.statement.reasons];
  const add = (reason: CheckReason) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  const isWhole = best.run === 0 && story.length === best.quote.length;
  // With nothing left out there is nothing to mix up. Any part left out can change the meaning:
  // "I'm pretty sure Mom bought it", "Mom was happy until…".
  if (isWhole) reasons = reasons.filter((r) => r !== 'several');
  if (hasSeveralPeople && story.some((w) => PRONOUNS.has(w.key))) add('several');

  if (best.missing.length > 0) {
    add('new-words');
    const isElsewhere = (word: Word) => candidates.some((c) => c.keys.has(word.key));
    const missing = best.missing.filter((w) => !isSmall(w));
    if (missing.length > 0 && missing.every(isElsewhere)) add('several-quotes');
  } else if (!isWhole) {
    add('reordered');
  }

  return {
    statement: best.statement,
    highlights,
    newWords: [...new Set(best.missing.map((w) => w.raw))],
    reasons,
  };
}
