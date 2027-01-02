import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from '../src/types/keepsake';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import { textContainsPhrase } from '../src/services/evidence';
import { extractConfirmedMemoryRecord } from '../src/services/memoryExtractor';
import { splitStorySentences } from '../src/services/sentenceSplitter';
import { CONVERSATION_SCENARIOS } from './fixtures/conversationScenarios';

/**
 * P1 · Three reference scenarios, run end-to-end through the local engine.
 * (The same fixtures are used against the real model by backend/scripts/model-eval.ts.)
 */
describe('P1 · Reference conversation scenarios (Local Simulation Mode)', () => {
  for (const scenario of CONVERSATION_SCENARIOS) {
    it(scenario.label, async () => {
      const engine = new ContextualSimulatedEngine(0);
      const messages: ConversationMessage[] = [];
      const opening = await engine.getOpeningGreeting(scenario.object);
      messages.push({ id: 'o0', sender: 'object', text: opening.data.reply, timestamp: '' });

      const replies: string[] = [opening.data.reply];
      for (let i = 0; i < scenario.userTurns.length; i++) {
        messages.push({ id: `u${i + 1}`, sender: 'person', text: scenario.userTurns[i], timestamp: '' });
        const result = await engine.generateNextReply({ object: scenario.object, messages });
        const reply = result.data.reply;
        // One meaningful question at a time
        expect((reply.match(/\?/g) ?? []).length).toBeLessThanOrEqual(1);
        // Never repeats itself
        expect(replies).not.toContain(reply);
        replies.push(reply);
        messages.push({ id: `o${i + 1}`, sender: 'object', text: reply, timestamp: '' });
      }

      const record = extractConfirmedMemoryRecord(messages);
      const confirmedPeople = record.confirmedPeople.map((f) => f.value.toLowerCase());
      const confirmedPlaces = record.confirmedLocations.map((f) => f.value.toLowerCase());
      for (const person of scenario.expectedPeople) expect(confirmedPeople).toContain(person.toLowerCase());
      for (const place of scenario.expectedPlaces) expect(confirmedPlaces).toContain(place.toLowerCase());

      const confirmedValues = [
        ...record.confirmedPeople,
        ...record.confirmedLocations,
        ...record.confirmedDates,
        ...record.confirmedEvents,
      ].map((f) => f.value.toLowerCase());
      for (const value of scenario.mustNotBeConfirmed) {
        expect(confirmedValues.some((v) => v.includes(value.toLowerCase()))).toBe(false);
      }

      const story = (await engine.synthesizeStory({ object: scenario.object, messages })).data;
      const said = scenario.userTurns.join('\n');
      for (const forbidden of scenario.forbiddenInStory) {
        // The owner's own sentences stay, but a corrected place is not listed on the card.
        if (!textContainsPhrase(said, forbidden)) {
          expect(textContainsPhrase(story.body, forbidden)).toBe(false);
        }
        expect(textContainsPhrase([story.title, ...story.people, ...story.places].join('\n'), forbidden)).toBe(false);
      }
      expect(story.title).toBe(`The ${scenario.object.name}`);
      // Every sentence is there, except a "Yes." at the start. Short answers share a paragraph.
      const count = (text: string) => splitStorySentences(text).length;
      expect(count(story.body)).toBe(scenario.userTurns.reduce((sum, turn) => sum + count(turn.replace(/^Yes\. /, '')), 0));
    });
  }

  it('acknowledges uncertainty and keeps the loss conversation gentle', async () => {
    const engine = new ContextualSimulatedEngine(0);
    const mug = CONVERSATION_SCENARIOS[2];
    const mugReply = await engine.generateNextReply({
      object: mug.object,
      messages: [{ id: 'u1', sender: 'person', text: mug.userTurns[1], timestamp: '' }],
    });
    expect(mugReply.data.reply).toMatch(/possibly|half-remembered/i);

    const watch = CONVERSATION_SCENARIOS[1];
    const msgs: ConversationMessage[] = [];
    for (let i = 0; i < 2; i++) {
      msgs.push({ id: `u${i}`, sender: 'person', text: watch.userTurns[i], timestamp: '' });
      const r = await engine.generateNextReply({ object: watch.object, messages: msgs });
      msgs.push({ id: `o${i}`, sender: 'object', text: r.data.reply, timestamp: '' });
      expect(r.data.reply).not.toMatch(/where were you living/i);
    }
  });
});
