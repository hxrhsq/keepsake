import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  EngineActionResult,
  KeepsakeObject,
  KeepsakeStory,
  ObjectArchetype,
  StoryEngineProvider,
  StructuredConversationResponse,
  UserCorrection,
} from '../types/keepsake';
import {
  buildConversationMemoryState,
  extractConfirmedMemoryRecord,
  extractPlacesFromText,
} from './memoryExtractor';
import { hasHedge, splitSentences, textContainsPhrase } from './evidence';
import { splitStorySentences } from './sentenceSplitter';
import { verifyStoryAgainstRecord } from './storyVerifier';

const LOSS_CONTEXT_REGEX = /\b(passed away|passed on|died|funeral|lost (?:him|her|them)|my late|since (?:he|she|they) (?:died|passed))\b/i;

// These lines are fixed and nothing has looked at the object, so they must not describe
// its condition, where it is kept, or what it has been through.
const OPENING_LINES: Record<ObjectArchetype, (obj: KeepsakeObject) => string> = {
  camera: () =>
    `Hello. I'm the camera, so I'm more used to looking than talking.\n\nWas I bought new, handed down, or found secondhand?`,
  jacket: () =>
    `Hello. I'm better at being worn than being interviewed, so let's keep this easy.\n\nWhere did you pick me up—thrift rack, hand-me-down, or bought new?`,
  mug: () =>
    `Hello. I'm the mug. I'm good company for a slow conversation.\n\nHow did I end up with you—a gift, a souvenir, or something you picked up yourself?`,
  vinyl: () =>
    `Hello. I'm a record, so I usually let the music do the talking.\n\nWas I bought new, borrowed and never returned, or dug out of a used bin?`,
  watch: () =>
    `Hello. I'm a watch, so I'm used to being glanced at. This is a nice change.\n\nDid I start out as yours, or belong to someone else first?`,
  postcard: () =>
    `Hello. I'm a postcard, so I'll be brief.\n\nDid someone mail me to you, or did you pick me up yourself?`,
  toy: () =>
    `Hello. I don't know my own story, so I was hoping you'd tell it.\n\nWhat's the earliest thing you actually remember about how I ended up with you?`,
  letter: () =>
    `Hello. My words were written by someone else. I'd like to hear yours.\n\nDid someone mail me to you, or hand me over in person?`,
  custom: (obj) =>
    `Most people would walk right past ${withIndefiniteArticle(
      obj.name
    )} on a shelf, yet you've kept me around.\n\nWas I a gift, a secondhand find, or something you picked up yourself?`,
};

function isPluralObjectName(name: string): boolean {
  return /\b(boots|shoes|keys|glasses|earrings|gloves|jeans|scissors|binoculars|skates|records|letters|photos|postcards|tickets)\b/i.test(
    name.trim()
  );
}

