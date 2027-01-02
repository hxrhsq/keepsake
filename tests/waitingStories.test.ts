import { describe, expect, it } from 'vitest';
import { EXAMPLE_STORY } from '../src/data/exampleStory';
import { addWaitingStory, isSameVersion } from '../src/services/waitingStories';

const story = (id: string, title: string) => ({ ...EXAMPLE_STORY, id, title });

describe('Stories that finished while the owner was elsewhere', () => {
  it('keeps the first when a second one finishes', () => {
    const camera = story('story-a', 'The Old Camera');
    const mug = story('story-b', 'The Blue Mug');
    expect(addWaitingStory(addWaitingStory([], camera), mug)).toEqual([camera, mug]);
  });

  it('keeps only the newest version of one card', () => {
    const first = story('story-a', 'First try');
    const second = story('story-a', 'Second try');
    expect(addWaitingStory([first], second)).toEqual([second]);
  });

  it('recognises a card after it was synced, but not after it was rewritten', () => {
    const card = story('story-a', 'The Old Camera');
    expect(isSameVersion(card, { ...card, cloudSyncedAt: '2027-01-02T10:00:00Z' })).toBe(true);
    expect(isSameVersion(card, { ...card, updatedAt: '2027-01-02T10:00:00Z' })).toBe(false);
    expect(isSameVersion(card, null)).toBe(false);
  });
});
