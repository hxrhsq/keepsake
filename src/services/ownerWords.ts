/**
 * The owner's own words, and when to ask them to check a sentence against those words.
 *
 * Nothing here decides that a sentence is true. It finds the closest thing the owner said and
 * lists crude reasons to look twice. The checks are kept simple on purpose: a needless reason
 * costs the owner a glance, a missing one hides a mistake. An empty list of reasons means
 * "nothing was noticed", never "this is right", so don't build a claim on it.
 *
 * Reasons are for places where the owner can act on them. The story card shows only the quote:
 * 22 of 31 truthful test sentences got a reason, too many for a mark to mean anything there.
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
  /** Message ID (or 'note') and position in that text, so it stays the same when more answers follow. */
  id: string;
  /** 'message': from the conversation. 'edited': the owner reworded it later. 'note': their note on the object. */
  source: 'message' | 'note' | 'edited';
  /** The message it comes from, also after the owner reworded it. Missing when it comes from their note. */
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
/** A Map, because a plain object also answers to words such as "constructor". */
const SAME_FORM = new Map(Object.entries({
  is: 'be', are: 'be', am: 'be', were: 'was', has: 'have', does: 'do', "i'm": 'i be', "it's": 'it be', "can't": 'can not',
  cannot: 'can not', "won't": 'will not',
}));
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
    const forms = (SAME_FORM.get(norm) ?? norm.replace(/n't$/, ' not')).split(' ');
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

/** Adds the warning signs. A sign also marks the earlier statements it may be about. */
function readSigns(list: OwnerStatement[]): OwnerStatement[] {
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
          j === i - 1 || (reason !== 'negation' && earlier.statement.messageId === statements[i - 1].statement.messageId);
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

/**
 * The owner's sentences in order, with their warning signs. The object's messages are left out.
 * `note` is what the owner typed about the object before the interview, so it comes first.
 */
export function listOwnerStatements(messages: ConversationMessage[], note?: string): OwnerStatement[] {
  const split = (text: string, idPrefix: string, from: Pick<OwnerStatement, 'source' | 'messageId'>) =>
    splitStorySentences(text).map(
      (span, i): OwnerStatement => ({ id: `${idPrefix}:${i}`, ...from, text: span.text, reasons: [] })
    );
  return readSigns([
    ...split(note ?? '', 'note', { source: 'note' }),
    ...(messages ?? [])
      .filter((m) => m?.sender === 'person' && m.text?.trim())
      .flatMap((m) => split(m.text, m.id, { source: 'message', messageId: m.id })),
  ]);
}

/** The statement after the owner reworded it. Only signs in the new wording count from here on. */
export function rewordStatement(statement: OwnerStatement, text: string): OwnerStatement {
  const [read] = readSigns([{ ...statement, source: 'edited', text: text.trim(), reasons: [] }]);
  return read;
}

// ---------------------------------------------------------------------------
// The closest statement
// ---------------------------------------------------------------------------

/** Every place where the story's words stand in the quote as one unbroken stretch. */
function findRuns(quote: Word[], story: Word[]): number[] {
  return [...quote.keys()].filter((i) => story.every((word, k) => quote[i + k]?.key === word.key));
}

const squash = (text: string) => plain(text).replace(/\s+/g, ' ').trim();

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

interface Prepared {
  objectName: string;
  quotes: Array<{
    statement: OwnerStatement;
    quote: Word[];
    keys: Set<string>;
    /** Word positions where a sentence starts, and the end. New wording can have several sentences. */
    bounds: Set<number>;
    sentences: Set<string>;
  }>;
  everyone: Set<string>;
}

/** A card compares many sentences with the same list, so its words are read once. */
const preparedLists = new WeakMap<OwnerStatement[], Prepared>();

function prepare(statements: OwnerStatement[], objectName: string): Prepared {
  const known = preparedLists.get(statements);
  if (known?.objectName === objectName) return known;
  const prepared: Prepared = {
    objectName,
    quotes: statements.map((statement) => {
      const quote = readWords(statement.text, objectName);
      const spans = splitStorySentences(statement.text);
      return {
        statement,
        quote,
        keys: new Set(quote.map((w) => w.key)),
        bounds: new Set([...spans.map((s) => quote.findIndex((w) => w.start >= s.start)), quote.length]),
        sentences: new Set(spans.map((s) => squash(s.text))),
      };
    }),
    everyone: new Set(statements.flatMap((s) => [...readFacts(s.text).people])),
  };
  preparedLists.set(statements, prepared);
  return prepared;
}

/**
 * Finds the one statement that shares most with a story sentence, or null when none shares
 * enough to be worth showing.
 */
export function closestStatement(
  storySentence: string,
  statements: OwnerStatement[],
  objectName: string
): ClosestStatement | null {
  const story = readWords(storySentence, objectName);
  const meaningful = new Set(story.filter((w) => !isSmall(w)).map((w) => w.key));
  if (story.length === 0) return null;

  const { quotes, everyone } = prepare(statements, objectName);
  const candidates = quotes.map(({ statement, quote, keys, bounds, sentences }) => {
    const runs = findRuns(quote, story);
    const whole = runs.find((i) => bounds.has(i) && bounds.has(i + story.length));
    return {
      statement,
      quote,
      keys,
      run: whole ?? runs[0] ?? -1,
      isWhole: whole !== undefined,
      isLiteral: sentences.has(squash(storySentence)),
      shared: [...meaningful].filter((key) => keys.has(key)).length,
      missing: story.filter((w) => !keys.has(w.key)),
    };
  });
  type Candidate = (typeof candidates)[number];
  const isOwnEdit = (c: Candidate) => c.isWhole && c.statement.source === 'edited';
  const isCloser = (a: Candidate, b: Candidate) =>
    // The very same words come first: "I sold it." is neither "I sold it?" nor "I sold you."
    Number(a.isLiteral) - Number(b.isLiteral) ||
    // It is the whole of "I sold you.", and only a part of "I never said I sold it."
    Number(a.isWhole) - Number(b.isWhole) ||
    Number(isOwnEdit(a)) - Number(isOwnEdit(b)) ||
    Number(a.run >= 0) - Number(b.run >= 0) ||
    a.shared - b.shared ||
    b.missing.length - a.missing.length ||
    // Said twice, once with doubt: show the doubt.
    a.statement.reasons.length - b.statement.reasons.length;
  const best = candidates.reduce<Candidate | null>((top, c) => (!top || isCloser(c, top) > 0 ? c : top), null);
  if (!best || (best.run < 0 && (best.shared === 0 || (best.shared < 2 && best.shared * 2 < meaningful.size)))) return null;

  let reasons = [...best.statement.reasons];
  const add = (reason: CheckReason) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  // With nothing left out there is nothing to mix up. Any part left out can change the meaning:
  // "I'm pretty sure Mom bought it", "Mom was happy until…".
  if (best.isWhole) reasons = reasons.filter((r) => r !== 'several');
  if (everyone.size > 1 && story.some((w) => PRONOUNS.has(w.key))) add('several');

  if (best.missing.length > 0) {
    add('new-words');
    const isElsewhere = (word: Word) => candidates.some((c) => c.keys.has(word.key));
    const missing = best.missing.filter((w) => !isSmall(w));
    if (missing.length > 0 && missing.every(isElsewhere)) add('several-quotes');
  } else if (!best.isWhole) {
    add('reordered');
  }

  const inRun = (i: number) => i >= best.run && i < best.run + story.length;
  return {
    statement: best.statement,
    highlights: highlight(best.quote, (word, i) => (best.run >= 0 ? inRun(i) : meaningful.has(word.key))),
    newWords: [...new Set(best.missing.map((w) => w.raw))],
    reasons,
  };
}

/**
 * A second quote when `first` leaves at least two meaningful words of `storySentence` uncovered
 * and one other statement in `statements` contains all of them. Uses the same normalized keys as
 * `closestStatement`, so forms such as "it sits" and "you sit" still match.
 */
export function secondClosestStatement(
  storySentence: string,
  first: ClosestStatement,
  statements: OwnerStatement[],
  objectName: string
): ClosestStatement | undefined {
  const { quotes } = prepare(statements, objectName);
  const firstQuote = quotes.find((q) => q.statement.id === first.statement.id);
  if (!firstQuote) return undefined;

  const story = readWords(storySentence, objectName);
  const uncovered = new Set(
    story.filter((w) => !isSmall(w) && !firstQuote.keys.has(w.key)).map((w) => w.key)
  );
  if (uncovered.size < 2) return undefined;

  const matching = quotes.filter(
    (q) => q.statement.id !== first.statement.id && [...uncovered].every((key) => q.keys.has(key))
  );
  if (matching.length === 0) return undefined;

  const best = matching.reduce((top, c) =>
    c.quote.length < top.quote.length ||
    (c.quote.length === top.quote.length && c.statement.reasons.length > top.statement.reasons.length)
      ? c
      : top
  );
  return {
    statement: best.statement,
    highlights: highlight(best.quote, (word) => uncovered.has(word.key)),
    newWords: [],
    reasons: [...best.statement.reasons],
  };
}