const BELONGS_TO = /^.*['’]s\s+(?=\S)/;

export function withIndefiniteArticle(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'an old keepsake';
  if (/^(a|an|the|my|our)\s+/i.test(cleaned)) {
    return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
  }
  // "Grandfather's Wristwatch" already says whose it is.
  if (BELONGS_TO.test(cleaned)) return cleaned;
  const lower = cleaned.toLowerCase();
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
  const stripped = cleaned.replace(BELONGS_TO, '').replace(/^(a|an|the|my|our)\s+/i, '').toLowerCase();
  return plural ? `these ${stripped}` : `this ${stripped}`;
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

function toSecondPersonReference(personLabel: string): string {
  const trimmed = personLabel.trim();
  if (/^my\s+/i.test(trimmed)) {
    return `your ${trimmed.slice(3)}`;
  }
  return trimmed;
}

function archetypeSensoryQuestion(archetype: ObjectArchetype): string {
  switch (archetype) {
    case 'camera':
      return 'Is there one photograph—or even a moment you never actually snapped—that you still picture clearly?';
    case 'jacket':
      return 'Was there a particular night, cold walk, or season where wearing me felt almost like armor?';
    case 'vinyl':
      return 'Is there a specific song or evening where you can still remember the exact room around us?';
    case 'watch':
      return 'When you look at my dial now, whose pace of life or daily habit does it remind you of?';
    case 'mug':
      return 'What did a quiet morning with me usually look like back then?';
    case 'postcard':
      return 'What was life looking like on your side when those few handwritten lines showed up?';
    case 'toy':
      return 'Where did I usually sit in your room back then, and why do you think I survived every move since?';
    case 'letter':
      return 'Do you remember where you were sitting the first time you unfolded me and read what was inside?';
    default:
      return 'Is there one small, ordinary detail from that time that still sticks with you?';
  }
}

function hasAskedSimilarQuestion(questionsAsked: string[], candidateFragment: string): boolean {
  const needle = candidateFragment.toLowerCase();
  return questionsAsked.some((q) => q.toLowerCase().includes(needle));
}

function buildContextAwareReply(
  object: KeepsakeObject,
  messages: ConversationMessage[],
  memoryState: ConversationMemoryState
): StructuredConversationResponse {
  const userMessages = messages.filter((m) => m.sender === 'person');
  const turnCount = userMessages.length;
  const latestMsg = userMessages[turnCount - 1];
  const latestText = latestMsg?.text.trim() || '';
  const lower = latestText.toLowerCase();

  const asked = memoryState.questionsAlreadyAsked;
  const answeredTopics = new Set(memoryState.topicsAnswered);

  let reply = '';

  // Once a loss has been shared, later questions stay gentle and never pivot to logistics.
  const lossContext = userMessages.some((m) => LOSS_CONTEXT_REGEX.test(m.text));

  // A hedged detail ("I think Portland, maybe 2015, not sure") is acknowledged as uncertain.
  const hedgedDetail = (() => {
    if (!hasHedge(latestText)) return '';
    const place = extractPlacesFromText(latestText)[0];
    if (place) return place;
    const year = latestText.match(/\b(?:19|20)\d{2}\b/);
    return year ? year[0] : '';
  })();

  // 1. Acknowledge explicit user corrections immediately and respectfully
  const latestCorrection = memoryState.userCorrections.find(
    (c) => latestMsg && c.sourceMessageId === latestMsg.id
  );
  if (latestCorrection) {
    const correctedRef = toSecondPersonReference(latestCorrection.correctedValue);
    const newPerson = memoryState.latestMentionedPeople.find(
      (p) => p.toLowerCase() !== latestCorrection.correctedValue.toLowerCase()
    );
    const giverNote =
      newPerson && /\b(gave|gift|gifted|bought me|handed me|passed down|left me)\b/.test(lower)
        ? ` And it came from ${toSecondPersonReference(newPerson)}—good to know.`
        : '';
    if (!answeredTopics.has('moments') && !hasAskedSimilarQuestion(asked, 'detail from that time')) {
      reply = `Got it—${correctedRef}, thank you for setting that straight.${giverNote}\n\nIs there a small detail from that time that still feels clear?`;
    } else if (!answeredTopics.has('present_day') && !hasAskedSimilarQuestion(asked, 'keep me these days')) {
      reply = `Thank you for correcting me—I'll remember it was ${correctedRef}.\n\nWhere do you usually keep me these days?`;
    } else {
      reply = `Noted—${correctedRef}. I'd rather get the facts right than guess.\n\nIs there anything else you want to add or clarify before we shape your story?`;
    }
  } else if (hedgedDetail && !hasAskedSimilarQuestion(asked, 'feel sure of')) {
    reply = `${hedgedDetail}, possibly—half-remembered is still worth keeping, and I won't treat it as certain.\n\nIs there anything about that time you do feel sure of?`;
  } else if (memoryState.latestTone === 'bittersweet') {
    if (/\b(passed away|died|late|funeral|miss)\b/.test(lower)) {
      const personRef = memoryState.latestMentionedPeople[0]
        ? toSecondPersonReference(memoryState.latestMentionedPeople[0])
        : memoryState.entitiesConfirmed.people[0]
          ? toSecondPersonReference(memoryState.entitiesConfirmed.people[0].value)
          : 'them';
      if (!hasAskedSimilarQuestion(asked, 'everyday habit')) {
        reply = `I'm glad you held onto me after that.\n\nWhen you pick me up, is there an everyday habit of ${personRef}'s that still comes to mind first?`;
      } else {
        reply = `It's usually the small routines that stick.\n\nWhere do you keep me now—out where you see me every day, or tucked away in a drawer?`;
      }
    } else if (/\b(ex\b|broke up|breakup|divorce|estranged|never spoke|left)\b/.test(lower)) {
      const placeNote = memoryState.latestMentionedPlaces[0]
        ? ` after ${memoryState.latestMentionedPlaces[0]}`
        : '';
      if (!hasAskedSimilarQuestion(asked, 'feel complicated')) {
        reply = `Not everything on a shelf comes with a neat backstory—sometimes an object just stays behind${placeNote}.\n\nDoes having me around still feel complicated, or am I mostly just yours now?`;
      } else {
        reply = `Complicated history is still real history.\n\nWhat made you keep me instead of passing me on?`;
      }
    } else {
      reply = `Memories don't have to be tidy to be worth recording.\n\nIs there one concrete detail from that time you want to make sure stays on the card?`;
    }
  } else if (!memoryState.latestUserAnsweredSubstantively || memoryState.latestTone === 'hesitant') {
    // Respect "I don't remember" without repeating the same question or falsely closing the topic
    if (!answeredTopics.has('present_day') && !hasAskedSimilarQuestion(asked, 'keep me these days')) {
      reply = `No need to force it—some details fade, and I won't guess at them.\n\nLet's try something simpler: where do you usually keep me these days?`;
    } else if (!answeredTopics.has('meaning') && !hasAskedSimilarQuestion(asked, 'held onto me')) {
      reply = `Half-remembered is still fine.\n\nWhat made you keep me around instead of donating or tossing me?`;
    } else {
      reply = `That's completely fine—not everything has a neat origin.\n\nIs there a rough era or a single place you associate with me?`;
    }
  } else if (
    memoryState.latestMentionedPeople.length > 0 &&
    /\b(gave|gift|gifted|bought me|handed me|passed down|left me|belonged to)\b/.test(lower) &&
    !hasAskedSimilarQuestion(asked, 'particular reason for choosing')
  ) {
    const personEcho = toSecondPersonReference(memoryState.latestMentionedPeople[0]);
    const capEcho = personEcho.charAt(0).toUpperCase() + personEcho.slice(1);
    reply = `${capEcho}—good to know where I started.\n\nWas it a practical gift, or did they have a particular reason for choosing me?`;
  } else if (
    /\b(said i should|told me to|wanted me to|so i could|document|adventures|remember|start my own)\b/.test(
      lower
    ) &&
    !answeredTopics.has('places') &&
    !hasAskedSimilarQuestion(asked, 'any adventures back then')
  ) {
    reply = `That's a clear reason to hand me over.\n\nDid you actually take me on any adventures back then?`;
  } else if (memoryState.latestMentionedPlaces.length > 0 && !hasAskedSimilarQuestion(asked, 'one moment from')) {
    const place = memoryState.latestMentionedPlaces[0];
    const companion =
      memoryState.latestMentionedPeople.length > 0
        ? ` with ${toSecondPersonReference(memoryState.latestMentionedPeople[0])}`
        : '';
    const isTravel =
      /\b(trip|road trip|drove|flew|train|summer|traveled|travelled|visited|across)\b/.test(lower);
    if (isTravel) {
      reply = `${place}${companion}—that's a real trip.\n\nIs there one stop or moment from that trip that still stands out?`;
    } else {
      reply = `${place}${companion}—noted.\n\nIs there one specific moment there that still stands out when you think back?`;
    }
  } else if (
    memoryState.latestTone === 'funny_ordinary' &&
    !hasAskedSimilarQuestion(asked, 'stick around this long')
  ) {
    const placeMention = memoryState.latestMentionedPlaces[0]
      ? ` in ${memoryState.latestMentionedPlaces[0]}`
      : '';
    if (/\b(garage sale|thrift|flea market|dollars|bucks|cheap|found)\b/.test(lower)) {
      reply = `A secondhand find${placeMention}—those tend to outlast the expensive stuff.\n\nDid you expect me to stick around this long when you brought me home?`;
    } else {
      reply = `That's a detail worth keeping on the card.\n\nWhere do I live in your home now?`;
    }
  } else if (
    memoryState.latestMentionedPeople.length > 0 &&
    !hasAskedSimilarQuestion(asked, 'scene that comes back clearest')
  ) {
    const personRef = toSecondPersonReference(memoryState.latestMentionedPeople[0]);
    reply = `Got it—${personRef} is part of how I got here.\n\nWhen you think back to that time, what's the scene that comes back clearest?`;
  } else if (
    lossContext &&
    !answeredTopics.has('present_day') &&
    !hasAskedSimilarQuestion(asked, 'keep me now')
  ) {
    reply = `Got it—I'll record that just as you said it.\n\nWhere do you keep me now—somewhere you see me every day, or tucked away?`;
  } else if (
    lossContext &&
    !answeredTopics.has('meaning') &&
    !hasAskedSimilarQuestion(asked, 'mean to you now')
  ) {
    reply = `I've noted that down verbatim.\n\nIs there anything else you want on the card, or are we ready to compile it?`;
  } else if (!lossContext && !answeredTopics.has('places') && !hasAskedSimilarQuestion(asked, 'where were you living')) {
    reply = `That gives me some context.\n\nWhere were you living—or heading—around that time?`;
  } else if (!answeredTopics.has('moments') && !hasAskedSimilarQuestion(asked, archetypeSensoryQuestion(object.archetype).slice(0, 22))) {
    reply = `Noted.\n\n${archetypeSensoryQuestion(object.archetype)}`;
  } else if (!answeredTopics.has('present_day') && !hasAskedSimilarQuestion(asked, 'keep me these days')) {
    reply = `Where do you keep me these days—out on a shelf, or packed away in a drawer?`;
  } else if (turnCount >= 4 && !hasAskedSimilarQuestion(asked, 'one last detail')) {
    reply = `We have enough solid details for your card whenever you're ready.\n\nIs there one last detail you want included before we compile it?`;
  } else {
    reply = `I've got that down too.\n\nAnything else you want on the record, or ready to compile your card?`;
  }

  return {
    reply,
    detected_entities: {
      people: memoryState.entitiesConfirmed.people.map((f) => f.value),
      places: memoryState.entitiesConfirmed.places.map((f) => f.value),
      events: memoryState.entitiesConfirmed.events.map((f) => f.value),
    },
    emotional_tone: memoryState.latestTone,
    suggested_follow_up: reply.includes('?'),
  };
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
 * drops a "Yes," at the start, and fixes capital letters and missing full stops.
 * `state` says whether the sentence just before this text named the object.
 */
export function transformStatementPreservingMeaning(
  rawText: string,
  objectName: string,
  state: { mentionedObjectAlready: boolean }
): string {
  const text = rawText
    .trim()
    .replace(/^(?:yes|yeah|yep|no|nope|well|hmm|uh|oh|honestly|actually)[,.!]\s+(?=[A-Za-z])/i, '');
  let previous = '';
  return splitStorySentences(text, { casualPunctuation: true })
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
function applyCorrectionsToNarrativeText(
  statement: string,
  corrections: UserCorrection[]
): string {
  let result = statement;
  for (const corr of corrections) {
    if (!corr.replacedValue) continue;
    const escaped = corr.replacedValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'gi');
    if (regex.test(result)) {
      const replacement = corr.correctedValue.replace(/^My\b/, 'my');
      result = result.replace(regex, replacement);
    }
  }
  return result;
}

/**
 * Removes only the meta-correction sentences ("Actually, Seattle not Portland.")
 * from a message while keeping any new facts in the same message
 * ("My roommate Jess gave it to me.").
 */
function stripCorrectionSentences(
  text: string,
  corrections: UserCorrection[],
  messageId: string
): string {
  const corrForMsg = corrections.filter((c) => c.sourceMessageId === messageId && c.replacedValue);
  if (corrForMsg.length === 0) return text;
  const kept = splitSentences(text).filter((sentence) => {
    const isCorrection = corrForMsg.some(
      (c) =>
        /\bnot\b/i.test(sentence) &&
        (textContainsPhrase(sentence, c.replacedValue as string) ||
          textContainsPhrase(sentence, (c.replacedValue as string).replace(/^my\s+/i, '')))
    );
    return !isCorrection;
  });
  return kept.join('\n').trim();
}

function buildGroundedTitle(
  object: KeepsakeObject,
  record: ConfirmedMemoryRecord
): string {
  const cleanObject = object.name.trim().replace(/^(a|an|the)\s+/i, '');
  const titledObject = cleanObject
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

  if (record.confirmedLocations.length > 0) {
    const primaryPlace = record.confirmedLocations[0].value;
    if (/^(my|our|a)\s+/i.test(primaryPlace)) {
      const titledPlace = primaryPlace
        .replace(/^(my|our|a)\s+/i, '')
        .split(/\s+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      return `The ${titledObject} & the ${titledPlace}`;
    }
    return `The ${titledObject} & ${primaryPlace}`;
  }

  if (record.confirmedPeople.length > 0) {
    const person = record.confirmedPeople[0].value;
    if (/^my\s+/i.test(person)) {
      const rel = person
        .slice(3)
        .split(/\s+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      return `The ${titledObject} & My ${rel}`;
    }
    return `The ${titledObject} & ${person}`;
  }

  return `A Memory of the ${titledObject}`;
}

export function synthesizeGroundedStoryFromRecord(
  object: KeepsakeObject,
  messages: ConversationMessage[],
  record: ConfirmedMemoryRecord,
  mode: 'contextual-simulation' | 'fallback-simulation'
): Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'> {
  const cleanedTurns: string[] = [];

  for (const stmt of record.directStatements) {
    // Drop meta-correction sentences (already applied to earlier statements) but keep new facts
    const factualText =
      record.directStatements.length > 1
        ? stripCorrectionSentences(stmt.text, record.userCorrections, stmt.messageId)
        : stmt.text;
    if (!factualText) continue;

    const withCorrections = applyCorrectionsToNarrativeText(
      factualText,
      record.userCorrections
    );
    const transformed = transformStatementPreservingMeaning(
      withCorrections,
      object.name,
      // Each answer names the object again, because "it" could mean something else by then.
      { mentionedObjectAlready: false }
    );
    if (transformed) {
      cleanedTurns.push(transformed);
    }
  }

  const paragraphs: string[] = [];
  let buffer: string[] = [];

  for (const turn of cleanedTurns) {
    buffer.push(turn);
    if (buffer.length >= 2 || buffer.join(' ').length > 140) {
      paragraphs.push(buffer.join(' '));
      buffer = [];
    }
  }
  if (buffer.length > 0) {
    paragraphs.push(buffer.join(' '));
  }

  const body =
    paragraphs.length > 0
      ? paragraphs.join('\n\n')
      : `No confirmed memories were recorded for ${withIndefiniteArticle(object.name)} yet.`;

  const title = buildGroundedTitle(object, record);
  // No introduction: any line here would be a phrase the owner never said.
  const introduction = '';
  const verification = verifyStoryAgainstRecord({ title, introduction, body }, record, object.name, {
    extraUserText: object.userDescription,
  });

  return {
    objectId: object.id,
    objectName: object.name,
    imageUrl: object.imageUrl,
    title,
    introduction,
    body,
    verification,
    people: record.confirmedPeople.map((f) => f.value),
    places: record.confirmedLocations.map((f) => f.value),
    conversation: messages,
    engineMode: mode,
    memoryRecord: record,
  };
}

export class ContextualSimulatedEngine implements StoryEngineProvider {
  readonly configuredMode = 'contextual-simulation' as const;
  readonly providerLabel = 'Local Simulation Mode';
  private readonly simulatedDelayMs: number;

  constructor(simulatedDelayMs = 450) {
    this.simulatedDelayMs = simulatedDelayMs;
  }

  private async pause(): Promise<void> {
    if (this.simulatedDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.simulatedDelayMs));
    }
  }

  async getOpeningGreeting(
    object: KeepsakeObject
  ): Promise<EngineActionResult<StructuredConversationResponse>> {
    const builder = OPENING_LINES[object.archetype] || OPENING_LINES.custom;
    const reply = builder(object);
    return {
      data: {
        reply,
        detected_entities: { people: [], places: [], events: [] },
        emotional_tone: 'warm',
        suggested_follow_up: true,
      },
      activeMode: 'contextual-simulation',
    };
  }

  async generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState?: ConversationMemoryState;
  }): Promise<EngineActionResult<StructuredConversationResponse>> {
    await this.pause();
    const memoryState =
      params.memoryState ?? buildConversationMemoryState(params.messages);
    const structured = buildContextAwareReply(
      params.object,
      params.messages,
      memoryState
    );
    return {
      data: structured,
      activeMode: 'contextual-simulation',
    };
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
    if (params.existingStory?.hasManualEdits && !params.allowOverwriteManualEdits) {
      const { id: _id, createdAt: _c, updatedAt: _u, ...preserved } = params.existingStory;
      return {
        data: {
          ...preserved,
          conversation: params.messages,
        },
        activeMode: 'contextual-simulation',
      };
    }

    await this.pause();
    const record = extractConfirmedMemoryRecord(params.messages);
    const story = synthesizeGroundedStoryFromRecord(
      params.object,
      params.messages,
      record,
      'contextual-simulation'
    );
    return {
      data: story,
      activeMode: 'contextual-simulation',
    };
  }
}
