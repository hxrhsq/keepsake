import type {
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
  ObjectArchetype,
  StoryEngineProvider,
} from '../types/keepsake';
import { analyzeConversationMemory } from './memoryExtractor';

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

function withIndefiniteArticle(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'an old keepsake';
  if (/^(a|an|the|my|our)\s+/i.test(cleaned)) {
    return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
  }
  const lower = cleaned.toLowerCase();
  if (isPluralObjectName(cleaned)) {
    return lower;
  }
  const article = /^[aeiou]/i.test(lower) ? 'an' : 'a';
  return `${article} ${lower}`;
}

function toSubjectPhrase(name: string, isFirstMention: boolean): string {
  const cleaned = name.trim();
  const plural = isPluralObjectName(cleaned);
  if (!isFirstMention) {
    return plural ? 'they' : 'it';
  }
  const stripped = cleaned.replace(/^(a|an|the|my|our)\s+/i, '').toLowerCase();
  return plural ? `these ${stripped}` : `this ${stripped}`;
}

function toObjectPhrase(name: string, isFirstMention: boolean): string {
  const cleaned = name.trim();
  const plural = isPluralObjectName(cleaned);
  if (!isFirstMention) {
    return plural ? 'them' : 'it';
  }
  const stripped = cleaned.replace(/^(a|an|the|my|our)\s+/i, '').toLowerCase();
  return plural ? `these ${stripped}` : `this ${stripped}`;
}

function toPossessivePhrase(name: string): string {
  return isPluralObjectName(name) ? 'their' : 'its';
}

