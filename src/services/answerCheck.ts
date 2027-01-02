/**
 * Finds clear inventions in an AI answer: a memory the object cannot have, or a name,
 * place, number or relative the owner never mentioned.
 *
 * Story sentences must also be close to what the owner said.
 *
 * The checks are crude on purpose and do not judge whether a sentence is true. The owner
 * settles their own sentences, and the card shows each line next to what they said. An
 * empty result means "nothing was noticed", never "this is right".
 */
import {
  allContentWordsPresent,
  contentTokens,
  relationshipGroupForToken,
  relationshipGroupsIn,
  splitSentences,
  stemWord,
} from './evidence';
import { KNOWN_PLACES } from './memoryExtractor';
import { closestStatement, listOwnerStatements } from './ownerWords';
import { splitStorySentences } from './sentenceSplitter';
import type { ConversationMessage } from '../types/keepsake';

export type InventionKind =
  | 'memory_claim'
  | 'unmentioned_loss'
  | 'invented_name'
  | 'invented_number'
  | 'invented_relative';

export interface Invention {
  kind: InventionKind;
  /** The word or phrase, for the correction sent to the model. Never log it. */
  value: string;
}

interface Word {
  raw: string;
  /** Lower case, without a possessive. */
  key: string;
  /** At the start of a sentence, a quote or a clause, where a capital says little. */
  isStart: boolean;
  isPossessive: boolean;
}

/** Maps, because a plain object also answers to words such as "constructor". */
const NUMBERS = new Map(Object.entries({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
}));
const MULTIPLIERS = new Map(Object.entries({ dozen: 12, hundred: 100, thousand: 1000 }));
/** "The two of us" counts nobody the owner left out. */
const US_TWO = /\b(?:the |just |us |you )?two of (?:us|you|them)\b|\b(?:you|us) two\b/gi;

/** Relatives that evidence.ts does not group. */
const MORE_RELATIVES = new Set([
  'niece', 'nephew', 'grandson', 'granddaughter', 'grandchild', 'stepdad', 'stepfather',
  'stepmom', 'stepmother', 'stepson', 'stepdaughter', 'godfather', 'godmother', 'fiance',
  'fiancé', 'fiancee', 'fiancée', 'grandparent', 'grandparents', 'parents',
]);
/** "Hello, old friend" is a greeting. In a story, an unmentioned friend is an invention. */
const GREETING_RELATIVES = new Set(['friend', 'partner']);

const IGNORED_CAPITALS = new Set(['i', "i'm", "i've", "i'd", "i'll", 'ok', 'okay', 'tv', 'keepsake']);
/** What often follows a name that opens a sentence: "Margaret gave me…". */
const AFTER_A_NAME = new Set(
  'and gave was is has had took bought brought found said told asked loved liked used kept carried wore held made sent wrote left lived came went died passed taught sounds seems must would'.split(
    ' '
  )
);
const COMMON_OPENERS =
  /(?:thing|body|one|ing|ly|ness|tion|ment)$|^(?:life|time|home|music|coffee|love|people|work|school|childhood|whoever|whatever|whichever)$/;

