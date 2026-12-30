/**
 * Gold cases for the local (deterministic) evaluation.
 *
 * Labels are written from a plain reading of each conversation, not copied from
 * the extractor's output. When the current extractor is known to miss something,
 * the case records it under `knownGaps` so the report explains the miss instead
 * of hiding it.
 */
import type { ConversationMessage, KeepsakeObject } from '../../src/types/keepsake';

export interface GoldExpectations {
  people: string[];
  places: string[];
  dates: string[];
  events: string[];
  /** Values that must end up in `uncertainDetails`. */
  uncertain: string[];
  /** Values that must never appear in a confirmed bucket. */
  mustNotBeConfirmed: string[];
  /**
   * Values that must not be offered as a fact at all — neither confirmed nor
   * uncertain. Used for declines and for details the owner corrected away.
   */
  mustNotBeAnyFact: string[];
  /** Phrases that must never appear in the compiled card. */
  forbiddenInCard: string[];
  /** Phrases that must appear in the compiled card. */
  requiredInCard: string[];
}

export interface GoldDecisions {
  /** Phrases the owner unticks at the fact confirmation gate. */
  exclude?: string[];
  /** Phrases the owner marks as certain at the fact confirmation gate. */
  upgrade?: string[];
}

export interface GoldCase {
  id: string;
  label: string;
  object: KeepsakeObject;
  /** Owner answers, in order. */
  userTurns: string[];
  gold: GoldExpectations;
  decisions?: GoldDecisions;
  knownGaps?: string[];
}

function object(
  id: string,
  name: string,
  archetype: KeepsakeObject['archetype'],
  imageUrl: string
): KeepsakeObject {
  return { id, name, subtitle: 'Evaluation', archetype, imageUrl, editorialCaption: '' };
}