function isPluralObjectName(name: string): boolean {
  return /\b(boots|shoes|keys|glasses|earrings|gloves|jeans|scissors|binoculars|skates|records|letters|photos|postcards|tickets)\b/i.test(
    name.trim()
  );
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

function buildContextAwareReply(
  object: KeepsakeObject,
  messages: ConversationMessage[]
): string {
  const userMessages = messages.filter((m) => m.sender === 'person');
  const turnCount = userMessages.length;
  const latestText = userMessages[turnCount - 1]?.text.trim() || '';
  const lower = latestText.toLowerCase();
  const ctx = analyzeConversationMemory(messages);

  const prevObjectMessages = messages
    .filter((m) => m.sender === 'object')
    .map((m) => m.text.toLowerCase())
    .join('\n');

  const alreadyAsked = (snippet: string) => prevObjectMessages.includes(snippet.toLowerCase());

  // 1. Handle bittersweet, loss, breakup, or complicated memories with genuine restraint
  if (ctx.tone === 'bittersweet') {
    if (/\b(passed away|died|late|funeral|miss)\b/.test(lower)) {
      const personRef = ctx.latestPeople[0]
        ? toSecondPersonReference(ctx.latestPeople[0])
        : ctx.people[0]
          ? toSecondPersonReference(ctx.people[0])
          : 'them';
      if (!alreadyAsked('everyday habit')) {
        return `Thank you for trusting me with that. Holding onto something physical has a quiet way of keeping a person close.\n\nWhen you think of ${personRef}, is there a small everyday habit or moment that comes back first?`;
      }
      return `Those quiet details tend to stay longer than the big occasions.\n\nWhere do you keep me now when you want that memory nearby—or tucked safely away?`;
    }

    if (/\b(ex\b|broke up|breakup|divorce|estranged|never spoke|left)\b/.test(lower)) {
      const placeNote = ctx.latestPlaces[0] ? ` after ${ctx.latestPlaces[0]}` : '';
      if (!alreadyAsked('part of the furniture')) {
        return `Not every keepsake comes with a neat, sentimental bow—sometimes things just stay behind${placeNote} after a chapter closes.\n\nDoes having me around still feel complicated, or have I mostly settled into being part of your own story now?`;
      }
      return `Honestly, complicated histories are still real history.\n\nWhat made you decide to keep me rather than letting me go?`;
    }

    return `Life rarely fits into tidy postcards, and memories don't have to be easy to be worth remembering.\n\nIs there one detail from that season you want to make sure doesn't blur over time?`;
  }

  // 2. Handle hesitant / short "I don't really remember" answers gently
  if (ctx.tone === 'hesitant') {
    if (!alreadyAsked('keep me these days')) {
      return `No need for a grand story—most of life isn't cinematic anyway.\n\nLet's start somewhere simple: where do you usually keep me these days?`;
    }
    return `Even half-remembered things count.\n\nIf you had to sum up the season of life I belong to in just a few words, what would it feel like?`;
  }

  // 3. Direct reaction when the user introduces a gift or person on an early turn
  if (
    ctx.latestPeople.length > 0 &&
    /\b(gave|gift|gifted|bought me|handed me|passed down|left me|belonged to)\b/.test(lower) &&
    !alreadyAsked('particular reason for choosing')
  ) {
    const personEcho = toSecondPersonReference(ctx.latestPeople[0]);
    const capEcho = personEcho.charAt(0).toUpperCase() + personEcho.slice(1);
    return `${capEcho}, huh? I like that already.\n\nWas it a practical gift, or did they have a particular reason for choosing me?`;
  }

  // 4. User explains motivation / advice / purpose (e.g. "He said I should start documenting my own adventures")
  if (
    /\b(said i should|told me to|wanted me to|so i could|document|adventures|remember|start my own)\b/.test(
      lower
    ) &&
    !ctx.coveredTopics.has('place') &&
    !alreadyAsked('any adventures back then')
  ) {
    return `That sounds like something worth remembering.\n\nDid you actually take me on any adventures back then?`;
  }

  // 5. User introduces a place (e.g. "California", "Paris", "our first apartment")
  if (ctx.latestPlaces.length > 0) {
    const place = ctx.latestPlaces[0];
    const companion =
      ctx.latestPeople.length > 0
        ? ` with ${toSecondPersonReference(ctx.latestPeople[0])}`
        : '';

    if (!alreadyAsked('one moment from')) {
      const isTravel = /\b(trip|road trip|drove|flew|train|summer|traveled|travelled|visited|across)\b/.test(
        lower
      );
      if (isTravel) {
        return `${place}${companion}! Now we're talking.\n\nIs there one moment from that trip that still makes you smile—or still feels vivid?`;
      }
      return `${place}${companion}—I can picture that setting.\n\nIs there one specific moment there that still stands out when you think back?`;
    }
  }

  // 6. Funny, thrifted, accidental, or ordinary origin
  if (ctx.tone === 'funny_ordinary' && !alreadyAsked('longer than you expected')) {
    const placeMention = ctx.latestPlaces[0] ? ` in ${ctx.latestPlaces[0]}` : '';
    if (/\b(garage sale|thrift|flea market|dollars|bucks|cheap|found)\b/.test(lower)) {
      return `A bargain find${placeMention}—not the most aristocratic beginning, though accidental keepsakes tend to last the longest.\n\nDid you think I'd stick around this long when you first brought me home?`;
    }
    return `Those unplanned, slightly ridiculous moments are usually the ones worth keeping.\n\nWhere do I live in your home now after all of that?`;
  }

  // 7. Person mentioned without gift pattern yet
  if (ctx.latestPeople.length > 0 && !alreadyAsked('picture the two of you')) {
    const personRef = toSecondPersonReference(ctx.latestPeople[0]);
    return `It sounds like ${personRef} is woven right into my story.\n\nWhen you picture that time together, what's the scene that comes back clearest?`;
  }

  // 8. Progress seamlessly through uncovered dimensions without sounding like a checklist
  if (!ctx.coveredTopics.has('place') && !alreadyAsked('where were you living')) {
    return `I'm starting to see how I fit in.\n\nWhere were you living—or heading—around that point in your life?`;
  }

  if (!ctx.coveredTopics.has('moment') && !alreadyAsked('ordinary detail')) {
    return `That puts things into focus.\n\n${archetypeSensoryQuestion(object.archetype)}`;
  }

  if (!ctx.coveredTopics.has('present_day') && !alreadyAsked('keep me these days')) {
    return `Funny how fast the years fold up when you talk about them out loud.\n\nWhere do you keep me these days, and what made you hold onto me through everything since?`;
  }

  // 9. Later turns (4+): warm reflection + optional open invitation
  if (turnCount >= 4 && !alreadyAsked('anything else you want made sure')) {
    return `I'm glad we finally talked about this—it feels like the pieces of our story are really here now.\n\nWhenever you're ready, you can turn this into your story card, or tell me: is there one last detail you don't want to leave out?`;
  }

  return `I'll hold onto that detail too.\n\nIs there anything else from that chapter you'd like remembered alongside it, or shall we put your story together?`;
}

/**
 * Converts a user's conversational reply addressed TO the object ("you")
 * into clean first-person memoir prose ("this old camera" / "it") WITHOUT adding
 * a single unstated fact, event, location, date, person, or emotion.
 */
function normalizeUserTurnToProse(
  rawText: string,
  precedingQuestion: string,
  objectName: string,
  state: { mentionedObjectAlready: boolean }
): string {
  let text = rawText.trim().replace(/\s+/g, ' ');
  if (!text) return '';

  // Strip pure conversational openers ONLY when followed by a clause
  text = text.replace(
    /^(?:yes|yeah|yep|no|nope|well|hmm|uh|oh|honestly|actually)[,.!]\s+(?=[A-Za-z])/i,
    ''
  );

  const plural = isPluralObjectName(objectName);

  const replaceObjectPronouns = (input: string): string => {
    let out = input;

    // Contractions & verb-bound second-person forms first
    out = out.replace(/\byou've\s+been\b/gi, () => {
      const subj = toSubjectPhrase(objectName, !state.mentionedObjectAlready);
      state.mentionedObjectAlready = true;
      return `${subj} ${plural ? 'have' : 'has'} been`;
    });

    out = out.replace(/\byou\s+were\b/gi, () => {
      const subj = toSubjectPhrase(objectName, !state.mentionedObjectAlready);
      state.mentionedObjectAlready = true;
      return `${subj} ${plural ? 'were' : 'was'}`;
    });

    out = out.replace(/\byou're\b|\byou\s+are\b/gi, () => {
      const subj = toSubjectPhrase(objectName, !state.mentionedObjectAlready);
      state.mentionedObjectAlready = true;
      return `${subj} ${plural ? 'are' : 'is'}`;
    });

    // Possessive "your" -> "its" / "their"
    out = out.replace(/\byour\b/gi, () => toPossessivePhrase(objectName));

    // Subject "you" at start of sentence or before common verbs
    out = out.replace(
      /(^|[.!?]\s+|,\s+|\band\s+|\bbut\s+|\bbecause\s+|\bthat\s+|\bhow\s+|\bwhen\s+)you\s+(?=[a-z]+)/gi,
      (_match, prefix: string) => {
        const subj = toSubjectPhrase(objectName, !state.mentionedObjectAlready);
        state.mentionedObjectAlready = true;
        return `${prefix}${subj} `;
      }
    );

    // Object "you" after verbs/prepositions ("gave you", "took you", "wore you", "with you", "kept you", "found you")
    out = out.replace(/\byou\b/gi, () => {
      const obj = toObjectPhrase(objectName, !state.mentionedObjectAlready);
      state.mentionedObjectAlready = true;
      return obj;
    });

    return out;
  };

  text = replaceObjectPronouns(text);

  // If the user gave a short prepositional fragment without a verb (e.g. "At a flea market in Austin.")
  const wordCount = text.split(/\s+/).length;
  const hasPronounOrVerb =
    /\b(I|I'm|I've|I'd|we|we're|we've|my|our|he|she|they|it|this|these|was|were|is|are|had|got|gave|took|found|bought|kept|lived|moved|went)\b/i.test(
      text
    );

  if (!hasPronounOrVerb && wordCount <= 10) {
    const qLower = precedingQuestion.toLowerCase();
    const loweredFragment = text.charAt(0).toLowerCase() + text.slice(1).replace(/[.!?]+$/, '');
    const subj = toSubjectPhrase(objectName, !state.mentionedObjectAlready);
    state.mentionedObjectAlready = true;

    if (/\b(keep me these days|where do i live now)\b/.test(qLower) && /^(in|on|at|inside|under)\b/i.test(text)) {
      text = `${subj.charAt(0).toUpperCase() + subj.slice(1)} stays ${loweredFragment}`;
    } else if (/^(in|at|on|from|near|during)\b/i.test(text)) {
      text = `${subj.charAt(0).toUpperCase() + subj.slice(1)} — ${loweredFragment}`;
    }
  }

  // Capitalize first letter of sentences and ensure closing punctuation
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.!?]["']?$/.test(text)) {
    text += '.';
  }

  return text;
}

