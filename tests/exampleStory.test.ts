import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEMO_STORY_DISCLOSURE,
  EXAMPLE_OBJECT,
  EXAMPLE_STORY,
  EXAMPLE_STORY_PROVENANCE_LINES,
} from '../src/data/exampleStory';
import { simulateStory } from '../src/services/contextualSimulator';
import { allContentWordsPresent } from '../src/services/evidence';
import { checkStory } from '../src/services/modelValidation';
import { CONVERSATION_SCENARIOS } from './fixtures/conversationScenarios';

const personMessages = EXAMPLE_STORY.conversation.filter((m) => m.sender === 'person');
const everythingThePersonSaid = personMessages.map((m) => m.text).join('\n');

describe('Preloaded example card', () => {
  // Word check only: it catches added details, not words rearranged into a new meaning.
  it.each(EXAMPLE_STORY_PROVENANCE_LINES)('finds the words of "$text" in the message it cites', (line) => {
    const source = personMessages.find((m) => m.id === line.sourceMessageId);
    expect(source, `No person message with ID ${line.sourceMessageId}`).toBeDefined();
    // The object's own name ("bear") is the only word the person did not have to say.
    expect(allContentWordsPresent(line.text, `${source!.text} ${EXAMPLE_OBJECT.name}`)).toBe(true);
  });

  it('keeps who did what in line 2 the same as in its source message', () => {
    const line = EXAMPLE_STORY_PROVENANCE_LINES[1];
    const source = personMessages.find((m) => m.id === line.sourceMessageId)!.text;

    expect(source).toMatch(/^Mom dragged you everywhere until your feet wore through\./);
    expect(line.text).toMatch(/^Mom dragged him everywhere until his feet wore through,/);

    expect(source).toMatch(/\. Rose stitched them up at the kitchen table\.$/);
    expect(line.text).toMatch(/, and Rose stitched them up at the kitchen table\.$/);
  });

  it('finds the words of the title, introduction, and people in the sample conversation', () => {
    const evidence = `${everythingThePersonSaid} ${EXAMPLE_OBJECT.name}`;
    for (const text of [EXAMPLE_STORY.title, EXAMPLE_STORY.introduction, ...EXAMPLE_STORY.people]) {
      expect(allContentWordsPresent(text, evidence), text).toBe(true);
    }
  });

  it('passes the check for AI stories with the introduction and body the app stores', () => {
    for (const body of [EXAMPLE_STORY.introduction, EXAMPLE_STORY.body]) {
      const checked = checkStory(
        { title: EXAMPLE_OBJECT.name, body },
        { messages: personMessages, objectName: EXAMPLE_OBJECT.name }
      );
      expect(checked).toHaveProperty('value.body', body);
    }
  });

  it('has an adult narrator, who says so in the conversation', () => {
    expect(everythingThePersonSaid).toContain('forty-five now');
    expect(EXAMPLE_STORY.introduction).toContain('forty-five');
  });

  // Edit, Copy Text and print all use these texts.
  it('has no source labels in any text, in the example or in a simulated story', () => {
    const simulated = CONVERSATION_SCENARIOS.map(({ object, userTurns }) =>
      simulateStory(object, userTurns.map((text, i) => ({ id: `u${i}`, sender: 'person', text, timestamp: '' })))
    );
    for (const { title, introduction, body } of [EXAMPLE_STORY, ...simulated]) {
      expect(`${title}\n${introduction}\n${body}`).not.toMatch(/\[[^\]]*\]/);
    }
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
