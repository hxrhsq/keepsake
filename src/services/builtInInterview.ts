/**
 * The interview without AI: fixed questions in the object's voice.
 *
 * Nothing has looked at the object, so no line may claim anything about its condition, its past
 * or what it remembers. A line repeats the owner's words only where a narrow pattern makes sure
 * they meant it that way. Every other answer gets a neutral reply and the next question.
 */
import type {
  ConversationMemoryState,
  ConversationMessage,
  KeepsakeObject,
  ObjectArchetype,
} from '../types/keepsake';
import { hasHedge } from './evidence';
import { extractPlacesFromText, isNonAnswerOrDecline } from './memoryExtractor';

interface Question {
  text: string;
  /** Not asked when the owner has already talked about it. */
  skipIf?: RegExp;
  /** Too light after a loss. */
  isPlayful?: boolean;
  /** Questions that would sound like the same one. Only one of a topic is asked. */
  topic?: 'why kept' | 'who';
}

const OPENINGS: Record<ObjectArchetype, string> = {
  camera:
    'Hello. I’m the camera, so I’m more used to looking than talking.\n\nWas I bought new, handed down, or found secondhand?',
  jacket:
    'Hello. I’m better at being worn than being interviewed, so let’s keep this easy.\n\nWhere did you pick me up: a thrift rack, a hand-me-down, or bought new?',
  mug: 'Hello. I’m the mug. I’m good company for a slow conversation.\n\nHow did I end up with you: a gift, a souvenir, or something you picked up yourself?',
  vinyl:
    'Hello. I’m a record, so I usually let the music do the talking.\n\nWas I bought new, borrowed and never returned, or dug out of a used bin?',
  watch:
    'Hello. I’m a watch, so I’m used to being glanced at. This is a nice change.\n\nDid I start out as yours, or belong to someone else first?',
  postcard:
    'Hello. I’m a postcard, so I’ll be brief.\n\nDid someone mail me to you, or did you pick me up yourself?',
  toy: 'Hello. I don’t know my own story, so I was hoping you’d tell it.\n\nWhat’s the earliest thing you remember about me?',
  letter:
    'Hello. My words were written by someone else. I’d like to hear yours.\n\nDid someone mail me to you, or hand me over in person?',
  custom: 'Hello. You know my story, and I don’t, so I’ll just ask.\n\nHow did I come to be yours?',
};

const QUESTIONS: Record<ObjectArchetype, Question[]> = {
  camera: [
    { text: 'Is there one photograph, taken or missed, that you can still picture?' },
    { text: 'Who or what did you point me at most?' },
    { text: 'Did someone show you how to use me, or did you work it out yourself?', skipIf: /\b(?:taught|showed|learned)\b/i },
  ],
  jacket: [
    { text: 'Where did you wear me that you still think about?' },
    { text: 'What did you keep in my pockets?', skipIf: /\bpockets?\b/i, isPlayful: true },
    { text: 'Has anyone else worn me, or wanted to?', isPlayful: true },
  ],
  mug: [
    { text: 'What’s usually in me, and at what time of day?', skipIf: /\b(?:coffee|tea|cocoa)\b/i },
    { text: 'Is there one morning with me that you still remember?' },
    { text: 'Does anyone else get to drink from me?', isPlayful: true },
  ],
  vinyl: [
    { text: 'Which song on me do you think of first?', skipIf: /\b(?:song|track)\b/i },
    { text: 'Who was in the room when you played me?' },
    { text: 'Where were you the first time you heard this music?' },
  ],
  watch: [
    { text: 'Whose wrist do you picture when you look at me?', topic: 'who', isPlayful: true },
    { text: 'Is there a day when you remember checking the time on me?' },
    { text: 'When do you wear me, if you do?', skipIf: /\bwear\b/i },
  ],
  postcard: [
    { text: 'Who do you think of when you look at me?', topic: 'who', isPlayful: true },
    { text: 'What was going on in your life when I arrived?' },
    { text: 'Is there a line on me that you know by heart?' },
  ],
  toy: [
    { text: 'Did I ever have a name?', skipIf: /\b(?:named|called|name was|name is)\b/i, isPlayful: true },
    { text: 'Where was my place in your room?', skipIf: /\b(?:bed|shelf|room)\b/i },
    { text: 'What made you keep me after you grew up?', skipIf: /\bkept\b/i, topic: 'why kept' },
  ],
  letter: [
    { text: 'Where were you when you first read me?', skipIf: /\bread (?:you|it)\b/i },
    { text: 'Is there a line in me that you know by heart?' },
    { text: 'Did you ever write back?', skipIf: /\b(?:wrote|write|written) back\b/i },
  ],
  custom: [
    { text: 'What were you usually doing when you had me with you?' },
    { text: 'Is there a day with me that you still remember?' },
    { text: 'Who else would recognize me?' },
  ],
};

