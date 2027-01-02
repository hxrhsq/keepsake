/**
 * Reads plain English sentences as statements: who did what, plus the details attached
 * to it. Used on both the owner's messages and the story, so the two can be compared
 * statement by statement instead of word by word.
 *
 * This is a small rule set, not a parser. Whatever it does not understand stays in the
 * statement as ordinary words, which then have to match exactly. Mistakes therefore tend
 * to lose a true match rather than create a false one.
 */

import { hasHedge, relationshipGroupForToken } from './evidence';

export const OBJECT = '<object>';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

/** base past participle; the participle is left out when it equals the past form. */
const IRREGULAR = `
give gave given|take took taken|wear wore worn|buy bought|find found|leave left|keep kept|hold held|drive drove driven|
fly flew flown|wind wound|sit sat|run ran run|meet met|lose lost|teach taught|tell told|say said|write wrote written|
send sent|make made|see saw seen|know knew known|go went gone|come came come|get got gotten|bring brought|hang hung|
sing sang sung|hear heard|feel felt|think thought|sleep slept|break broke broken|stand stood|wake woke woken|
steal stole stolen|begin began begun|win won|pay paid|sell sold|build built|speak spoke spoken|eat ate eaten|
drink drank drunk|grow grew grown|throw threw thrown|fall fell fallen|ride rode ridden|spend spent|catch caught|
choose chose chosen|forget forgot forgotten|stick stuck|lend lent|draw drew drawn|hide hid hidden|sew sewed sewn|
tear tore torn|shake shook shaken|swim swam swum|fight fought|seek sought|understand understood|become became become|
dig dug|lead led|lie lay lain|light lit|shoot shot|sink sank sunk|sweep swept|swear swore sworn|blow blew blown|
bite bit bitten|freeze froze frozen|ring rang rung|rise rose risen|show showed shown|put put|cut cut|set set|let let|
read read|hit hit|hurt hurt|cost cost|quit quit|shut shut`
  .split('|')
  .map((row) => row.trim().split(/\s+/));

const REGULAR = set(`
love like miss use fix wash carry cry laugh live stay belong want need stop help call ask walk work open close remember
play start move paint polish repair clean watch listen look wait visit travel arrive return receive inherit borrow own
collect save store place pack haggle dance cook smile hate hope wish believe doubt claim pretend imagine dream joke
stitch mend hem drag scratch crack fade smell sound seem appear remind promise refuse offer try plan decide finish
graduate marry die pass photograph document record name ticks tick hum sparkle shine glow rest turn touch hug kiss
thank fill empty drop pick pull push join share change happen matter mean learn study treasure cherish trust`);

const BASES = new Set([...REGULAR, ...IRREGULAR.map(([base]) => base)]);
const PAST_TO_BASE = new Map(IRREGULAR.map(([base, past]) => [past, base]));
const PARTICIPLE_TO_PAST = new Map(IRREGULAR.map(([, past, part]) => [part ?? past, past]));
/** Past forms that can't also be a participle, so "gave" always has someone giving. */
const ONLY_PAST = new Set(IRREGULAR.filter(([, past, part]) => part && part !== past).map(([, past]) => past));

const AUX = set('be was do did have had can could would should will shall might may must used');
const NOT_VERB_ED = set('hundred sacred beloved red bed shed need indeed kindred');
/** What follows one of these is something said, thought or wished, not something that happened. */
const EMBEDDING = set(`
say said tell told think thought believe believed know knew hear heard wish wished hope hoped dream dreamed dreamt
pretend pretended imagine imagined claim claimed joke joked swear swore guess guessed suppose supposed doubt doubted
feel felt seem seemed insist insisted lie lied promise promised write wrote ask asked wonder wondered assume assumed
figure figured suspect suspected deny denied appear appeared mean meant understand understood learn learned true false
untrue myth rumor rumour`);

const PREPOSITIONS = set(`
in on at with from to across for before after by during near beside behind into onto through around under over until
since about between inside outside above below against without along past toward towards among beyond despite except`);
/** Dropping these would change what the rest of the statement says. */
const ESSENTIAL_PREPOSITIONS = set('until without except despite since against');
const LINKS = set('so because when while after before until since where although though whereas then if unless whether');
/** A statement containing one of these is only true with everything that was attached to it. */
const SCOPE_WORDS = set(`
not never no none nobody nothing nowhere hardly barely rarely seldom only always every each all most usually often
sometimes both neither either first last almost nearly if unless just except`);
/** Inside a detail, these limit when or how far the statement holds. */
const NARROWS = set('not never no none only always every each all if unless just except');
const IMAGINARY = set('dream dreams story stories movie film play book mind imagination head theory game tale');
const TIME_WORDS = set(`
morning mornings evening evenings night nights day days week weeks month months year years summer winter spring autumn
fall weekend weekends afternoon time sunday sundays monday mondays tuesday tuesdays wednesday wednesdays thursday
thursdays friday fridays saturday saturdays january february march april may june july august september october
november december christmas easter`);
const CALENDAR = set(`
january february march april may june july august september october november december monday tuesday wednesday
thursday friday saturday sunday sundays saturdays christmas easter thanksgiving`);
const ADVERBS = set('not never always still just also even really once often usually only almost nearly then later finally');

const NUMBERS: Record<string, string> = Object.fromEntries(
  `zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
  eighteen nineteen twenty`
    .split(/\s+/)
    .map((word, i) => [word, String(i)])
);

const FILLERS = set('yes yeah yep yup nope well oh ah um uh hmm honestly actually okay ok anyway though however really');
const ARTICLES = set('a an the');

const MALE = set('dad grandfather brother uncle husband boyfriend son man boy guy gentleman nephew grandson godfather stepdad king');
const FEMALE = set('mom grandmother sister aunt wife girlfriend daughter woman girl lady niece granddaughter godmother stepmom queen');
const PERSON_NOUNS = set(`
man woman boy girl guy lady gentleman boss neighbor neighbour nurse baby kid child someone somebody person colleague coworker
ex fiance fiancee nephew niece grandson granddaughter godfather godmother stepdad stepmom stranger cousin classmate
teammate captain chef priest soldier student king queen patient witness guest host clerk cop`);
/** "My teacher", "the seller": people too, unlike "the drawer". */
const PERSON_SUFFIX = /(?:er|or|ist|man|woman|ian)$/;
const NOT_PEOPLE = set(`
after other another ever never over under paper drawer letter flower corner river water winter summer dinner sweater
leather number mirror color door floor shutter cover collar together either neither rather later better older younger
bigger wonder computer container butter pepper counter folder ladder order paper poster powder shower silver copper
feather finger shoulder danger weather whether customer's brother father mother sister matter quarter mister master
center theater laughter layer border motor tractor factor error horror floor poor interior exterior major minor
human german italian indian guitarist-stand player printer recorder radiator calculator typewriter helicopter
transistor sailor-suit everywhere`);
const PERSON_MODIFIERS = set('best old older oldest younger youngest little late dear big great former');

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export interface SourceWord {
  raw: string;
  norm: string;
  start: number;
  end: number;
  /** A comma, dash, colon or semicolon stands before this word. */
  breakBefore: boolean;
  isPossessive: boolean;
  /** Put here by a later correction; `start` and `end` still point at the corrected word. */
  isCorrected?: boolean;
}

