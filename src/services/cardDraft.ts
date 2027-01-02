import type { KeepsakeStory } from '../types/keepsake';
import { rememberTextBeforeEdits } from './storyTrace';

/** What the owner has typed in the edit form of a card and not saved yet. */
export interface CardDraft {
  title: string;
  objectName: string;
  introduction: string;
  body: string;
  people: string;
  places: string;
}

export const draftOf = (story: KeepsakeStory): CardDraft => ({
  title: story.title,
  objectName: story.objectName,
  introduction: story.introduction ?? '',
  body: story.body ?? '',
  people: story.people.join(', '),
  places: story.places.join(', '),
});

/** An open form in which nothing was changed is nothing to lose. */
export const isDraftChanged = (draft: CardDraft, story: KeepsakeStory): boolean =>
  JSON.stringify(draft) !== JSON.stringify(draftOf(story));

const readList = (text: string) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** The card with the typed changes. A title, name or story cannot be empty, so those stay. */
export const applyDraft = (draft: CardDraft, story: KeepsakeStory): KeepsakeStory => ({
  ...story,
  title: draft.title.trim() || story.title,
  objectName: draft.objectName.trim() || story.objectName,
  introduction: draft.introduction.trim(),
  body: draft.body.trim() || story.body,
  people: readList(draft.people),
  places: readList(draft.places),
  hasManualEdits: true,
  textBeforeEdits: rememberTextBeforeEdits(story),
  updatedAt: new Date().toISOString(),
});
