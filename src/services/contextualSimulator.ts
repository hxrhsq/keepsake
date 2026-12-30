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
import { verifyStoryAgainstRecord } from './storyVerifier';

const LOSS_CONTEXT_REGEX = /\b(passed away|passed on|died|funeral|lost (?:him|her|them)|my late|since (?:he|she|they) (?:died|passed))\b/i;

const OPENING_LINES: Record<ObjectArchetype, (obj: KeepsakeObject) => string> = {
  camera: () =>
    `Well, look who's finally taking me out of the drawer.\n\nMy strap's stiff from sitting in the dark, and the shutter hasn't clicked in a while.\n\nWas I bought new, handed down, or found secondhand?`,
  jacket: () =>
    `My elbows are creased and the collar's worn thin, so I've clearly put in some miles.\n\nWhere did you pick me up—thrift rack, hand-me-down, or bought new?`,
  mug: () =>
    `Morning. Same stoneware mug, same routine.\n\nHow did I end up in your cupboard—a gift, a souvenir, or something you picked up yourself?`,
  vinyl: () =>
    `Careful with the sleeve—my corners are splitting a bit, though the grooves still play fine.\n\nWas I bought new, borrowed and never returned, or dug out of a used bin?`,
  watch: () =>
    `Still keeping time, more or less—even with a few fine scratches across the crystal.\n\nDid I start out as yours, or belong to someone else first?`,
  postcard: () =>
    `My corners are soft and the postmark has faded, though the ink held up.\n\nDid someone mail me to you, or did you pick me up yourself?`,
  toy: () =>
    `I've survived closet clean-outs and at least a couple of moving boxes.\n\nWhat's the earliest thing you actually remember about how I ended up with you?`,
  letter: () =>
    `I've been folded along the same three creases for a long time.\n\nDid someone mail me to you, or hand me over in person?`,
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

function withIndefiniteArticle(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'an old keepsake';
  if (/^(a|an|the|my|our)\s+/i.test(cleaned)) {
    return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
  }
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
  const stripped = cleaned.replace(/^(a|an|the|my|our)\s+/i, '').toLowerCase();
  return plural ? `these ${stripped}` : `this ${stripped}`;
}

function toSubjectNounPhrase(name: string, firstMention: boolean): string {
  const cleaned = name.trim();
  const plural = isPluralObjectName(cleaned);
  if (!firstMention) {
    return plural ? 'they' : 'it';
  }
  const stripped = cleaned.replace(/^(a|an|the|my|our)\s+/i, '').toLowerCase();
  return plural ? `these ${stripped}` : `this ${stripped}`;
}

function toPossessivePhrase(name: string): string {
  return isPluralObjectName(name) ? 'their' : 'its';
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

/**
 * Meaning-preserving perspective transformation for Stage B local story generation.
 * - Preserves quoted dialogue verbatim ("He told me, 'You should keep this.'").
 * - Preserves generic/idiomatic "you" ("you never know", "when you're young", "you know").
 * - Only converts object-addressed references ("gave you to me", "took you to", "your strap")
 *   into natural third-person references ("this old camera" / "it" / "its").
 */
export function transformStatementPreservingMeaning(
  rawText: string,
  objectName: string,
  state: { mentionedObjectAlready: boolean }
): string {
  const trimmed = rawText.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';

  // Split by double-quoted or smart-quoted segments so direct quotes remain 100% untouched
  const segments = trimmed.split(/("[^"]*"|“[^”]*”)/g);

  const transformSegment = (seg: string, isFirstSegment: boolean): string => {
    if (
      (seg.startsWith('"') && seg.endsWith('"')) ||
      (seg.startsWith('“') && seg.endsWith('”'))
    ) {
      return seg;
    }

    let out = seg;
    if (isFirstSegment) {
      out = out.replace(
        /^(?:yes|yeah|yep|no|nope|well|hmm|uh|oh|honestly|actually)[,.!]\s+(?=[A-Za-z])/i,
        ''
      );
    }

    const plural = isPluralObjectName(objectName);
    const getSubject = () => {
      const phrase = toSubjectNounPhrase(objectName, !state.mentionedObjectAlready);
      state.mentionedObjectAlready = true;
      return phrase;
    };
    const getObject = () => {
      const phrase = toObjectNounPhrase(objectName, !state.mentionedObjectAlready);
      state.mentionedObjectAlready = true;
      return phrase;
    };

    // Protect idiomatic / generic "you" expressions temporarily with placeholders
    const protectedPhrases: string[] = [];
    const protect = (match: string) => {
      const idx = protectedPhrases.length;
      protectedPhrases.push(match);
      return `__KEEP_EXPR_${idx}__`;
    };

    out = out.replace(
      /\b(?:you\s+(?:never\s+know|know(?:\s+how|\s+what)?|can't\s+always|don't\s+always|think|feel|realize|learn|forget|grow\s+up|get\s+older)|when\s+you(?:'re|\s+are)\s+(?:young|a\s+kid|older|growing\s+up)|if\s+you\s+ask\s+me|thank\s+you)\b/gi,
      protect
    );

    // 1. Object-directed transitive verbs & prepositions ("gave you", "took you", "with you", "wore you", "found you")
    out = out.replace(
      /\b(gave|give|giving|took|take|taking|wore|wear|wearing|found|find|bought|buy|kept|keep|keeping|carried|carry|used|use|using|played|play|read|reading|held|hold|holding|packed|pack|picked|got|inherited|brought|bring|hung|put|left|sent|wrote|received|with|without|about|of|for|at|around|behind|beside)\s+you\b/gi,
      (_m, verbOrPrep: string) => `${verbOrPrep} ${getObject()}`
    );

    // 2. Object-directed subject forms ("you were sitting", "you've been", "you sat", "you stayed", "you survived", "you belonged", "you came", "you ended up", "you are", "you're")
    out = out.replace(/\byou've\s+been\b/gi, () => `${getSubject()} ${plural ? 'have' : 'has'} been`);
    out = out.replace(
      /\byou\s+were\b/gi,
      () => `${getSubject()} ${plural ? 'were' : 'was'}`
    );
    out = out.replace(
      /\byou(?:'re|\s+are)\s+(still|always|sitting|resting|on|in|my|a|an|the|part)\b/gi,
      (_m, nextWord: string) => `${getSubject()} ${plural ? 'are' : 'is'} ${nextWord}`
    );
    out = out.replace(
      /\byou\s+(sat|stayed|survived|belonged|came|ended\s+up|lived|hung|remained|became|fit|worked|stopped|ticked|played|traveled|travelled)\b/gi,
      (_m, verb: string) => `${getSubject()} ${verb}`
    );

    // 3. Object-directed possessive "your" before physical or keepsake nouns
    out = out.replace(
      /\byour\s+(strap|lens|shutter|leather|collar|sleeves?|sleeve|lining|dial|face|band|hands|handle|rim|glaze|corners|postmark|stamp|ink|creases|pages|paper|cover|grooves|sound|fur|ears|stitching|weight|story|history|place)\b/gi,
      (_m, noun: string) => `${toPossessivePhrase(objectName)} ${noun}`
    );

    // Restore protected generic/idiomatic expressions
    out = out.replace(/__KEEP_EXPR_(\d+)__/g, (_m, idxStr: string) => {
      return protectedPhrases[Number(idxStr)] ?? '';
    });

    return out;
  };

  let transformed = segments
    .map((seg, idx) => transformSegment(seg, idx === 0))
    .join('')
    .trim();

  if (!transformed) return '';

  transformed = transformed.charAt(0).toUpperCase() + transformed.slice(1);
  if (!/[.!?]["'”]?$/.test(transformed)) {
    transformed += '.';
  }
  return transformed;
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
  return kept.join(' ').trim();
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

function buildGroundedIntroduction(
  object: KeepsakeObject,
  record: ConfirmedMemoryRecord
): string {
  const segments: string[] = [];
  const objLead = withIndefiniteArticle(object.name);
  segments.push(objLead.charAt(0).toUpperCase() + objLead.slice(1) + '.');

  if (record.confirmedPeople.length > 0) {
    const formattedPeople = record.confirmedPeople.map((p) =>
      p.value.replace(/^My\b/, 'my')
    );
    segments.push(`Remembered with ${formattedPeople.slice(0, 2).join(' and ')}.`);
  }

  if (record.confirmedLocations.length > 0) {
    const formattedPlaces = record.confirmedLocations.map((pl) =>
      pl.value.replace(/^(My|Our|A)\b/, (w) => w.toLowerCase())
    );
    segments.push(`Tied to ${formattedPlaces.slice(0, 2).join(' and ')}.`);
  } else if (record.confirmedDates.length > 0) {
    const marker = record.confirmedDates[0].value;
    segments.push(marker.charAt(0).toUpperCase() + marker.slice(1) + '.');
  }

  return segments.join(' ');
}

export function synthesizeGroundedStoryFromRecord(
  object: KeepsakeObject,
  messages: ConversationMessage[],
  record: ConfirmedMemoryRecord,
  mode: 'contextual-simulation' | 'fallback-simulation'
): Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'> {
  const proseState = { mentionedObjectAlready: false };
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
      proseState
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
  const introduction = buildGroundedIntroduction(object, record);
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

  async extractConfirmedMemory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<EngineActionResult<ConfirmedMemoryRecord>> {
    const record = extractConfirmedMemoryRecord(params.messages);
    return {
      data: record,
      activeMode: 'contextual-simulation',
    };
  }

  async synthesizeStoryFromRecord(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryRecord: ConfirmedMemoryRecord;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
    await this.pause();
    const story = synthesizeGroundedStoryFromRecord(
      params.object,
      params.messages,
      params.memoryRecord,
      'contextual-simulation'
    );
    return {
      data: story,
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
