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
} from './memoryExtractor';

const OPENING_LINES: Record<ObjectArchetype, (obj: KeepsakeObject) => string> = {
  camera: () =>
    `Well, look who's finally taking me out of the drawer.\n\nI've been sitting here for years, and I have a feeling you've got a few stories you've forgotten about.\n\nTell me... where did we go together?`,
  jacket: () =>
    `I know every crease in my leather, and I'm pretty sure I remember a few nights you don't talk about anymore.\n\nDo you remember the first time you wore me?`,
  mug: () =>
    `Morning. Same old mug, same old routine.\n\nFunny how something so ordinary can become part of someone's life.\n\nSo, how did I end up here?`,
  vinyl: () =>
    `Careful with the sleeve—I've still got a few good spins left in me.\n\nEvery record remembers the room it used to fill.\n\nWhose turntable did I spend the most time on?`,
  watch: () =>
    `Still keeping time, more or less—even if the world moves a little faster than I do.\n\nI've rested on a wrist through plenty of ordinary days and a few big ones.\n\nHow did I come to be yours?`,
  postcard: () =>
    `My corners are a little soft now, and the postmark has faded, but the ink held up better than you'd think.\n\nSomeone took five quiet minutes somewhere to write me.\n\nDo you remember when I arrived?`,
  toy: () =>
    `It's been a while since we sat down like this.\n\nI've survived closet clean-outs, cardboard moving boxes, and growing up.\n\nWhat's the earliest memory you have of us?`,
  letter: () =>
    `You kept me folded along the exact same creases all this time.\n\nPeople don't sit down with paper and ink very often anymore—not unless they mean it.\n\nWho wrote me, or what season of your life do I belong to?`,
  custom: (obj) =>
    `It's quiet, sitting around waiting for someone to pick me up again.\n\nMost people would look right past ${withIndefiniteArticle(
      obj.name
    )}, yet here we still are.\n\nHow did the two of us first cross paths?`,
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

  // 1. Acknowledge explicit user corrections immediately and respectfully
  const latestCorrection = memoryState.userCorrections.find(
    (c) => latestMsg && c.sourceMessageId === latestMsg.id
  );
  if (latestCorrection) {
    const correctedRef = toSecondPersonReference(latestCorrection.correctedValue);
    if (!answeredTopics.has('moments') && !hasAskedSimilarQuestion(asked, 'detail from that time')) {
      reply = `Got it—${correctedRef}, thank you for setting that straight.\n\nIs there a small detail from that time that still feels clear?`;
    } else if (!answeredTopics.has('present_day') && !hasAskedSimilarQuestion(asked, 'keep me these days')) {
      reply = `Thank you for correcting me—I'll remember it was ${correctedRef}.\n\nWhere do you usually keep me these days?`;
    } else {
      reply = `Noted—${correctedRef}. I'd rather get the facts right than guess.\n\nIs there anything else you want to add or clarify before we shape your story?`;
    }
  } else if (memoryState.latestTone === 'bittersweet') {
    if (/\b(passed away|died|late|funeral|miss)\b/.test(lower)) {
      const personRef = memoryState.latestMentionedPeople[0]
        ? toSecondPersonReference(memoryState.latestMentionedPeople[0])
        : memoryState.entitiesConfirmed.people[0]
          ? toSecondPersonReference(memoryState.entitiesConfirmed.people[0].value)
          : 'them';
      if (!hasAskedSimilarQuestion(asked, 'everyday habit')) {
        reply = `Thank you for trusting me with that. Holding onto something physical has a quiet way of keeping a person close.\n\nWhen you think of ${personRef}, is there a small everyday habit or moment that comes back first?`;
      } else {
        reply = `Those quiet details tend to stay longer than the big occasions.\n\nWhere do you keep me now when you want that memory nearby—or tucked safely away?`;
      }
    } else if (/\b(ex\b|broke up|breakup|divorce|estranged|never spoke|left)\b/.test(lower)) {
      const placeNote = memoryState.latestMentionedPlaces[0]
        ? ` after ${memoryState.latestMentionedPlaces[0]}`
        : '';
      if (!hasAskedSimilarQuestion(asked, 'feel complicated')) {
        reply = `Not every keepsake comes with a neat, sentimental bow—sometimes things just stay behind${placeNote} after a chapter closes.\n\nDoes having me around still feel complicated, or have I mostly settled into being part of your own story now?`;
      } else {
        reply = `Honestly, complicated histories are still real history.\n\nWhat made you decide to keep me rather than letting me go?`;
      }
    } else {
      reply = `Life rarely fits into tidy postcards, and memories don't have to be easy to be worth remembering.\n\nIs there one detail from that season you want to make sure doesn't blur over time?`;
    }
  } else if (!memoryState.latestUserAnsweredSubstantively || memoryState.latestTone === 'hesitant') {
    // Respect "I don't remember" without repeating the same question or falsely closing the topic
    if (!answeredTopics.has('present_day') && !hasAskedSimilarQuestion(asked, 'keep me these days')) {
      reply = `No need to force a memory—some details fade, and that's completely fine.\n\nLet's try something simpler: where do you usually keep me these days?`;
    } else if (!answeredTopics.has('meaning') && !hasAskedSimilarQuestion(asked, 'held onto me')) {
      reply = `Even half-remembered chapters count.\n\nWhat do you think made you keep me around instead of letting me go?`;
    } else {
      reply = `That's completely okay—not everything needs a tidy backstory.\n\nIs there a single word or season of life that comes to mind when you look at me?`;
    }
  } else if (
    memoryState.latestMentionedPeople.length > 0 &&
    /\b(gave|gift|gifted|bought me|handed me|passed down|left me|belonged to)\b/.test(lower) &&
    !hasAskedSimilarQuestion(asked, 'particular reason for choosing')
  ) {
    const personEcho = toSecondPersonReference(memoryState.latestMentionedPeople[0]);
    const capEcho = personEcho.charAt(0).toUpperCase() + personEcho.slice(1);
    reply = `${capEcho}, huh? I like that already.\n\nWas it a practical gift, or did they have a particular reason for choosing me?`;
  } else if (
    /\b(said i should|told me to|wanted me to|so i could|document|adventures|remember|start my own)\b/.test(
      lower
    ) &&
    !answeredTopics.has('places') &&
    !hasAskedSimilarQuestion(asked, 'any adventures back then')
  ) {
    reply = `That sounds like something worth remembering.\n\nDid you actually take me on any adventures back then?`;
  } else if (memoryState.latestMentionedPlaces.length > 0 && !hasAskedSimilarQuestion(asked, 'one moment from')) {
    const place = memoryState.latestMentionedPlaces[0];
    const companion =
      memoryState.latestMentionedPeople.length > 0
        ? ` with ${toSecondPersonReference(memoryState.latestMentionedPeople[0])}`
        : '';
    const isTravel =
      /\b(trip|road trip|drove|flew|train|summer|traveled|travelled|visited|across)\b/.test(lower);
    if (isTravel) {
      reply = `${place}${companion}! Now we're talking.\n\nIs there one moment from that trip that still makes you smile—or still feels vivid?`;
    } else {
      reply = `${place}${companion}—I can picture that setting.\n\nIs there one specific moment there that still stands out when you think back?`;
    }
  } else if (
    memoryState.latestTone === 'funny_ordinary' &&
    !hasAskedSimilarQuestion(asked, 'stick around this long')
  ) {
    const placeMention = memoryState.latestMentionedPlaces[0]
      ? ` in ${memoryState.latestMentionedPlaces[0]}`
      : '';
    if (/\b(garage sale|thrift|flea market|dollars|bucks|cheap|found)\b/.test(lower)) {
      reply = `A bargain find${placeMention}—not the most aristocratic beginning, though accidental keepsakes tend to last the longest.\n\nDid you think I'd stick around this long when you first brought me home?`;
    } else {
      reply = `Those unplanned, slightly ridiculous moments are usually the ones worth keeping.\n\nWhere do I live in your home now after all of that?`;
    }
  } else if (
    memoryState.latestMentionedPeople.length > 0 &&
    !hasAskedSimilarQuestion(asked, 'scene that comes back clearest')
  ) {
    const personRef = toSecondPersonReference(memoryState.latestMentionedPeople[0]);
    reply = `It sounds like ${personRef} is woven right into my story.\n\nWhen you picture that time together, what's the scene that comes back clearest?`;
  } else if (!answeredTopics.has('places') && !hasAskedSimilarQuestion(asked, 'where were you living')) {
    reply = `I'm starting to see how I fit in.\n\nWhere were you living—or heading—around that point in your life?`;
  } else if (!answeredTopics.has('moments') && !hasAskedSimilarQuestion(asked, archetypeSensoryQuestion(object.archetype).slice(0, 22))) {
    reply = `That puts things into focus.\n\n${archetypeSensoryQuestion(object.archetype)}`;
  } else if (!answeredTopics.has('present_day') && !hasAskedSimilarQuestion(asked, 'keep me these days')) {
    reply = `Funny how fast the years fold up when you talk about them out loud.\n\nWhere do you keep me these days, and what made you hold onto me through everything since?`;
  } else if (turnCount >= 4 && !hasAskedSimilarQuestion(asked, 'one last detail')) {
    reply = `I'm glad we finally talked about this—it feels like the pieces of our story are really here now.\n\nWhenever you're ready, you can turn this into your story card, or tell me: is there one last detail you don't want to leave out?`;
  } else {
    reply = `I'll hold onto that detail too.\n\nIs there anything else from that chapter you'd like remembered alongside it, or shall we put your story together?`;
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
      const replacement = /^my\s+/i.test(corr.correctedValue)
        ? corr.correctedValue.toLowerCase()
        : corr.correctedValue;
      result = result.replace(regex, replacement);
    }
  }
  return result;
}