const WHERE_NOW: Question = { text: 'Where do you keep me these days?' };
const WHY_KEPT: Question = { text: 'What made you hold on to me?', topic: 'why kept' };
/** After a loss the answer is plain, and asking would be tactless. */
const WHO_COMES_TO_MIND: Question = {
  text: 'When you look at me, who comes to mind?',
  topic: 'who',
  isPlayful: true,
};

const LAST_QUESTIONS: Question[] = [
  WHERE_NOW,
  WHO_COMES_TO_MIND,
  { text: 'What should someone know about me fifty years from now?', isPlayful: true },
  { text: 'Is there anything you’d like to add before you write your story?' },
];
const GENTLE_QUESTIONS: Question[] = [
  { text: 'Is there one small thing you’d like the card to hold on to?' },
  WHY_KEPT,
];
const EASY_QUESTIONS: Question[] = [WHERE_NOW, WHY_KEPT, WHO_COMES_TO_MIND];

const CLOSINGS = [
  'That’s all I wanted to ask. You can write your story whenever you like, or tell me more.',
  'Thank you. That’s kept too. We can write your story when you’re ready.',
  'I’m still listening. There’s no hurry with the story.',
];

const REPLIES = [
  'Thank you. I didn’t know that.',
  'I’ll keep that.',
  'That’s good to know.',
  'I see. Thank you.',
];
const REPLIES_TO_NOT_KNOWING = [
  'That’s all right. I won’t guess.',
  'That’s fine. Not everything has to be remembered.',
  'No matter. Let’s try something else.',
];

const REPLIES_TO_SAD = [
  'Thank you for telling me. There’s no hurry.',
  'I’m glad you told me. Take your time.',
  'Thank you. You can stop whenever you like.',
];
const REPLIES_TO_DOUBT = [
  'Half-remembered is still worth keeping, and I won’t treat it as certain.',
  'I’ll keep it as unsure as you said it.',
];

/** The owner wants to stop, so no further question. */
const FINISHED =
  /^(?:(?:ok|okay|no|yes|thanks|thank you)[,.!]?\s+)?(?:that(?:['’]s| is) (?:all|it|enough)|(?:i['’]m |i am |all )?(?:done|finished)|nothing else|no more|thanks|thank you)(?: for now| really| then)?(?:,? (?:thanks|thank you))?[.!]*$/i;