const CONTRACTIONS: Array<[RegExp, string]> = [
  [/^can't$|^cannot$/, 'can not'],
  [/^won't$/, 'will not'],
  [/^ain't$/, 'be not'],
  [/n't$/, ' not'],
  [/'m$/, ' am'],
  [/'re$/, ' are'],
  [/'ve$/, ' have'],
  [/'ll$/, ' will'],
  [/^(it|he|she|that|there|what|who|here|where)'s$/, '$1 is'],
];

/** Splits text into plain lower-case words, with contractions written out. */
export function readSourceWords(text: string): SourceWord[] {
  const words: SourceWord[] = [];
  let previousEnd = 0;
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:['\u2019\u02bc][\p{L}\p{N}]+)*['\u2019]?/gu)) {
    const raw = match[0].replace(/(?<![sS])['\u2019]$/, '');
    const start = match.index;
    const end = start + raw.length;
    const gap = text.slice(previousEnd, start);
    let norm = raw.toLowerCase().replace(/[\u2019\u02bc]/g, "'");
    for (const [pattern, replacement] of CONTRACTIONS) {
      if (!pattern.test(norm)) continue;
      norm = norm.replace(pattern, replacement);
      break;
    }
    const isPossessive = /'s?$/.test(norm);
    norm = norm.replace(/'s?$/, '');
    norm.split(' ').forEach((part, i) => {
      words.push({
        raw,
        norm: part,
        start,
        end,
        breakBefore: i === 0 && words.length > 0 && /[,;:()\u2014\u2013]|\s-\s/.test(gap),
        isPossessive,
      });
    });
    previousEnd = end;
  }
  // "we'd dance" is would, "we'd danced" is had.
  return words.flatMap((word, i) => {
    if (!/'d$/.test(word.norm)) return [word];
    const next = words.slice(i + 1).find((w) => !ADVERBS.has(w.norm))?.norm ?? '';
    return [
      { ...word, norm: word.norm.slice(0, -2) },
      { ...word, norm: BASES.has(next) || next === 'be' ? 'would' : 'had', breakBefore: false },
    ];
  });
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export type Gender = 'male' | 'female';

export interface Mention {
  /** The same person always gets the same key. */
  key: string;
  gender?: Gender;
  /** Where the person was named: an ID chosen by the caller, and the words used. */
  sourceId: string;
  words: SourceWord[];
}

interface PersonPhrase {
  relation?: string;
  names: string[];
  modifiers: string[];
  length: number;
  isIndefinite: boolean;
}

/** Everything known about names and the object before reading sentences. */
export class Lexicon {
  readonly objectWords: string[];
  private readonly names = new Set<string>();
  private readonly places = new Set<string>();
  /** relation -> names given directly with it, as in "my roommate Jess". */
  private readonly namesOfRelation = new Map<string, Set<string>>();
  private readonly relationOfName = new Map<string, Set<string>>();

  constructor(objectName: string, sentences: string[], places: string[]) {
    this.objectWords = readSourceWords(objectName)
      .map((w) => w.norm)
      .filter((w) => !ARTICLES.has(w) && !/^(?:my|our|this)$/.test(w));
    for (const place of places) for (const word of readSourceWords(place)) this.places.add(word.norm);
    for (const sentence of sentences) this.collectNames(readSourceWords(sentence));
    for (const sentence of sentences) this.collectAliases(readSourceWords(sentence));
  }

  isPlace(norm: string): boolean {
    return this.places.has(norm);
  }

  isName(word: SourceWord | undefined): boolean {
    return word !== undefined && this.names.has(word.norm) && /^\p{Lu}/u.test(word.raw);
  }

  private collectNames(words: SourceWord[]): void {
    words.forEach((word, i) => {
      if (!/^\p{Lu}\p{Ll}+/u.test(word.raw) || this.places.has(word.norm) || CALENDAR.has(word.norm)) return;
      if (this.objectWords.includes(word.norm) || relation(word.norm) || isCommonWord(word.norm)) return;
      const before = words[i - 1]?.norm ?? '';
      if (/^(?:in|at|near|across|through|around)$/.test(before)) {
        this.places.add(word.norm);
        return;
      }
      const next = words[i + 1];
      const opensLikeAName = !isVerbWord(word.norm) && next !== undefined && (isVerbWord(next.norm) || next.norm === 'and');
      if (i > 0 || opensLikeAName || word.isPossessive) this.names.add(word.norm);
    });
  }

  private collectAliases(words: SourceWord[]): void {
    words.forEach((word, i) => {
      const kin = relation(word.norm);
      const next = words[i + 1];
      if (!kin || word.isPossessive || !this.isName(next) || next.breakBefore) return;
      const byRelation = this.namesOfRelation.get(kin) ?? new Set();
      this.namesOfRelation.set(kin, byRelation.add(next.norm));
      const byName = this.relationOfName.get(next.norm) ?? new Set();
      this.relationOfName.set(next.norm, byName.add(kin));
    });
  }

  /** Reads "my best friend", "Grandma Rose", "Jess" or "the nurse" starting at `index`. */
  readPerson(words: SourceWord[], index: number): PersonPhrase | null {
    let i = index;
    let owned = false;
    let article = '';
    if (/^(?:my|our|your)$/.test(words[i]?.norm ?? '')) {
      owned = true;
      i++;
    } else if (ARTICLES.has(words[i]?.norm ?? '')) {
      article = words[i].norm;
      i++;
    }
    const inPhrase = (w: SourceWord | undefined): w is SourceWord =>
      w !== undefined && (w === words[index] || !w.breakBefore) && !words[i - 1]?.isPossessive;
    const modifiers: string[] = [];
    while (inPhrase(words[i]) && PERSON_MODIFIERS.has(words[i].norm)) modifiers.push(words[i++].norm);

    const names: string[] = [];
    let kin: string | undefined;
    if (inPhrase(words[i])) {
      kin = relation(words[i].norm) ?? undefined;
      const isPersonNoun =
        PERSON_NOUNS.has(words[i].norm) ||
        ((owned || article !== '') && PERSON_SUFFIX.test(words[i].norm) && words[i].norm.length > 4 &&
          !NOT_PEOPLE.has(words[i].norm) && !this.objectWords.includes(words[i].norm));
      if (!kin && isPersonNoun) kin = words[i].norm;
      if (kin) i++;
    }
    if (!kin && (owned || article || modifiers.length > 0)) return null;
    while (inPhrase(words[i]) && this.isName(words[i])) names.push(words[i++].norm);
    if (!kin && names.length === 0) return null;
    return { relation: kin, names, modifiers, length: i - index, isIndefinite: article === 'a' || article === 'an' };
  }

  /** The key for a person, joining a name and the relationship it was introduced with. */
  personKey(person: PersonPhrase): string {
    const prefix = person.isIndefinite ? 'a ' : '';
    if (person.names.length > 0) return `@${person.names[0]}`;
    const described = [...person.modifiers, person.relation].join(' ');
    const names = this.namesOfRelation.get(person.relation ?? '');
    if (person.modifiers.length === 0 && !person.isIndefinite && names?.size === 1) return `@${[...names][0]}`;
    return `@${prefix}${described}`;
  }

  genderOf(person: PersonPhrase): Gender | undefined {
    const relations = person.relation ? [person.relation] : [...(this.relationOfName.get(person.names[0]) ?? [])];
    if (relations.some((r) => MALE.has(r))) return 'male';
    if (relations.some((r) => FEMALE.has(r))) return 'female';
    return undefined;
  }
}

/** Relationship group for a singular word: "father" is dad, but "sisters" is not one sister. */
function relation(norm: string): string | null {
  if (/[^s]s$/.test(norm) && !/^(?:pops|sis)$/.test(norm)) return null;
  return relationshipGroupForToken(norm);
}

const COMMON = set(`
i we you he she it they me us him her them my our your his its their mine yours this that these those who what when where
why how which is are am was were be been and or but so if because there here not no never some any many much more most
everyone everything something anything then now later today yesterday tomorrow one`);

function isCommonWord(norm: string): boolean {
  return (
    COMMON.has(norm) || ARTICLES.has(norm) || PREPOSITIONS.has(norm) || LINKS.has(norm) || FILLERS.has(norm) ||
    ADVERBS.has(norm) || AUX.has(norm) || SCOPE_WORDS.has(norm) || NUMBERS[norm] !== undefined || TIME_WORDS.has(norm) ||
    /^(?:maybe|perhaps|probably|possibly|sorry|wait|sure|guess|think|as|of|like)$/.test(norm)
  );
}

function isVerbWord(norm: string): boolean {
  return (
    AUX.has(norm) || /^(?:is|are|am|were|has|does)$/.test(norm) || PAST_TO_BASE.has(norm) || PARTICIPLE_TO_PAST.has(norm) ||
    (/ed$/.test(norm) && norm.length > 3 && !NOT_VERB_ED.has(norm)) || BASES.has(norm) || BASES.has(norm.replace(/e?s$/, ''))
  );
}

/** Lists the people a text names, in order. */
export function findMentions(words: SourceWord[], lexicon: Lexicon, sourceId: string): Mention[] {
  const mentions: Mention[] = [];
  for (let i = 0; i < words.length; i++) {
    const person = lexicon.readPerson(words, i);
    if (!person) continue;
    mentions.push({
      key: lexicon.personKey(person),
      gender: lexicon.genderOf(person),
      sourceId,
      words: words.slice(i, i + person.length),
    });
    i += person.length - 1;
  }
  return mentions;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export interface Token {
  /** Comparable value: a word, a person key, or OBJECT. "'s" is appended when possessive. */
  value: string;
  words: SourceWord[];
  /** Set when the text used a pronoun: the pronoun's gender group. */
  pronoun?: 'he' | 'she' | 'they' | 'it';
  /** For a pronoun: 'none' if nobody fits, 'many' if it could be more than one. */
  referent?: 'one' | 'none' | 'many';
  /** The mention a pronoun was resolved to. */
  mention?: Mention;
  breakBefore: boolean;
  /** An article or possessive stood right before, so this starts a noun phrase. */
  afterDeterminer: boolean;
  /** "sits", "gives": present tense with a subject other than I or you. */
  isThirdPerson?: boolean;
  /** The verb of its statement. */
  isVerb?: boolean;
}

export interface ReadingContext {
  lexicon: Lexicon;
  /** People named before this sentence, oldest first. */
  earlier: Mention[];
  sourceId: string;
  /** True when something other than the object was just introduced, so "it" may mean that. */
  itIsUnclear: boolean;
}

function toTokens(words: SourceWord[], context: ReadingContext): { tokens: Token[]; introducesThing: boolean } {
  const { lexicon } = context;
  const tokens: Token[] = [];
  const here: Mention[] = [];
  let otherThing = context.itIsUnclear;
  let introducesThing = false;
  let determiner = '';
  let breakPending = false;

  const push = (value: string, source: SourceWord[], extra: Partial<Token> = {}) => {
    tokens.push({
      value,
      words: source,
      breakBefore: breakPending || source[0].breakBefore,
      afterDeterminer: determiner !== '',
      ...extra,
    });
    breakPending = false;
    determiner = '';
  };

  const resolve = (gender: Gender): Pick<Token, 'referent' | 'mention'> => {
    const fits = (m: Mention) => m.gender === undefined || m.gender === gender;
    for (const group of [here.filter(fits), context.earlier.filter(fits)]) {
      const people = new Set(group.map((m) => m.key));
      if (people.size === 0) continue;
      // Someone only the object mentioned is a possible meaning, but not one the owner gave.
      const mention = group.find((m) => m.sourceId !== '');
      return people.size === 1 && mention ? { referent: 'one', mention } : { referent: 'many' };
    }
    return { referent: 'none' };
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const { norm } = word;
    const possessive = word.isPossessive ? "'s" : '';

    // The object itself: "you", "this old camera".
    const objectLength = readObject(words, i, lexicon);
    if (objectLength > 0) {
      const last = words[i + objectLength - 1];
      push(last.isPossessive ? `${OBJECT}'s` : OBJECT, words.slice(i, i + objectLength));
      i += objectLength - 1;
      continue;
    }
    if (norm === 'you' || norm === 'your') {
      if (norm === 'your' && lexicon.readPerson(words, i)) {
        push("your's", [word]);
        continue;
      }
      push(norm === 'you' ? OBJECT : `${OBJECT}'s`, [word]);
      continue;
    }

    const person = lexicon.readPerson(words, i);
    if (person) {
      const source = words.slice(i, i + person.length);
      const key = lexicon.personKey(person);
      here.push({ key, gender: lexicon.genderOf(person), sourceId: context.sourceId, words: source });
      push(source[source.length - 1].isPossessive ? `${key}'s` : key, source);
      i += person.length - 1;
      continue;
    }

    if (/^(?:he|him|his|she|her|hers)$/.test(norm)) {
      const gender: Gender = norm.startsWith('h') && norm !== 'her' && norm !== 'hers' ? 'male' : 'female';
      const next = words[i + 1];
      const ownsNext =
        norm === 'his' ||
        (norm === 'her' && next !== undefined && !next.breakBefore &&
          (/^(?:own|first|last|old|best|little)$/.test(next.norm) || (!isCommonWord(next.norm) && !/ing$/.test(next.norm))));
      const found = resolve(gender);
      const isUnclearHere = found.referent === 'many' && here.filter((m) => !m.gender || m.gender === gender).length > 1;
      const base = found.mention?.key ?? `?${gender}${isUnclearHere && !ownsNext ? '-here' : ''}`;
      push(ownsNext ? `${base}'s` : base, [word], { pronoun: gender === 'male' ? 'he' : 'she', ...found });
      if (ownsNext) determiner = 'owned';
      continue;
    }
    if (/^(?:they|them|their)$/.test(norm)) {
      push(norm === 'their' ? "?they's" : '?they', [word], { pronoun: 'they', referent: 'many' });
      continue;
    }
    if (norm === 'it' || norm === 'its') {
      const suffix = norm === 'its' ? "'s" : '';
      if (otherThing) push(`?it${suffix}`, [word], { pronoun: 'it', referent: 'many' });
      else push(`${OBJECT}${suffix}`, [word]);
      continue;
    }

    if (ARTICLES.has(norm)) {
      determiner = norm;
      breakPending ||= word.breakBefore;
      continue;
    }
    if (norm === 'passed' && /^(?:away|on)$/.test(words[i + 1]?.norm ?? '')) {
      push('died', [word, words[i + 1]]);
      i++;
      continue;
    }

    const determinerBefore = determiner;
    push(canonicalWord(norm) + possessive, [word], {
      isThirdPerson: /s$/.test(norm) && !BASES.has(norm) && (BASES.has(norm.replace(/e?s$/, '')) || BASES.has(norm.slice(0, -1))),
    });
    if (/^(?:my|our)$/.test(norm) || possessive) determiner = 'owned';

    // "The lens broke and he fixed it": now "it" may be the lens.
    const token = tokens[tokens.length - 1];
    const before = tokens[tokens.length - 2];
    const isNoun = !isCommonWord(norm) && !isVerbWord(norm) && !/^\d/.test(norm);
    const inPrepositionalPhrase = before !== undefined && PREPOSITIONS.has(before.value);
    if (determinerBefore && isNoun && !/[^s]s$/.test(norm) && !inPrepositionalPhrase && !lexicon.isPlace(norm)) {
      const next = words[i + 1];
      const isHead = !next || next.breakBefore || isCommonWord(next.norm) || isVerbWord(next.norm);
      if (isHead) {
        otherThing = true;
        introducesThing = true;
      }
      if (!isHead && !token.breakBefore) determiner = determinerBefore;
    }
  }
  return { tokens, introducesThing };
}

/** Length of a phrase naming the object, such as "this old camera", or 0. */
function readObject(words: SourceWord[], index: number, lexicon: Lexicon): number {
  const { objectWords } = lexicon;
  const head = objectWords[objectWords.length - 1];
  if (!head) return 0;
  let i = index;
  const hasDeterminer = /^(?:the|this|that|my|our)$/.test(words[i].norm);
  if (hasDeterminer) i++;
  const first = i;
  while (words[i] && objectWords.includes(words[i].norm) && (i === index || !words[i].breakBefore)) {
    const isHead = words[i].norm === head;
    i++;
    if (isHead) {
      const next = words[i];
      const before = words[index - 1];
      const endsHere =
        words[i - 1].isPossessive || !next || next.breakBefore || isCommonWord(next.norm) || isVerbWord(next.norm) ||
        /ing$/.test(next.norm) || lexicon.isName(next) || relation(next.norm) !== null;
      // "her camera", "a new camera", "two cameras" are some other camera.
      const startsHere = hasDeterminer || !before || words[index].breakBefore || isVerbWord(before.norm) ||
        PREPOSITIONS.has(before.norm) || /^(?:and|but|when|because|so)$/.test(before.norm);
      return endsHere && startsHere && i > first ? i - index : 0;
    }
  }
  return 0;
}

function canonicalWord(norm: string): string {
  if (/^(?:is|are|am)$/.test(norm)) return 'be';
  if (norm === 'were') return 'was';
  if (norm === 'has') return 'have';
  if (norm === 'does') return 'do';
  if (NUMBERS[norm] !== undefined) return NUMBERS[norm];
  if (/s$/.test(norm) && !BASES.has(norm)) {
    if (BASES.has(norm.slice(0, -1))) return norm.slice(0, -1);
    if (/es$/.test(norm) && BASES.has(norm.slice(0, -2))) return norm.slice(0, -2);
    if (/ies$/.test(norm) && BASES.has(`${norm.slice(0, -3)}y`)) return `${norm.slice(0, -3)}y`;
  }
  return norm;
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

export interface Detail {
  /** "in 1962", "every morning": one attached detail, as tokens. */
  tokens: Token[];
  /** It stood right after the verb, so the verb may mean something else without it. */
  isBound: boolean;
  isTime: boolean;
}

export interface Statement {
  /** Who did what, in order, without the details that can move around. */
  core: Token[];
  details: Detail[];
  /** Statements tied to this one by a word such as "because" or "when". */
  linked: Array<{ link: string; statement: Statement }>;
  /** Said with doubt. */
  isHedged: boolean;
  hasNow: boolean;
  /** Every word this statement was read from. */
  words: SourceWord[];
}

const HEDGE_PHRASES: string[][] = [
  ['i', 'think'], ['i', 'believe'], ['i', 'guess'], ['i', 'suppose'], ['maybe'], ['perhaps'], ['probably'], ['possibly'],
];
const MORE_DOUBT =
  /\b(?:apparently|supposedly|allegedly|as far as i know|i(?:'ve| have)? heard|must have|may have|might|seems?|seemed|not (?:completely |quite |100% )?(?:sure|certain)|no idea|don'?t know|or something)\b/i;

const plain = (text: string) => text.replace(/[\u2018\u2019\u02bc]/g, "'");

/** "I think about him" is not doubt; "I think it was him" is. */
export function soundsUnsure(text: string): boolean {
  const cleaned = plain(text).replace(/\bI\s+think\s+(?:about|of)\b/gi, ' ');
  return hasHedge(cleaned) || MORE_DOUBT.test(cleaned);
}

const DOUBT_ONLY =
  /^(?:but|and|though|or)?[\s,]*(?:honestly|actually|well)?[\s,]*(?:(?:i'?m|i\s+am)?\s*(?:still\s+)?not\s+(?:\w+\s+)?(?:sure|certain)|i\s+(?:could|might|may)\s+be\s+(?:wrong|mistaken)|i\s+can'?t\s+be\s+(?:sure|certain)|maybe\s+not|don'?t\s+quote\s+me)(?:\s+(?:about|of|on)\s+(?:that|it|this|any\s+of\s+(?:that|it)))?(?:[\s,]+(?:exactly|anymore|for\s+sure|clearly|well|though|now|actually|honestly))*[\s.!\u2026]*$/i;
const FORGOT_ONLY =
  /^(?:but|and|though)?[\s,]*(?:honestly|actually|well)?[\s,]*i\s+(?:don'?t|can'?t)\s+(?:really\s+|quite\s+)?(?:remember|recall|know)(?:\s+(?:for\s+sure|exactly|clearly|well|though|anymore|now|it\s+well))*[\s.!,\u2026]*$/i;
const DENIAL_ONLY =
  /^(?:no|oh|wait|sorry|actually|but|well)?[\s,]*(?:no|wait|sorry|actually)?[\s,]*(?:(?:that|it|this)(?:'s|\s+is|\s+was|\s+isn't|\s+wasn't|\s+never)?\s*(?:not\s+)?(?:true|right|wrong|false|happened|correct|a\s+lie|a\s+joke)|scratch\s+that|i\s+(?:was\s+wrong|made\s+(?:that|it)\s+up|was\s+(?:joking|kidding)|lied)|never\s+mind(?:\s+that)?|forget\s+(?:that|it))[\s.!,\u2026]*$/i;

/** Nothing but doubt about what was said before. "I don't remember" only counts in the same breath. */
export function isDoubtOnly(text: string, sameMessage: boolean): boolean {
  const cleaned = plain(text).trim();
  return DOUBT_ONLY.test(cleaned) || (sameMessage && FORGOT_ONLY.test(cleaned));
}

/** "That's not true." takes back what was said before. "That's right." does not match. */
export function isDenialOnly(text: string): boolean {
  const cleaned = plain(text).trim();
  if (/^(?:yes|yeah)?[\s,]*(?:that|it|this)(?:'s|\s+is|\s+was)\s+(?:true|right|correct)\b/i.test(cleaned)) return false;
  return DENIAL_ONLY.test(cleaned);
}

const isPast = (value: string) =>
  value === 'was' || value === 'did' || value === 'had' || PAST_TO_BASE.has(value) ||
  (/ed$/.test(value) && value.length > 3 && !NOT_VERB_ED.has(value));

const skipAdverbs = (tokens: Token[], from: number, step: 1 | -1): Token | undefined => {
  let i = from + step;
  while (tokens[i] && ADVERBS.has(tokens[i].value)) i += step;
  return tokens[i];
};

/** True when this token is a verb with its own subject, not "a cracked strap" or "to fix". */
function isFinite(tokens: Token[], index: number): boolean {
  const token = tokens[index];
  const { value } = token;
  if (token.afterDeterminer) return false;
  const before = skipAdverbs(tokens, index, -1);
  if (AUX.has(value)) return before?.value !== 'to' && !AUX.has(before?.value ?? '');
  if (isPast(value)) return !before || !(AUX.has(before.value) || before.value === 'to');
  if (token.isThirdPerson) return before !== undefined && before.value !== 'to' && !PREPOSITIONS.has(before.value);
  if (!BASES.has(value)) return false;
  if (!before) return false;
  return /^(?:i|we|who|\?they|<object>)$/.test(before.value) || (/[^s]s$/.test(before.value) && !before.value.endsWith("'s"));
}

const finiteIndexes = (tokens: Token[]) => tokens.flatMap((_, i) => (isFinite(tokens, i) ? [i] : []));

interface Piece {
  link: string;
  tokens: Token[];
}

/** Cuts a sentence at punctuation and joining words, then puts back what can't stand alone. */
function readPieces(tokens: Token[], keepWhole: boolean): Piece[] {
  const raw: Piece[] = [];
  const clauseFollows = (from: number) => {
    let end = from + 1;
    while (end < tokens.length && !tokens[end].breakBefore && !/^(?:and|but|or)$/.test(tokens[end].value)) end++;
    return finiteIndexes(tokens.slice(from + 1, end)).length > 0;
  };
  tokens.forEach((token, i) => {
    const isJoin = /^(?:and|but|who|which)$/.test(token.value);
    const isLink = LINKS.has(token.value) && clauseFollows(i);
    if (i === 0 || token.breakBefore || isJoin || isLink) {
      // ", and when I left": both words introduce the same piece.
      const last = raw[raw.length - 1];
      if (last && last.tokens.length === 0 && !token.breakBefore) {
        if (isJoin || isLink) last.link = token.value;
        else last.tokens.push(token);
        return;
      }
      raw.push({ link: isJoin || isLink ? token.value : '', tokens: isJoin || isLink ? [] : [token] });
      return;
    }
    raw[raw.length - 1].tokens.push(token);
  });

  const joinToken = (value: string): Token[] =>
    value ? [{ value, words: [], breakBefore: false, afterDeterminer: false }] : [];
  const whole = (pieces: Piece[]): Piece => ({
    link: pieces[0].link,
    tokens: pieces.flatMap((p, i) => (i === 0 ? p.tokens : [...joinToken(p.link), ...p.tokens])),
  });

  if (keepWhole || tokens.some((t) => /^(?:or|if|unless|whether)$/.test(t.value))) return [whole(raw)];

  // "…, he said" at the end governs everything before it.
  const endsInEmbedding = raw.some((p) => {
    const last = p.tokens[p.tokens.length - 1];
    return last !== undefined && EMBEDDING.has(last.value) && raw.length > 1 && !/^(?:true|false)$/.test(last.value);
  });
  if (endsInEmbedding) return [whole(raw)];

  const merged: Piece[] = [];
  let waiting: Piece[] = [];
  let isLocked = false;
  for (const piece of raw) {
    const finites = finiteIndexes(piece.tokens);
    const canElideSubject =
      piece.tokens.length > 0 &&
      (piece.link === 'and' || piece.link === 'but' || ADVERBS.has(piece.tokens[0].value) || ONLY_PAST.has(piece.tokens[0].value));
    const startsWithPresent =
      (piece.link === 'and' || piece.link === 'but') && BASES.has(piece.tokens[0]?.value) && !piece.tokens[0].afterDeterminer &&
      merged.length > 0 && !isPast(merged[merged.length - 1].tokens[finiteIndexes(merged[merged.length - 1].tokens)[0]]?.value ?? 'was');
    const startsWithVerb = finites[0] !== undefined && piece.tokens.slice(0, finites[0]).every((t) => ADVERBS.has(t.value));
    const standsAlone =
      !isLocked &&
      (startsWithPresent || (finites.length > 0 && (!startsWithVerb || canElideSubject || /^(?:who|which)$/.test(piece.link))));

    if (standsAlone) {
      merged.push(waiting.length > 0 ? whole([...waiting, piece]) : piece);
      waiting = [];
    } else if (merged.length > 0) {
      merged[merged.length - 1] = whole([merged[merged.length - 1], piece]);
    } else {
      waiting.push(piece);
    }
    // After "she said", "it's not true that" or a clause inside a clause, nothing stands on its own.
    if (finites.length > 1 || piece.tokens.some((t) => EMBEDDING.has(t.value) || t.value === 'that')) isLocked = true;
  }
  if (waiting.length > 0) merged.push(whole(waiting));
  return merged;
}

const isSubjectLike = (token: Token) =>
  /^(?:i|we)$/.test(token.value) || token.value === OBJECT || token.pronoun !== undefined || token.value.startsWith('@');

/** Length of a movable time phrase without a preposition: "every morning", "last summer". */
function timePhraseLength(tokens: Token[], index: number): number {
  return /^(?:every|each|last|next|that|this|1|all)$/.test(tokens[index]?.value ?? '') &&
    TIME_WORDS.has(tokens[index + 1]?.value ?? '')
    ? 2
    : 0;
}

function isPrepositionAt(tokens: Token[], index: number): boolean {
  const next = tokens[index + 1];
  if (!PREPOSITIONS.has(tokens[index].value) || !next) return false;
  return !(tokens[index].value === 'to' && (BASES.has(next.value) || next.value === 'be') && !next.afterDeterminer);
}

function makeDetail(tokens: Token[], isBound: boolean): Detail {
  const last = tokens[tokens.length - 1].value;
  return { tokens, isBound, isTime: /^\d{4}s?$/.test(last) || TIME_WORDS.has(last) };
}

/** Separates the details of a statement ("in 1962", "with her first paycheck") from its core. */
function buildStatement(input: Token[], isHedged: boolean): Statement {
  const words = input.flatMap((t) => t.words);
  let tokens = input.filter((t) => t.value !== 'now');
  const hasNow = tokens.length !== input.length;
  while (tokens.length > 1 && FILLERS.has(tokens[0].value)) tokens = tokens.slice(1);
  while (tokens.length > 1 && FILLERS.has(tokens[tokens.length - 1].value)) tokens = tokens.slice(0, -1);

  const details: Detail[] = [];
  // Details in front: "In 2019 he died", "Every morning before breakfast, he wound it".
  for (;;) {
    const verb = finiteIndexes(tokens)[0];
    if (verb === undefined) break;
    const time = timePhraseLength(tokens, 0);
    if (time > 0) {
      details.push(makeDetail(tokens.slice(0, time), false));
      tokens = tokens.slice(time);
      continue;
    }
    if (!isPrepositionAt(tokens, 0)) break;
    let end = 2;
    while (end < verb && !tokens[end].breakBefore && !isPrepositionAt(tokens, end) && !isSubjectLike(tokens[end])) end++;
    if (end >= verb) break;
    details.push(makeDetail(tokens.slice(0, end), false));
    tokens = tokens.slice(end);
  }

  const verb = finiteIndexes(tokens)[0] ?? -1;
  const core: Token[] = tokens.slice(0, verb + 1);
  let current: Token[] = core;
  let lastWasVerb = true;
  for (let i = verb + 1; i < tokens.length; i++) {
    const token = tokens[i];
    const time = timePhraseLength(tokens, i);
    if (time > 0) {
      details.push(makeDetail(tokens.slice(i, i + time), lastWasVerb));
      current = core;
      i += time - 1;
      lastWasVerb = false;
      continue;
    }
    if (verb >= 0 && isPrepositionAt(tokens, i)) {
      current = [token, tokens[i + 1]];
      details.push({ tokens: current, isBound: lastWasVerb, isTime: false });
      i++;
      lastWasVerb = false;
      continue;
    }
    current.push(token);
    if (current === core && !ADVERBS.has(token.value)) {
      lastWasVerb = isPast(token.value) || BASES.has(token.value) || /ing$/.test(token.value) || PARTICIPLE_TO_PAST.has(token.value);
    }
  }
  if (core[verb]) core[verb] = { ...core[verb], isVerb: true };
  return rewrite({
    core,
    details: details.map((d) => makeDetail(d.tokens, d.isBound)),
    linked: [],
    isHedged,
    hasNow,
    words,
  });
}

const word = (value: string, like: Token): Token => ({
  value,
  words: like.words,
  breakBefore: false,
  afterDeterminer: false,
});

const GIVES_TO = set('give gave send sent show showed bring brought hand handed lend lent leave left sell sold pass passed');
const MAKES_FOR = set('buy bought make made get got find found build built');

/** Puts a few equivalent phrasings into one form. Each keeps who did what to whom. */
function rewrite(statement: Statement): Statement {
  let { core, details } = statement;
  const verb = finiteIndexes(core)[0] ?? -1;
  const verbToken = core[verb];
  if (!verbToken) return statement;

  // "gave me this camera" = "gave this camera to me"
  const receiver = core[verb + 1];
  const canReceive =
    receiver !== undefined && core.length > verb + 2 && !receiver.value.endsWith("'s") &&
    (/^(?:me|us)$/.test(receiver.value) || receiver.value.startsWith('@') || /^\?(?:male|female|they)$/.test(receiver.value));
  const preposition = GIVES_TO.has(verbToken.value) ? 'to' : MAKES_FOR.has(verbToken.value) ? 'for' : '';
  if (canReceive && preposition) {
    core = [...core.slice(0, verb + 1), ...core.slice(verb + 2)];
    details = [{ tokens: [word(preposition, receiver), receiver], isBound: false, isTime: false }, ...details];
  }

  // "told me to start" = "said I should start"
  if (verbToken.value === 'told' && core[verb + 1]?.value === 'me' && core[verb + 2]?.value === 'to' && core[verb + 3]) {
    core = [
      ...core.slice(0, verb),
      word('said', verbToken),
      word('i', core[verb + 1]),
      word('should', core[verb + 2]),
      ...core.slice(verb + 3),
    ];
  }

  // "photographed her" = "took a photo of her"
  if (verbToken.value === 'photographed' && core[verb + 1]) {
    core = [...core.slice(0, verb), ...['took', 'photo', 'of'].map((v) => word(v, verbToken)), ...core.slice(verb + 1)];
  }

  if (verbToken.value === 'was') {
    const from = (value: string) => details.find((d) => d.tokens[0].value === value && d.tokens.length === 2);
    const subject = core.slice(0, verb);
    const done = core[verb + 1];
    const past = done && (PARTICIPLE_TO_PAST.get(done.value) ?? (/ed$/.test(done.value) ? done.value : undefined));
    const by = from('by');
    const gift = from('from');
    if (past && by && by.tokens[1].value.startsWith('@')) {
      // "was given to me by Jess" = "Jess gave it to me"
      core = [by.tokens[1], word(past, done), ...subject, ...core.slice(verb + 2)];
      details = details.filter((d) => d !== by).map((d) => ({ ...d, isBound: false }));
    } else if (core.length === verb + 2 && done.value === 'gift' && gift && subject.length === 1 && subject[0].value === OBJECT) {
      // "was a gift from my father" = "my father gave it to me"
      core = [gift.tokens[1], word('gave', done), subject[0]];
      details = [
        { tokens: [word('to', done), word('me', done)], isBound: false, isTime: false },
        ...details.filter((d) => d !== gift).map((d) => ({ ...d, isBound: false })),
      ];
    }
  }
  return { ...statement, core, details };
}

/** Turns "the stitches showing on his feet" after a present-tense statement into "the stitches show…". */
function readAbsolute(tokens: Token[], isPresent: boolean): Token[] | null {
  const index = tokens.findIndex((t) => /ing$/.test(t.value));
  if (!isPresent || index < 1 || finiteIndexes(tokens).length > 0) return null;
  if (!tokens[0].afterDeterminer && !isSubjectLike(tokens[0])) return null;
  if (tokens.slice(0, index).some((t) => PREPOSITIONS.has(t.value))) return null;
  const stem = tokens[index].value.slice(0, -3);
  const base = [stem, `${stem}e`, stem.slice(0, -1)].find((b) => BASES.has(b));
  if (!base) return null;
  return tokens.map((t, i) => (i === index ? { ...t, value: base } : t));
}

/** Removes "I think" and "maybe", and tells whether any were there. */
function stripHedges(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const phrase = HEDGE_PHRASES.find((p) => p.every((value, k) => tokens[i + k]?.value === value));
    const next = tokens[i + (phrase?.length ?? 0)];
    if (!phrase || /^(?:about|of)$/.test(next?.value ?? '')) {
      out.push(tokens[i]);
      continue;
    }
    if (next && tokens[i].breakBefore) tokens[i + phrase.length] = { ...next, breakBefore: true };
    i += phrase.length - 1;
  }
  return out;
}

const textOf = (sentence: string, tokens: Token[]): string => {
  const words = tokens.flatMap((t) => t.words);
  if (words.length === 0) return '';
  return sentence.slice(Math.min(...words.map((w) => w.start)), Math.max(...words.map((w) => w.end)));
};

/**
 * Reads one sentence as separate statements. "Mom bought it and Dad sold it" gives two;
 * "She said Mom bought it and Dad sold it" gives one, because all of it is what she said.
 */
export function readStatements(
  sentence: string,
  words: SourceWord[],
  context: ReadingContext
): { statements: Statement[]; tokens: Token[]; introducesThing: boolean } {
  const { tokens, introducesThing } = toTokens(words, context);
  const statements: Statement[] = [];
  // Doubt reaches across "and", but not across "but".
  const parts: Token[][] = [[]];
  for (const token of tokens) {
    if ((token.value === 'but' || token.value === 'though') && parts[parts.length - 1].length > 0) parts.push([]);
    parts[parts.length - 1].push(token);
  }
  const hasQuotation = /["\u201c\u201d]/.test(sentence);
  const isLockedByFirst = (part: Token[]) =>
    part.some((t) => EMBEDDING.has(t.value)) && !/^i (?:do|can) not know\b/.test(part.map((t) => t.value).join(' '));
  const groups = hasQuotation || isLockedByFirst(stripHedges([...parts[0]])) ? [tokens] : parts;

  let hedged = groups.map((group) => soundsUnsure(textOf(sentence, group)));
  const doubtful = groups.map((group) => isDoubtOnly(textOf(sentence, group), true));
  hedged = hedged.map((value, i) => value || doubtful.slice(i + 1).some(Boolean));

  groups.forEach((group, g) => {
    if (doubtful[g] && groups.length > 1) return;
    const clean = stripHedges([...group]);
    if (clean.length === 0) return;
    let opening: Array<{ link: string; statement: Statement }> = [];
    let main: Statement | null = g > 0 ? (statements[statements.length - 1] ?? null) : null;
    let mainIsHere = false;

    for (const piece of readPieces(clean, hasQuotation)) {
      let pieceTokens = piece.tokens;
      if (pieceTokens.length === 0) continue;
      const previous = main;

      if (/^(?:who|which)$/.test(piece.link) && previous) {
        const last = previous.details[previous.details.length - 1]?.tokens ?? previous.core;
        const antecedent = last[last.length - 1];
        const fits = antecedent && (piece.link === 'who' ? antecedent.value.startsWith('@') : antecedent.value === OBJECT);
        pieceTokens = [fits ? antecedent : word(piece.link, pieceTokens[0]), ...pieceTokens];
      } else {
        const first = finiteIndexes(pieceTokens)[0] ?? (BASES.has(pieceTokens[0].value) ? 0 : undefined);
        const lacksSubject = first !== undefined && pieceTokens.slice(0, first).every((t) => ADVERBS.has(t.value));
        if (lacksSubject && previous) {
          const verb = finiteIndexes(previous.core)[0] ?? 0;
          pieceTokens = [...previous.core.slice(0, verb).filter((t) => !ADVERBS.has(t.value)), ...pieceTokens];
        }
      }

      for (const [text, asPresent] of splitTrailers(pieceTokens)) {
        const isPresent = main !== null && !isPast(main.core[finiteIndexes(main.core)[0]]?.value ?? 'was');
        if (asPresent === 'role') {
          // "bought it, as a present for Mom": the object was a present for Mom.
          const verb = main ? finiteIndexes(main.core)[0] : undefined;
          const isAboutObject = main !== null && verb !== undefined && main.core[verb + 1]?.value === OBJECT;
          const tense = isPresent ? 'be' : 'was';
          const role = text.slice(1);
          statements.push(
            buildStatement(
              isAboutObject ? [word(OBJECT, text[0]), word(tense, text[0]), ...role] : text,
              hedged[g]
            )
          );
          continue;
        }
        const absolute = asPresent === 'absolute' ? readAbsolute(text, isPresent) : null;
        const statement = buildStatement(absolute ?? text, hedged[g]);
        if (LINKS.has(piece.link)) {
          if (main && mainIsHere) main.linked.push({ link: piece.link, statement });
          else opening.push({ link: piece.link, statement });
          continue;
        }
        statement.linked.push(...opening);
        opening = [];
        statements.push(statement);
        main = statement;
        mainIsHere = true;
      }
    }
    for (const { link, statement } of opening) {
      statement.core.unshift(word(link, statement.core[0] ?? clean[0]));
      statements.push(statement);
    }
  });
  return { statements, tokens, introducesThing };
}

/** Cuts ", as a present for Mom" and ", the stitches showing…" off the end of a piece. */
function splitTrailers(tokens: Token[]): Array<[Token[], 'main' | 'role' | 'absolute']> {
  for (let i = 1; i < tokens.length; i++) {
    if (!tokens[i].breakBefore) continue;
    const rest = tokens.slice(i);
    if (rest[0].value === 'as' && rest[1]?.afterDeterminer && finiteIndexes(rest).length === 0) {
      return [[tokens.slice(0, i), 'main'], [rest, 'role']];
    }
    if (readAbsolute(rest, true)) return [[tokens.slice(0, i), 'main'], [rest, 'absolute']];
  }
  return [[tokens, 'main']];
}

// ---------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------

export interface CompareOptions {
  /** Is this the same person or thing, given how each side names it? Only asked when the words differ. */
  samePerson: (story: Token, source: Token) => boolean;
  ignoreDoubt?: boolean;
}

function sameToken(story: Token, source: Token, options: CompareOptions): boolean {
  const unclear = (t: Token) => t.value.startsWith('?');
  if (story.value === source.value && !unclear(story)) return true;
  if (!story.pronoun && !source.pronoun) return false;
  if (story.value.endsWith("'s") !== source.value.endsWith("'s")) return false;
  return options.samePerson(story, source);
}

const sameTokens = (a: Token[], b: Token[], options: CompareOptions) =>
  a.length === b.length && a.every((token, i) => sameToken(token, b[i], options));

export interface TokenPair {
  story: Token;
  source: Token;
}

const pairUp = (story: Token[], source: Token[]): TokenPair[] => story.map((token, i) => ({ story: token, source: source[i] }));

const hasScopeWord = (tokens: Token[]) => tokens.some((t) => SCOPE_WORDS.has(t.value));

const LINKS_THAT_MAY_BE_LEFT_OUT = set('so because when while after before where although though whereas then since');

/**
 * Does the owner's statement carry the whole story statement? Returns the
 * matched words in pairs, or null. The story may leave details out where that is harmless. It may never add any.
 */
export function provesStatement(story: Statement, source: Statement, options: CompareOptions): TokenPair[] | null {
  if (source.isHedged && !story.isHedged && !options.ignoreDoubt) return null;
  if (!sameTokens(story.core, source.core, options)) return null;
  const verb = source.core[finiteIndexes(source.core)[0]]?.value ?? 'was';
  if (story.hasNow && !source.hasNow && isPast(verb)) return null;

  const used = pairUp(story.core, source.core);
  const taken = new Set<Detail>();
  let position = -1;
  for (const detail of story.details) {
    const index = source.details.findIndex(
      (d, i) => !taken.has(d) && (detail.isTime || i > position) && sameTokens(detail.tokens, d.tokens, options)
    );
    if (index < 0) return null;
    taken.add(source.details[index]);
    used.push(...pairUp(detail.tokens, source.details[index].tokens));
    if (!detail.isTime) position = index;
  }

  const takenLinks = new Set<number>();
  for (const { link, statement } of story.linked) {
    const index = source.linked.findIndex((l, i) => {
      if (takenLinks.has(i) || l.link !== link) return false;
      const proof = provesStatement(statement, l.statement, options);
      if (proof) used.push(...proof);
      return proof !== null;
    });
    if (index < 0) return null;
    takenLinks.add(index);
  }

  const leftOut = source.details.filter((d) => !taken.has(d));
  const leftOutLinks = source.linked.filter((_, i) => !takenLinks.has(i));
  if (leftOut.length + leftOutLinks.length > 0 && hasScopeWord(source.core)) return null;
  for (const detail of leftOut) {
    const [first] = detail.tokens;
    if (detail.isBound || ESSENTIAL_PREPOSITIONS.has(first.value) || detail.tokens.some((t) => NARROWS.has(t.value))) return null;
    if (detail.tokens.some((t) => IMAGINARY.has(t.value))) return null;
  }
  for (const { link } of leftOutLinks) {
    if (!LINKS_THAT_MAY_BE_LEFT_OUT.has(link)) return null;
    // "I cry when I see it" is not "I cry"; "I cried when I saw it" is "I cried".
    if (/^(?:when|while|where)$/.test(link) && !isPast(verb)) return null;
  }
  return used;
}

/** What a statement would be without its "not", to find what it contradicts. */
export function withoutNegation(statement: Statement): Statement | null {
  const index = statement.core.findIndex((t) => t.value === 'not' || t.value === 'never');
  if (index < 0) return null;
  let core = statement.core.filter((_, i) => i !== index);
  const aux = core[index - 1];
  const main = core[index];
  if (aux?.value === 'did' && main) {
    const past = IRREGULAR.find(([base]) => base === main.value)?.[1];
    const regular = /e$/.test(main.value) ? `${main.value}d` : /[^aeiou]y$/.test(main.value) ? `${main.value.slice(0, -1)}ied` : `${main.value}ed`;
    core = [...core.slice(0, index - 1), { ...main, value: past ?? regular }, ...core.slice(index + 1)];
  }
  return { ...statement, core };
}