function buildGroundedTitle(
  object: KeepsakeObject,
  people: string[],
  places: string[]
): string {
  const cleanObject = object.name.trim().replace(/^(a|an|the)\s+/i, '');
  const titledObject = cleanObject
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

  if (places.length > 0) {
    const primaryPlace = places[0];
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

  if (people.length > 0) {
    const person = people[0];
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
  people: string[],
  places: string[],
  timeMarkers: string[]
): string {
  const segments: string[] = [];
  const objLead = withIndefiniteArticle(object.name);
  segments.push(objLead.charAt(0).toUpperCase() + objLead.slice(1) + '.');

  if (people.length > 0) {
    const formattedPeople = people.map((p) =>
      /^my\s+/i.test(p) ? p.toLowerCase() : p
    );
    segments.push(`Remembered with ${formattedPeople.slice(0, 2).join(' and ')}.`);
  }

  if (places.length > 0) {
    const formattedPlaces = places.map((pl) =>
      /^(my|our|a)\s+/i.test(pl) ? pl.toLowerCase() : pl
    );
    segments.push(`Tied to ${formattedPlaces.slice(0, 2).join(' and ')}.`);
  } else if (timeMarkers.length > 0) {
    const marker = timeMarkers[0];
    segments.push(marker.charAt(0).toUpperCase() + marker.slice(1) + '.');
  }

  return segments.join(' ');
}

export class ContextualSimulatedEngine implements StoryEngineProvider {
  readonly mode = 'contextual-simulation' as const;
  readonly providerLabel = 'Contextual Story Engine (Local Prototype)';

  async getOpeningGreeting(object: KeepsakeObject): Promise<string> {
    const builder = OPENING_LINES[object.archetype] || OPENING_LINES.custom;
    return builder(object);
  }

  async generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<string> {
    // Subtle realistic pause so the object feels thoughtful rather than mechanical
    await new Promise((resolve) => setTimeout(resolve, 650));
    return buildContextAwareReply(params.object, params.messages);
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>> {
    await new Promise((resolve) => setTimeout(resolve, 550));

    const { object, messages } = params;
    const ctx = analyzeConversationMemory(messages);

    const proseState = { mentionedObjectAlready: false };
    const cleanedTurns: string[] = [];

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.sender !== 'person') continue;

      let precedingQuestion = '';
      for (let j = i - 1; j >= 0; j--) {
        if (messages[j].sender === 'object') {
          precedingQuestion = messages[j].text;
          break;
        }
      }

      const normalized = normalizeUserTurnToProse(
        msg.text,
        precedingQuestion,
        object.name,
        proseState
      );
      if (normalized) {
        cleanedTurns.push(normalized);
      }
    }

    // Group related consecutive short turns naturally while giving editorial breathing room
    const paragraphs: string[] = [];
    let buffer: string[] = [];

    for (const turn of cleanedTurns) {
      buffer.push(turn);
      const bufferLength = buffer.join(' ').length;
      if (buffer.length >= 2 || bufferLength > 130) {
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
        : `No memories were recorded for ${withIndefiniteArticle(object.name)} yet.`;

    const title = buildGroundedTitle(object, ctx.people, ctx.places);
    const introduction = buildGroundedIntroduction(
      object,
      ctx.people,
      ctx.places,
      ctx.timeMarkers
    );

    return {
      objectId: object.id,
      objectName: object.name,
      imageUrl: object.imageUrl,
      title,
      introduction,
      body,
      people: ctx.people,
      places: ctx.places,
      conversation: messages,
      engineMode: this.mode,
    };
  }
}