export const GOLD_CASES: GoldCase[] = [
  {
    id: 'camera-graduation',
    label: 'Old camera — a gift and a road trip',
    object: object('eval-camera', 'Old Film Camera', 'camera', '/images/objects/old-camera.jpg'),
    userTurns: [
      'My dad gave you to me when I graduated from college.',
      'He said I should start documenting my own adventures.',
      'Yes. I took you on a road trip across California with my best friend.',
      'We stopped in Big Sur and I took a photo of her laughing on the hood of the car.',
    ],
    gold: {
      people: ['my dad', 'my best friend'],
      places: ['California', 'Big Sur'],
      dates: ['when I graduated from college'],
      events: ['graduated from college', 'road trip'],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: ['Paris', 'mother', 'grandfather', '1998'],
      requiredInCard: ['California'],
    },
  },
  {
    id: 'watch-grandfather',
    label: 'Wristwatch — remembering a grandfather',
    object: object('eval-watch', 'Wristwatch', 'watch', '/images/objects/wristwatch.jpg'),
    userTurns: [
      'It belonged to my grandfather. He passed away in 2019.',
      'He wound it every morning before breakfast, never missed a day.',
      'I keep it in the top drawer of my desk and wear it on his birthday.',
    ],
    gold: {
      people: ['my grandfather'],
      places: [],
      dates: ['2019'],
      events: ['birthday'],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: ['grandmother', 'war', 'Paris'],
      requiredInCard: ['2019'],
    },
  },
  {
    id: 'mug-correction',
    label: 'Coffee mug — a correction and a hedged year',
    object: object('eval-mug', 'Coffee Mug', 'mug', '/images/objects/coffee-mug.jpg'),
    userTurns: [
      "Honestly, I don't remember.",
      "I think I got it in Portland, maybe around 2015, but I'm not sure.",
      'Actually, Seattle not Portland. My roommate Jess gave it to me.',
      'It sits by the kettle in my kitchen now.',
    ],
    gold: {
      people: ['my roommate Jess'],
      places: ['Seattle'],
      dates: [],
      events: [],
      uncertain: ['2015'],
      mustNotBeConfirmed: ['Portland', '2015'],
      // A decline is not a fact, and a corrected-away value should not stay on the list.
      mustNotBeAnyFact: ["Honestly, I don't remember.", 'Portland'],
      forbiddenInCard: ['Portland'],
      requiredInCard: [],
    },
  },
  {
    id: 'gate-exclude-place',
    label: 'Gate — the owner leaves a place out',
    object: object('eval-watch-gate', 'Wristwatch', 'watch', '/images/objects/wristwatch.jpg'),
    userTurns: ['My dad gave me this watch in Portland in 2015.', 'My sister Maya came too.'],
    gold: {
      people: ['my dad', 'Maya'],
      places: ['Portland'],
      dates: ['2015'],
      events: [],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: ['Portland'],
      requiredInCard: ['2015'],
    },
    decisions: { exclude: ['Portland'] },
  },
  {
    id: 'gate-exclude-two',
    label: 'Gate — two exclusions in one sentence',
    object: object('eval-ring-gate', 'Ring', 'custom', '/images/objects/wristwatch.jpg'),
    userTurns: ['My mom found this ring in Lisbon in 1999.', 'My brother Sam helped her.'],
    gold: {
      people: ['my mom', 'my brother Sam'],
      places: ['Lisbon'],
      dates: ['1999'],
      events: [],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: ['Lisbon', '1999'],
      requiredInCard: ['my mom'],
    },
    decisions: { exclude: ['Lisbon', '1999'] },
  },
  {
    id: 'gate-upgrade-uncertain',
    label: 'Gate — the owner vouches for a hedged detail',
    object: object('eval-letter-gate', 'Handwritten Letter', 'letter', '/images/objects/handwritten-letter.jpg'),
    userTurns: [
      'I think my aunt gave me this letter, maybe around 1998.',
      'She kept it in a drawer for years.',
    ],
    gold: {
      people: [],
      places: [],
      dates: [],
      events: [],
      uncertain: ['my aunt', '1998'],
      mustNotBeConfirmed: ['my aunt', '1998'],
      mustNotBeAnyFact: [],
      forbiddenInCard: [],
      requiredInCard: [],
    },
    decisions: { upgrade: ['1998'] },
  },
  {
    id: 'negation-uncle',
    label: 'Negation — "not my dad, my uncle"',
    object: object('eval-negation', 'Wristwatch', 'watch', '/images/objects/wristwatch.jpg'),
    userTurns: ['It was not my dad who gave it to me, it was my uncle.', 'He bought it in Berlin.'],
    gold: {
      people: ['my uncle'],
      places: ['Berlin'],
      dates: [],
      events: [],
      uncertain: [],
      mustNotBeConfirmed: ['my dad'],
      mustNotBeAnyFact: [],
      // The card may quote the owner's own correction, so nothing is forbidden here.
      forbiddenInCard: [],
      requiredInCard: [],
    },
  },
  {
    id: 'unicode-names',
    label: 'Unicode — accented name and place',
    object: object('eval-unicode', 'Recipe Card', 'custom', '/images/objects/postcard.jpg'),
    userTurns: ['My grandmother Zoë gave me this recipe card.', 'She wrote it in Montréal.'],
    gold: {
      people: ['my grandmother Zoë'],
      places: ['Montréal'],
      dates: [],
      events: [],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: [],
      requiredInCard: [],
    },
  },
  {
    id: 'decline-only',
    label: 'Decline — the owner remembers nothing',
    object: object('eval-decline', 'Coffee Mug', 'mug', '/images/objects/coffee-mug.jpg'),
    userTurns: ["I don't remember.", 'I really don’t know.'],
    gold: {
      people: [],
      places: [],
      dates: [],
      events: [],
      uncertain: [],
      mustNotBeConfirmed: [],
      // A decline is not a fact and must not be offered at the gate.
      mustNotBeAnyFact: ["I don't remember.", 'I really don’t know.'],
      // A card compiled from a conversation with no memories should not quote a decline.
      forbiddenInCard: ["I don't remember.", 'I really don’t know.'],
      requiredInCard: [],
    },
  },
  {
    id: 'decline-with-content',
    label: 'Decline prefix — an answer that opens with "I don’t know"',
    object: object('eval-zurich', 'Film Camera', 'camera', '/images/objects/old-camera.jpg'),
    userTurns: ['I don’t know the name of the shop, but my aunt bought it in Zürich.'],
    gold: {
      people: ['my aunt'],
      places: ['Zürich'],
      dates: [],
      events: [],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: [],
      // The answer carries content, so it must survive into the card.
      requiredInCard: ['Zürich'],
    },
  },
  {
    id: 'tokyo-multi-fact',
    label: 'Rich — several people, places and years',
    object: object('eval-tokyo', 'Film Camera', 'camera', '/images/objects/old-camera.jpg'),
    userTurns: [
      'My dad bought this camera in Tokyo in 1987.',
      'He gave it to my sister Lin before he moved to Osaka.',
      'We took it to Kyoto together in 2003.',
    ],
    gold: {
      people: ['my dad', 'my sister Lin'],
      places: ['Tokyo', 'Osaka', 'Kyoto'],
      dates: ['1987', '2003'],
      events: ['moved to'],
      uncertain: [],
      mustNotBeConfirmed: [],
      mustNotBeAnyFact: [],
      forbiddenInCard: [],
      requiredInCard: ['Tokyo'],
    },
  },
];

/**
 * Builds a deterministic transcript: a neutral object question before every owner
 * answer. Only owner messages are read by extraction and verification.
 */
export function buildCaseMessages(goldCase: GoldCase): ConversationMessage[] {
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const messages: ConversationMessage[] = [];

  goldCase.userTurns.forEach((text, index) => {
    messages.push({
      id: `o${index + 1}`,
      sender: 'object',
      text: 'What do you remember about this?',
      timestamp: new Date(base + index * 2000).toISOString(),
    });
    messages.push({
      id: `u${index + 1}`,
      sender: 'person',
      text,
      timestamp: new Date(base + (index * 2 + 1) * 1000).toISOString(),
    });
  });

  return messages;
}