const MEMORY_CLAIMS = [
  /\bI(?:'ve| have| had|'d| can| could| do)?(?: (?:still|also|really|clearly|always|just|even|vividly|fondly|almost))* (?:remember|recall|recollect|miss|missed|felt|saw|watched|smelled|knew|loved|sensed)\b/i,
  /\bI(?:'ll| will|'ve| have|'d| could| can)? never (?:forget|forgot|forgotten)\b/i,
  /\bI can still (?:see|hear|feel|smell|taste|picture)\b/i,
  /\b(?:in|from) my memor(?:y|ies)\b|\bmy (?:earliest|first|favou?rite|own) memor(?:y|ies)\b/i,
];
/** Says that the object was there. Fine only when it repeats the owner. */
const SHARED_PAST =
  /\bI was (?:there|with|beside|by your|in (?:his|her|your|their))\b|\bI(?:'ve| have) been (?:there|with|by|beside|through)\b|\bI(?:'ve| have)? spent\b|\bwe (?:went|drove|flew|spent|visited|stayed|travell?ed|walked|danced|sat|shared|lived|saw|met)\b/i;

/** Explicit cues in the owner's words that someone has died. */
const OWNER_LOSS_CUE =
  /\b(?:passed away|passed on|died|dead|death|dying|deceased|funeral|buried|burial|grave|graveside|cemetery|cremat(?:ed|ion)|widow(?:ed|er)?|hospice|grief|grieving|mourn(?:ing|ed)?|in loving memory|my late|our late|his late|her late|their late|lost (?:him|her|them|my (?:mom|mum|mother|dad|father|grandmother|grandfather|grandma|grandpa|nana|sister|brother|husband|wife|partner|son|daughter|friend|aunt|uncle|cousin)))\b/i;

/**
 * Condolences or wording that assumes someone has died. Rejected when the owner has not
 * mentioned death or loss; kept narrow so phrases like "the paint is gone" pass.
 */
const ASSUMED_LOSS = [
  /\bsorry (?:that )?(?:he's|he is|she's|she is|they're|they are) gone\b/i,
  /\bsorry (?:for|about) your loss\b/i,
  /\bcondolences\b/i,
  /\brest in peace\b|\bmay (?:he|she|they) rest\b/i,
  /\bpassed away\b|\bpassed on\b/i,
  /\b(?:since|after|when|before) (?:he|she|they) (?:passed|died)\b/i,
  /\b(?:he|she|they) (?:died|is dead|are dead|was deceased|is gone now|are gone now|is no longer (?:here|with us|alive)|are no longer (?:here|with us|alive))\b/i,
  /\bno longer with (?:us|you)\b/i,
  /\b(?:your|my|the) late (?:grandfather|grandmother|grandpa|grandma|father|mother|dad|mom|mum|husband|wife|partner|brother|sister|aunt|uncle|friend|son|daughter|cousin|relative)\b/i,
];

function readWords(sentence: string): Word[] {
  const text = sentence
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    // "1,200" is one number.
    .replace(/(\d),(?=\d{3}\b)/g, '$1');
  let end = 0;
  return Array.from(text.matchAll(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu), (match) => {
    const between = text.slice(end, match.index).trim();
    const isStart = end === 0 || /[.!?:;"\u201c\u201d(\u2013\u2014\u2026]$/.test(between);
    end = match.index + match[0].length;
    const key = match[0].toLowerCase().replace(/'s$/, '');
    return { raw: match[0], key, isStart, isPossessive: /'s$/i.test(match[0]) };
  });
}

/**
 * The number that starts at a word, and how many words it takes: "25" and "twenty-five" are
 * the same, and so are "1960" and "nineteen sixty". A single "one" is not a number.
 */
function readNumber(words: Word[], start: number): { value: string; length: number } | null {
  const first = words[start].key;
  if (/^\d/.test(first)) return { value: first.replace(/(?:st|nd|rd|th|s)$/, ''), length: 1 };
  let value = 0;
  let previous = Infinity;
  let end = start;
  for (; end < words.length; end += 1) {
    const { key } = words[end];
    const multiplier = MULTIPLIERS.get(key);
    if (multiplier) {
      value = (value || 1) * multiplier;
      previous = multiplier;
      continue;
    }
    const next = NUMBERS.get(key);
    if (!next) break;
    const isYear = end === start + 1 && previous >= 10 && previous <= 20 && next >= 10;
    if (isYear) value = value * 100 + next;
    // "twenty five", but not "three four".
    else if (next < previous && (previous >= 20 || end === start)) value += next;
    else break;
    previous = next;
  }
  const length = end - start;
  if (length === 0 || (length === 1 && first === 'one')) return null;
  return { value: String(value), length };
}

interface Known {
  words: Set<string>;
  numbers: Set<string>;
  relatives: Set<string>;
}

function readKnown(ownerText: string): Known {
  const words = new Set<string>();
  const numbers = new Set<string>();
  const ownerWords = readWords(ownerText);
  ownerWords.forEach(({ key }, i) => {
    words.add(key);
    words.add(stemWord(key));
    const number = readNumber(ownerWords, i);
    if (number) numbers.add(number.value);
  });
  const relatives = relationshipGroupsIn(ownerText);
  if (words.has('parents')) ['mom', 'dad'].forEach((r) => relatives.add(r));
  if (words.has('grandparents')) {
    ['grandmother', 'grandfather'].forEach((r) => relatives.add(r));
  }
  return { words, numbers, relatives };
}

const opensWithPlace = (rest: string) =>
  KNOWN_PLACES.find((place) => new RegExp(`^${place}\\b`).test(rest));

function findUnknownWords(text: string, known: Known, ignoredRelatives: Set<string>): Invention[] {
  const found: Invention[] = [];
  for (const sentence of splitSentences(text.replace(US_TWO, 'us'))) {
    const words = readWords(sentence);
    let numberEnd = 0;
    words.forEach((word, i) => {
      if (i < numberEnd) return;
      const number = readNumber(words, i);
      if (number) {
        numberEnd = i + number.length;
        const value = words.slice(i, numberEnd).map((w) => w.raw).join(' ');
        if (!known.numbers.has(number.value)) found.push({ kind: 'invented_number', value });
        return;
      }
      const relative = relationshipGroupForToken(word.key);
      if (relative || MORE_RELATIVES.has(word.key)) {
        const isKnown =
          known.words.has(word.key) ||
          (relative !== null && (known.relatives.has(relative) || ignoredRelatives.has(relative)));
        if (!isKnown) found.push({ kind: 'invented_relative', value: word.raw });
        return;
      }
      if (!/^\p{Lu}/u.test(word.raw) || IGNORED_CAPITALS.has(word.raw.toLowerCase())) return;
      if (known.words.has(word.key) || known.words.has(stemWord(word.key))) return;
      if (word.isStart) {
        const rest = words.slice(i, i + 3).map((w) => w.raw).join(' ');
        const looksLikeName =
          contentTokens(word.key).length > 0 &&
          !COMMON_OPENERS.test(word.key) &&
          (word.isPossessive || AFTER_A_NAME.has(words[i + 1]?.key ?? ''));
        if (!looksLikeName && !opensWithPlace(rest)) return;
      }
      found.push({ kind: 'invented_name', value: word.raw });
    });
  }
  return found;
}

/**
 * Inventions in something the object says. `known` is everything it may repeat: the
 * owner's messages and note, the object's name, and any photo details on offer.
 */
export function findInventionsInReply(reply: string, ownerText: string, known: string): Invention[] {
  const found: Invention[] = [];
  const ownerMentionedLoss = OWNER_LOSS_CUE.test(`${ownerText}\n${known}`);
  for (const sentence of splitSentences(reply.replace(/[\u2018\u2019\u02bc]/g, "'"))) {
    const claim = MEMORY_CLAIMS.map((pattern) => pattern.exec(sentence)?.[0]).find(Boolean);
    // "We went to the harbor" may repeat the owner. With anything new in it, it is a memory.
    const shared = allContentWordsPresent(sentence, ownerText) ? null : SHARED_PAST.exec(sentence);
    const value = claim ?? shared?.[0];
    if (value) found.push({ kind: 'memory_claim', value });
    if (!ownerMentionedLoss) {
      const loss = ASSUMED_LOSS.map((pattern) => pattern.exec(sentence)?.[0]).find(Boolean);
      if (loss) found.push({ kind: 'unmentioned_loss', value: loss });
    }
  }
  return [
    ...found,
    ...findUnknownWords(reply, readKnown(`${ownerText}\n${known}`), GREETING_RELATIVES),
  ];
}

/** Inventions in a story body. `known` is the object's name and the owner's note. */
export function findInventionsInStory(body: string, ownerText: string, known: string): Invention[] {
  return findUnknownWords(body, readKnown(`${ownerText}\n${known}`), new Set());
}

/** True when every meaningful word of a title comes from the owner or the object's name. */
export function isTitleFromOwner(title: string, ownerText: string, known: string): boolean {
  const source = `${ownerText}\n${known}`;
  return (
    // A title addressed to the object ("My dad gave you") reads as broken on a card.
    !/\b(?:you|your|yours|you['\u2019](?:re|ve|ll|d))\b/i.test(title) &&
    allContentWordsPresent(title, source) &&
    findUnknownWords(title.toLowerCase(), readKnown(source), new Set()).length === 0
  );
}

/** "$1,200" and "1200 dollars" read the same. */
const spellAmounts = (text: string) =>
  text.replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\$\s?(\d+(?:\.\d+)?)/g, '$1 dollars');

export interface UnlikeOwner {
  kind: 'unsupported_sentence' | 'changed_denial';
  /** The story sentence, for the correction sent to the model. Never log it. */
  value: string;
}

const DENIAL = /\b(?:not|never|no|nobody|none|nothing|neither|nor|cannot|without)\b|n't\b/i;
const denies = (text: string) => DENIAL.test(text.replace(/[\u2018\u2019\u02bc]/g, "'"));

/**
 * Story sentences that are too far from the owner's. Two crude rules, and no more: at least
 * half of a sentence's meaningful words must be the owner's, and it may not deny something
 * when the closest thing they said does not, or the reverse. A needless rejection does little
 * harm, because the owner's own sentences take the story's place.
 */
export function findSentencesUnlikeOwner(
  body: string,
  messages: ConversationMessage[],
  objectName: string
): UnlikeOwner[] {
  const statements = listOwnerStatements(messages);
  const ownerWords = new Set(
    contentTokens(spellAmounts([objectName, ...statements.map((s) => s.text)].join('\n')))
  );
  return splitStorySentences(body).flatMap(({ text }): UnlikeOwner[] => {
    const words = contentTokens(spellAmounts(text));
    if (words.filter((w) => ownerWords.has(w)).length * 2 < words.length) {
      return [{ kind: 'unsupported_sentence', value: text }];
    }
    const closest = closestStatement(text, statements, objectName);
    return closest && denies(text) !== denies(closest.statement.text)
      ? [{ kind: 'changed_denial', value: text }]
      : [];
  });
}
