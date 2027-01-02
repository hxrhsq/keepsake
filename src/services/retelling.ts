/**
 * Tells the owner's words about the object instead of to it, for cards that no AI wrote.
 * Nothing here adds a word the owner did not say, except the object's name.
 */
import { splitStorySentences } from './sentenceSplitter';

function isPluralObjectName(name: string): boolean {
  return /\b(boots|shoes|keys|glasses|earrings|gloves|jeans|scissors|binoculars|skates|records|letters|photos|postcards|tickets)\b/i.test(
    name.trim()
  );
}

const BELONGS_TO = /^.*['’]s\s+(?=\S)/;

/** Words that need no capital inside a sentence. Any other word may be a name, so it keeps its own. */
const COMMON_WORDS = new Set(
  ('old new little big small tiny vintage antique wooden silver gold golden brass red blue green black white brown ' +
    'pink yellow leather straw wool cotton handmade handwritten childhood favorite favourite first last lucky broken ' +
    'camera film jacket coat vinyl record watch wristwatch coffee tea mug cup postcard toy teddy bear letter ring ' +
    'necklace bracelet brooch locket book notebook diary guitar piano violin radio clock lamp chair box tin bag ' +
    'suitcase hat cap scarf dress shirt sweater tie boots shoes hiking sewing machine key keys photo photos letters ' +
    'postcards records glasses gloves knife pen pan pot bowl spoon plate quilt blanket pillow doll ball bicycle bike ' +
    'baseball glove ticket tickets concert map compass umbrella mirror frame vase candle apron cookbook recipe card')
    .split(' ')
);

const insideSentence = (name: string) =>
  name.replace(/\p{L}[\p{L}'’]*/gu, (word) => (COMMON_WORDS.has(word.toLowerCase()) ? word.toLowerCase() : word));

/** "The Old Camera", but "My old camera" and "Grandpa's watch" stay as the owner typed them. */
export function titleFor(name: string): string {
  const typed = name.trim();
  return /^(?:my|our|his|her|their|the|a|an)\s/i.test(typed) || BELONGS_TO.test(typed)
    ? typed.charAt(0).toUpperCase() + typed.slice(1)
    : `The ${typed}`;
}

/** True for "The Old Camera" and "Old Camera": showing both would say the same thing twice. */
export function isOnlyObjectName(title: string, objectName: string): boolean {
  const plain = (text: string) => text.trim().replace(/^the\s+/i, '').toLowerCase();
  return plain(title) === plain(objectName);
}

export function withIndefiniteArticle(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'an old keepsake';
  if (/^(a|an|the|my|our)\s+/i.test(cleaned)) {
    return insideSentence(cleaned.charAt(0).toLowerCase() + cleaned.slice(1));
  }
  // "Grandfather's Wristwatch" already says whose it is.
  if (BELONGS_TO.test(cleaned)) return cleaned;
  const lower = insideSentence(cleaned);
  if (isPluralObjectName(cleaned)) return lower;
  const article = /^[aeiou]/i.test(lower) ? 'an' : 'a';
  return `${article} ${lower}`;
}

function toObjectNounPhrase(name: string, firstMention: boolean): string {
  const cleaned = name.trim();
  const plural = isPluralObjectName(cleaned);
  if (!firstMention) {
    return plural ? 'them' : 'it';
  }
  const stripped = cleaned.replace(BELONGS_TO, '').replace(/^(a|an|the|my|our)\s+/i, '');
  return `${plural ? 'these' : 'this'} ${insideSentence(stripped)}`;
}

function toSubjectNounPhrase(name: string, firstMention: boolean): string {
  const cleaned = name.trim();
  const plural = isPluralObjectName(cleaned);
  return firstMention ? toObjectNounPhrase(name, true) : plural ? 'they' : 'it';
}

function toPossessivePhrase(name: string, firstMention: boolean): string {
  if (!firstMention) return isPluralObjectName(name) ? 'their' : 'its';
  const phrase = toObjectNounPhrase(name, true);
  return phrase.endsWith('s') ? `${phrase}'` : `${phrase}'s`;
}

/** "You" in these means people in general, not the object. */
const GENERIC_YOU =
  /\b(?:you\s+(?:never\s+know|know(?:\s+how|\s+what)?|can't\s+always|don't\s+always|think|feel|realize|learn|forget|grow\s+up|get\s+older)|when\s+you(?:'re|\s+are|\s+were)\s+(?:young|little|a\s+kid|older|growing\s+up)|if\s+you\s+ask\s+me|thank\s+you|(?:stay|stays|stayed|stick|sticks|stuck|happens|happened|come\s+back|comes\s+back|came\s+back)\s+(?:with|to)\s+you)\b/gi;

/** After these, "you" may be someone the owner quotes: "He said you should keep this". */
const REPORTED_YOU =
  /\b(?:say|says|said|tell|tells|told|ask|asks|asked|promised|swore|joked|warned|wrote(?!\s+you\b)|shouted|yelled|whispered)\b.*\byou/i;

const VERBS_BEFORE_YOU =
  'gave|give|given|giving|took|take|taken|taking|wore|wear|worn|wearing|found|find|finding|bought|buy|kept|keep|keeping|carried|carry|carrying|used|use|using|played|play|read|reading|held|hold|holding|packed|pack|picked|got|inherited|brought|bring|hung|put|left|leave|sent|wrote|received|liked|loved|love|hated|hate|wanted|want|needed|need|missed|miss|treasured|cherished|saw|see|seen|noticed|spotted|chose|won|borrowed|lent|stole|rescued|saved|lost|dropped|broke|fixed|repaired|mended|stitched|sewed|patched|cleaned|washed|polished|painted|opened|wound|touched|hugged|dragged|hauled|moved|stored|hid|threw|tossed|handed|passed|showed|shared|framed|mailed|sold|dug|pulled|have|had';
const WORDS_BEFORE_YOU =
  `${VERBS_BEFORE_YOU}|with|without|about|around|behind|beside|(?:look|looks|looked|looking|stared|glanced)\\s+at|(?:care|photos?|pictures?|sight|smell|sound|weight|fond|proud)\\s+of`;
/** "It made you feel safe" and "it gave you a chill" are not about the object, so what follows counts. */
const WORDS_AFTER_YOU =
  'to|on|in|at|from|into|onto|out|off|up|down|away|back|home|around|with|without|by|for|through|over|under|behind|beside|near|every|each|all|again|anyway|always|once|twice|when|while|until|till|after|before|because|since|and|but|or|so|as|everywhere|here|there|today|now|then|instead|too|together|one|last|next|this|that|those|most|during';
const YOU_AS_OBJECT = new RegExp(
  `\\b(${WORDS_BEFORE_YOU})\\s+you\\b(?=\\s+(?:${WORDS_AFTER_YOU})\\b|\\s*(?:[^\\w\\s'\u2019]|$))`,
  'gi'
);
const HAD_YOU_FIXED = /\bhad\s+you\s+(fixed|repaired|restored|cleaned|framed|engraved)\b/gi;
/** "You sit in my kitchen", but not "you sit in traffic", which means people in general. */
const YOU_LIVE =
  /\byou\s+((?:still|always)\s+)?(live|sit|hang|stay|belong)(?=\s+(?:on|in|at|by|next\s+to|under|near|behind|beside|above|to)\b[^,;]*\b(?:my|our)\b)/gi;
const PAID_FOR_YOU = /\b((?:paid|traded|swapped|looked|looking|searched|waited|saved\s+up)\b[^,.;!?]*?\sfor)\s+you\b/gi;

/**
 * Turns one sentence the owner said to the object into one about it: "I wore you to school"
 * becomes "I wore this leather jacket to school". Every rewrite comes from a closed list. If any
 * "you" is left that may mean the object, the sentence stays exactly as the owner said it.
 */
function rewriteSentence(
  sentence: string,
  objectName: string,
  state: { mentionedObjectAlready: boolean }
): string {
  // Direct quotes stay untouched. The private-use marks below set generic phrases aside.
  const segments = sentence.split(/("[^"]*"|“[^”]*”)/g);
  const isQuote = (_: string, i: number) => i % 2 === 1;
  const unquoted = segments.filter((s, i) => !isQuote(s, i)).join(' ');
  const wasMentioned = state.mentionedObjectAlready;
  state.mentionedObjectAlready = false;
  if (!/\byou/i.test(unquoted.replace(GENERIC_YOU, '')) || REPORTED_YOU.test(unquoted)) return sentence;

  const plural = isPluralObjectName(objectName);
  // "It" must be clear: only right after the object was named, and not beside another "it".
  const hasOwnIt = plural ? /\b(?:they|them|their)\b/i.test(unquoted) : /\bits?\b/i.test(unquoted);
  // Each place gets a mark first and its words last, in reading order, so the name comes before "it".
  const places: Array<(name: string, firstMention: boolean) => string> = [];
  const refer = (phrase: (typeof places)[number]) => `\uE002${places.push(phrase) - 1}\uE002`;

  const rewritten = segments.map((segment, i) => {
    if (isQuote(segment, i)) return segment;
    const generic: string[] = [];
    return segment
      .replace(GENERIC_YOU, (match) => `\uE000${generic.push(match) - 1}\uE000`)
      .replace(PAID_FOR_YOU, (_m, before: string) => `${before} ${refer(toObjectNounPhrase)}`)
      .replace(HAD_YOU_FIXED, (_m, verb: string) => `had ${refer(toObjectNounPhrase)} ${verb}`)
      .replace(YOU_AS_OBJECT, (_m, before: string) => `${before} ${refer(toObjectNounPhrase)}`)
      .replace(
        YOU_LIVE,
        (_m, adverb: string | undefined, verb: string) =>
          `${refer(toSubjectNounPhrase)} ${adverb ?? ''}${verb}${plural ? '' : 's'}`
      )
      .replace(/\byou(?:['’]ve|\s+have)\s+been\b/gi, () => `${refer(toSubjectNounPhrase)} ${plural ? 'have' : 'has'} been`)
      .replace(/\byou\s+were\b/gi, () => `${refer(toSubjectNounPhrase)} ${plural ? 'were' : 'was'}`)
      .replace(
        /\byou(?:['’]re|\s+are)\s+(still|always|sitting|resting|on|in|my|a|an|the|part)\b/gi,
        (_m, next: string) => `${refer(toSubjectNounPhrase)} ${plural ? 'are' : 'is'} ${next}`
      )
      .replace(
        /\byou\s+(sat|stayed|survived|belonged|came|ended\s+up|lived|hung|remained|became|fit|worked|stopped|ticked|played|traveled|travelled|smelled|looked|broke|arrived)\b/gi,
        (_m, verb: string) => `${refer(toSubjectNounPhrase)} ${verb}`
      )
      .replace(
        /\byour\s+(strap|lens|shutter|leather|collar|sleeves?|lining|dial|face|band|hands|handle|rim|glaze|corners|postmark|stamp|ink|creases|pages|paper|cover|grooves|sound|fur|ears|stitching|weight|story|history|place)\b/gi,
        (_m, noun: string) => `${refer(toPossessivePhrase)} ${noun}`
      )
      .replace(/\uE000(\d+)\uE000/g, (_m, index: string) => `\uE001${generic[Number(index)]}\uE001`);
  });

  const isLeftOver = rewritten.some(
    (segment, i) => !isQuote(segment, i) && /\byou/i.test(segment.replace(/\uE001[^\uE001]*\uE001/g, ''))
  );
  if (isLeftOver) return sentence;
  let isNamed = wasMentioned;
  const result = rewritten
    .join('')
    .replaceAll('\uE001', '')
    .replace(/\uE002(\d+)\uE002/g, (_m, index: string) => {
      const words = places[Number(index)](objectName, !isNamed || hasOwnIt);
      isNamed = true;
      return words;
    });
  state.mentionedObjectAlready = isNamed;
  return result;
}

/**
 * The owner's words, told about the object instead of to it. Beyond the rewrites above it only
 * drops a "Yes," at the start of a sentence that goes on, and fixes capital letters and missing full stops.
 *
 * Call it once per answer. Each answer names the object again, because "it" could mean
 * something else by then.
 */
export function retellForObject(rawText: string, objectName: string): string {
  const state = { mentionedObjectAlready: false };
  const text = rawText
    .trim()
    .replace(/^(?:yes|yeah|yep|well|hmm|uh|oh),\s+(?=[A-Za-z])/i, '');
  let previous = '';
  return splitStorySentences(text)
    .map((span) => {
      let sentence = rewriteSentence(span.text.replace(/\s+/g, ' '), objectName, state);
      // After "..." a small letter may continue the same thought.
      if (!/(?:\.{2,}|…)$/.test(previous)) {
        sentence = sentence.replace(/^["“'‘(]*\p{Ll}[\p{Ll}'’]*(?![\p{L}\p{N}])/u, (word) =>
          word.replace(/\p{Ll}/u, (letter) => letter.toUpperCase())
        );
      }
      if (/[\p{L}\p{N})]$/u.test(sentence) || /[^.!?…]["”]$/.test(sentence)) sentence += '.';
      previous = sentence;
      return sentence;
    })
    .join(' ');
}
