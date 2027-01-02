import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEMO_STORY_DISCLOSURE,
  EXAMPLE_OBJECT,
  EXAMPLE_STORY,
  EXAMPLE_STORY_PROVENANCE_LINES,
} from '../src/data/exampleStory';
import { allContentWordsPresent } from '../src/services/evidence';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { verifyStoryAgainstRecord } from '../src/services/storyVerifier';

const personMessages = EXAMPLE_STORY.conversation.filter((m) => m.sender === 'person');
const everythingThePersonSaid = personMessages.map((m) => m.text).join('\n');

describe('Preloaded example card', () => {
  it.each(EXAMPLE_STORY_PROVENANCE_LINES)('traces "$text" to the message it cites', (line) => {
    const source = personMessages.find((m) => m.id === line.sourceMessageId);
    expect(source, `No person message with ID ${line.sourceMessageId}`).toBeDefined();
    // The object's own name ("bear") is the only word the person did not have to say.
    expect(allContentWordsPresent(line.text, `${source!.text} ${EXAMPLE_OBJECT.name}`)).toBe(true);
  });

  it('traces the title, introduction, and people to the sample conversation', () => {
    const evidence = `${everythingThePersonSaid} ${EXAMPLE_OBJECT.name}`;
    for (const text of [EXAMPLE_STORY.title, EXAMPLE_STORY.introduction, ...EXAMPLE_STORY.people]) {
      expect(allContentWordsPresent(text, evidence), text).toBe(true);
    }
  });

  it('passes the same story verification as a user story', () => {
    const result = verifyStoryAgainstRecord(
      {
        title: EXAMPLE_STORY.title,
        introduction: EXAMPLE_STORY.introduction,
        body: EXAMPLE_STORY_PROVENANCE_LINES.map((line) => line.text).join('\n\n'),
      },
      extractConfirmedMemoryRecord(EXAMPLE_STORY.conversation),
      EXAMPLE_OBJECT.name
    );
    expect(result.issues).toEqual([]);
  });

  it('keeps the fictional-demo disclosure and a bundled photo', () => {
    expect(EXAMPLE_STORY.isDemo).toBe(true);
    expect(EXAMPLE_STORY.demoDisclosure).toBe(DEMO_STORY_DISCLOSURE);
    expect(existsSync(join(process.cwd(), 'public', EXAMPLE_STORY.imageUrl))).toBe(true);
  });

  it('does not bring back the trademarked sewing machine example', () => {
    for (const file of ['src/data/exampleStory.ts', 'src/components/LandingPage.tsx']) {
      expect(readFileSync(join(process.cwd(), file), 'utf-8')).not.toMatch(/singer|sewing/i);
    }
  });
});
