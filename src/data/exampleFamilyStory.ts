import type { ArchiveStory, Contribution, Member } from '../services/familyArchive';
// The extension lets Node load this file directly, for scripts/family-demo-accounts.mjs.
import { EXAMPLE_STORY, EXAMPLE_STORY_PROVENANCE_LINES } from './exampleStory.ts';

/**
 * The example card's bear, as a family would remember it together. Every person and memory is
 * invented, and the page says so with DEMO_STORY_DISCLOSURE. Nothing here comes from, or goes
 * to, the real archive.
 *
 * All of them are adults looking back. Each quotedLine must be a whole line of the story;
 * tests/exampleFamily.test.ts checks that, as the database does for real ones.
 */
export const EXAMPLE_FAMILY_ID = 'example';
const [PAYCHECK_LINE, STITCHES_LINE] = EXAMPLE_STORY_PROVENANCE_LINES.map((line) => line.text);

const members: Member[] = [
  {
    userId: 'example-helen',
    displayName: 'Helen',
    relation: 'Nora’s mom, and the bear’s first owner',
    joinedAt: '2026-01-14T18:20:00.000Z',
  },
  {
    userId: 'example-frank',
    displayName: 'Frank',
    relation: 'Helen’s older brother',
    joinedAt: '2026-01-17T09:05:00.000Z',
  },
  {
    userId: 'example-ines',
    displayName: 'Ines',
    relation: 'Frank’s daughter',
    joinedAt: '2026-02-02T20:40:00.000Z',
  },
];

function memory(author: Member, writtenAt: string, body: string, quotedLine: string | null): Contribution {
  return {
    id: `${author.userId}-memory`,
    storyId: EXAMPLE_FAMILY_ID,
    authorId: author.userId,
    body,
    quotedLine,
    createdAt: writtenAt,
    updatedAt: writtenAt,
  };
}

const [helen, frank, ines] = members;

const contributions: Contribution[] = [
  memory(
    helen,
    '2026-01-14T18:41:00.000Z',
    'I never dragged him. I carried him by one arm, very politely.\n\nIt was Frank who wore his feet out. He used that bear as a goalpost for a whole summer, and then he looked at the ceiling when Mother asked.',
    STITCHES_LINE
  ),
  memory(
    frank,
    '2026-01-17T09:30:00.000Z',
    'Not the first paycheck. The first one bought my school shoes. The bear was the second, and I should know, because I carried the box home.\n\nI will admit to the goalpost.',
    PAYCHECK_LINE
  ),
  memory(
    ines,
    '2026-02-02T20:52:00.000Z',
    'By the time I came along he had retired from football. Grandma Rose only lent him out when one of us had a fever. I faked at least two.',
    null
  ),
];

export const EXAMPLE_FAMILY_STORY: ArchiveStory = {
  id: EXAMPLE_FAMILY_ID,
  ownerId: 'example-nora',
  ownerName: 'Nora',
  localId: EXAMPLE_STORY.id,
  objectName: EXAMPLE_STORY.objectName,
  title: EXAMPLE_STORY.title,
  introduction: EXAMPLE_STORY.introduction,
  // The card's lines without the source labels it prints in front of them.
  body: EXAMPLE_STORY_PROVENANCE_LINES.map((line) => line.text).join('\n\n'),
  people: EXAMPLE_STORY.people,
  places: EXAMPLE_STORY.places,
  editedByOwner: false,
  imageUrl: EXAMPLE_STORY.imageUrl,
  memberNames: members.map((m) => m.displayName),
  memoryCount: contributions.length,
  toldAt: EXAMPLE_STORY.createdAt,
  sourceUpdatedAt: EXAMPLE_STORY.updatedAt,
  members,
  contributions,
  invites: [],
};
