import type {
  ConversationMemoryState,
  ConversationMessage,
  EngineActionResult,
  KeepsakeObject,
  KeepsakeStory,
  ObjectArchetype,
  StoryEngineProvider,
  StructuredConversationResponse,
} from '../types/keepsake';
import {
  buildConversationMemoryState,
  extractConfirmedMemoryRecord,
  extractPlacesFromText,
} from './memoryExtractor';
import { hasHedge } from './evidence';
import { ownSentencesStory } from './ownerStory';
import { withIndefiniteArticle } from './retelling';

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

/** The card without AI: the sentences the owner settled, in order, told about the object. */
export function simulateStory(
  object: KeepsakeObject,
  messages: ConversationMessage[]
): Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    objectId: object.id,
    objectName: object.name,
    imageUrl: object.imageUrl,
    ...ownSentencesStory(object.name, messages, { retell: true }),
    // The title already names the object, and any other line would be one the owner never said.
    introduction: '',
    conversation: messages,
    engineMode: 'contextual-simulation',
    memoryRecord: extractConfirmedMemoryRecord(messages),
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
    return {
      data: simulateStory(params.object, params.messages),
      activeMode: 'contextual-simulation',
    };
  }
}