const NO_WORDS = /\b(?:don['’]t|do not) know what (?:else )?to (?:say|tell|add)\b|\bcan['’]t think of (?:anything|any)\b/i;
const SAD =
  /\b(?:passed away|passed on|died|dead|death|dying|funeral|grave|grief|cancer|hospital|hospice|(?:lost|miss|missed|missing) (?:him|her|them|my)|my late|divorced?|broke up|break-?up|estranged|suicide|miscarriage)\b/i;
const NOT = /\b(?:not|never|nobody|none|no one|nothing|neither|nor|cannot)\b|\p{L}n['’]t\b/iu;
const OCCASION = /\b(?:when I|birthday|christmas|graduat\w*|wedding|anniversary|for my|the day)\b/i;
const BARGAIN = /\b(?:garage sale|yard sale|thrift|flea market|used bin|second-?hand|junk shop)\b/i;
const FAMILY = /^(?:mom|mum|mama|dad|papa|mother|father|grandma|grandpa|grandmother|grandfather|nana|granny)$/i;

function toOwner(person: string): string {
  if (/^my\s+/i.test(person)) return `your ${person.slice(3)}`;
  return FAMILY.test(person) ? `your ${person.toLowerCase()}` : person;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function builtInOpening(archetype: ObjectArchetype): string {
  return OPENINGS[archetype] ?? OPENINGS.custom;
}

export function builtInReply(
  object: KeepsakeObject,
  messages: ConversationMessage[],
  state: ConversationMemoryState
): string {
  const answers = messages.filter((m) => m.sender === 'person').map((m) => m.text.trim());
  const spoken = messages.filter((m) => m.sender === 'object').map((m) => m.text);
  const latest = answers[answers.length - 1] ?? '';
  const ownerText = answers.join('\n');
  const isSadStory = SAD.test(ownerText);

  const ALL_QUESTIONS = [...Object.values(QUESTIONS).flat(), ...LAST_QUESTIONS, ...GENTLE_QUESTIONS, ...EASY_QUESTIONS];
  const wasAsked = (text: string) => spoken.some((line) => line.includes(text));
  const wasTopicAsked = (topic: Question['topic']) =>
    Boolean(topic) && ALL_QUESTIONS.some((q) => q.topic === topic && wasAsked(q.text));
  const isOpen = ({ text, skipIf, isPlayful, topic }: Question) =>
    !wasAsked(text) &&
    !wasTopicAsked(topic) &&
    !skipIf?.test(ownerText) &&
    !(isPlayful && isSadStory) &&
    !(text === WHERE_NOW.text && state.topicsAnswered.includes('present_day'));
  const next = (...lists: Question[][]) => lists.flat().find(isOpen)?.text;
  const fromHere = (...first: Question[][]) =>
    next(...first, ...(isSadStory ? [GENTLE_QUESTIONS] : []), QUESTIONS[object.archetype] ?? QUESTIONS.custom, LAST_QUESTIONS);

  const answer = (reply: string, question: string | undefined) => {
    if (question) return reply ? `${reply}\n\n${question}` : question;
    const closed = spoken.filter((line) => CLOSINGS.includes(line)).length;
    return CLOSINGS[Math.min(closed, 1) + (closed > 1 ? (closed - 1) % 2 : 0)];
  };

  /** The first one not said yet, or none: the same comfort twice sounds hollow. */
  const unsaid = (replies: string[]) => replies.find((reply) => !wasAsked(reply)) ?? '';

  if (FINISHED.test(latest)) return answer('', undefined);

  const correction = state.userCorrections.find(
    (c) => c.sourceMessageId === messages[messages.length - 1]?.id
  );
  if (correction) {
    const value = correction.category === 'detail' ? '' : `: ${toOwner(correction.correctedValue)}`;
    return answer(
      `Got it${value}. Thank you for setting that straight.`,
      fromHere([{ text: 'Is there a small detail from that time that still feels clear?' }])
    );
  }

  if (SAD.test(latest) || state.latestTone === 'bittersweet') {
    return answer(unsaid(REPLIES_TO_SAD), fromHere(GENTLE_QUESTIONS));
  }

  if (isNonAnswerOrDecline(latest) || NO_WORDS.test(latest)) {
    return answer(unsaid(REPLIES_TO_NOT_KNOWING), fromHere(EASY_QUESTIONS));
  }

  if (hasHedge(latest)) {
    const detail = extractPlacesFromText(latest)[0] ?? latest.match(/\b(?:19|20)\d{2}\b/)?.[0];
    return answer(
      `${detail ? `${detail}, possibly. ` : ''}${unsaid(REPLIES_TO_DOUBT)}`.trim(),
      fromHere([{ text: 'Is there anything about that time you do feel sure of?' }])
    );
  }

  if (/\?\s*$/.test(latest)) {
    return answer('I only have the questions, I’m afraid. The answers are yours.', fromHere());
  }

  // Below, the owner's words are repeated, so a "not" anywhere rules it out.
  const isPlain = !NOT.test(latest);
  const person = isPlain ? state.latestMentionedPeople[0] : undefined;
  if (person) {
    const name = escapeRegExp(person);
    const gave = new RegExp(`\\b${name}\\s+(?:\\w+\\s+)?(?:gave|handed|passed|left|mailed|sent)\\b`, 'i');
    const owned = new RegExp(`\\bbelonged to ${name}\\b`, 'i');
    const occasion = { text: 'Was there an occasion, or did it come out of nowhere?' };
    const words = { text: 'Do you remember what was said when you got me?' };
    const gift = OCCASION.test(latest) ? words : occasion;
    if (gave.test(latest) && !wasAsked(occasion.text) && !wasAsked(words.text)) {
      return answer(`So I came to you from ${toOwner(person)}.`, fromHere([gift]));
    }
    const together = { text: 'Is there a moment when you remember seeing us together?' };
    if (owned.test(latest) && isOpen(together)) {
      return answer(`So I was with ${toOwner(person)} before you.`, together.text);
    }
  }

  const adventure = { text: 'Where did you take me first?' };
  if (isPlain && /\badventures?\b/i.test(latest) && isOpen(adventure)) {
    return answer('Adventures. I like the sound of that.', adventure.text);
  }

  // "My kitchen" counts as a place too, but asking about it by name would sound odd.
  const place = isPlain ? state.latestMentionedPlaces.find((p) => /^\p{Lu}/u.test(p) && !/^(?:My|Our|The|A)\b/.test(p)) : undefined;
  const moment = { text: `Is there one moment in ${place} that you can still picture?` };
  if (place && isOpen(moment) && spoken.filter((line) => line.includes('Is there one moment in ')).length < 2) {
    return answer(REPLIES[answers.length % REPLIES.length], moment.text);
  }

  const find = { text: 'What made you pick me out of everything else there?' };
  if (isPlain && BARGAIN.test(latest) && isOpen(find)) {
    return answer('A good find, then.', find.text);
  }

  const isPicturingAsked = spoken.some((line) => line.includes('When you picture '));
  const picture = person && !isPicturingAsked ? [{ text: `When you picture ${toOwner(person)}, what do you see?` }] : [];

  // "No." and "On a shelf." need no comment.
  const isShort = latest.split(/\s+/).length <= 3;
  const reply =
    latest.length > 220
      ? 'Thank you for telling me all of that.'
      : answers.length === 5
        ? 'Thank you. That’s enough for a story, whenever you like.'
        : isShort
          ? ''
          : REPLIES[answers.length % REPLIES.length];
  return answer(reply, fromHere(picture));
}