function isPureCorrectionMessage(text: string, corrections: UserCorrection[], messageId: string): boolean {
  const corrForMsg = corrections.filter((c) => c.sourceMessageId === messageId);
  if (corrForMsg.length === 0) return false;
  // If the entire message is essentially just the short correction ("Actually it was Seattle, not Portland.")
  return text.trim().split(/\s+/).length <= 12;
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
      /^my\s+/i.test(p.value) ? p.value.toLowerCase() : p.value
    );
    segments.push(`Remembered with ${formattedPeople.slice(0, 2).join(' and ')}.`);
  }

  if (record.confirmedLocations.length > 0) {
    const formattedPlaces = record.confirmedLocations.map((pl) =>
      /^(my|our|a)\s+/i.test(pl.value) ? pl.value.toLowerCase() : pl.value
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
    // Skip short meta-correction statements whose corrections are already applied to prior statements
    if (
      isPureCorrectionMessage(stmt.text, record.userCorrections, stmt.messageId) &&
      record.directStatements.length > 1
    ) {
      continue;
    }

    const withCorrections = applyCorrectionsToNarrativeText(
      stmt.text,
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

  return {
    objectId: object.id,
    objectName: object.name,
    imageUrl: object.imageUrl,
    title: buildGroundedTitle(object, record),
    introduction: buildGroundedIntroduction(object, record),
    body,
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
