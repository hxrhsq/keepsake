/**
 * What an owner's story takes with it into the family archive, and how it comes back.
 *
 * The rule: a sentence the owner left out never enters the archive, not even this owner-only
 * copy. So a story that went through "Before we write" is rebuilt here from a fixed list of
 * fields and from the sentences the owner kept. Nothing else is copied: not the object's turns,
 * which can repeat an answer, and no field that is added later until someone lists it here.
 */

import type { ConversationMessage, KeepsakeStory, OwnerChoice } from '../types/keepsake';
import { settleStatements } from './beforeWeWrite';
import { listOwnerStatements, type OwnerStatement } from './ownerWords';
import { splitStorySentences } from './sentenceSplitter';

/** The sentences the owner kept or reworded, or null for a story written without that step. */
export function keptStatements(story: KeepsakeStory): OwnerStatement[] | null {
  if (story.ownerStatements) return story.ownerStatements;
  // Choices without their result: work the result out again rather than copy everything.
  if (story.ownerChoices) {
    return settleStatements({ messages: story.conversation ?? [], note: story.ownerNote }, story.ownerChoices);
  }
  return null;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Joins sentences so that reading them again finds the same ones. */
function joinSentences(statements: OwnerStatement[]): string {
  return statements.reduce((all, { text }) => {
    if (!all) return text;
    return `${all}${/[.!?\u2026]["'\u201d\u2019)\]]*$/.test(all) ? ' ' : '\n'}${text}`;
  }, '');
}

/** The owner's answers with only what they kept. Built from the kept sentences, never by cutting the original. */
function keptMessages(conversation: ConversationMessage[], kept: OwnerStatement[]): ConversationMessage[] {
  return conversation.flatMap(({ id, sender, timestamp }) => {
    if (sender !== 'person') return [];
    const text = joinSentences(kept.filter((s) => s.messageId === id));
    return text ? [{ id, sender, timestamp, text }] : [];
  });
}

/**
 * The kept sentences under the ids they get when the kept answers are read again. Rewording can
 * have turned one sentence into several; each of those stays marked as reworded.
 */
function reread(kept: OwnerStatement[], messages: ConversationMessage[], note: string): OwnerStatement[] {
  const waiting = listOwnerStatements(messages, note);
  return kept.flatMap((statement) => {
    const parts: OwnerStatement[] = [];
    let rest = squash(statement.text);
    while (rest) {
      const at = waiting.findIndex((s) => s.messageId === statement.messageId);
      if (at < 0 || !rest.startsWith(squash(waiting[at].text))) break;
      const [part] = waiting.splice(at, 1);
      rest = rest.slice(squash(part.text).length).trim();
      parts.push({ ...part, source: statement.source, reasons: statement.reasons });
    }
    return parts.length > 0 && !rest ? parts : [statement];
  });
}

const sentencesOf = (...texts: string[]) => texts.flatMap((text) => splitStorySentences(text).map((s) => s.text));

/**
 * The earlier card text is only needed to tell which sentences the owner has not changed, so
 * only sentences that are still on the card are kept.
 */
function keptTextBeforeEdits(story: KeepsakeStory): KeepsakeStory['textBeforeEdits'] {
  const before = story.textBeforeEdits;
  if (!before) return undefined;
  const onCard = new Set(sentencesOf(story.introduction, story.body));
  const stillThere = (text: string) => sentencesOf(text).filter((s) => onCard.has(s)).join('\n');
  return {
    objectName: story.objectName,
    introduction: stillThere(before.introduction),
    body: stillThere(before.body),
    ...(before.hadEarlierEdits ? { hadEarlierEdits: true } : {}),
  };
}

/** The owner-only copy, without the picture (stored apart) or this browser's sync details. */
export function buildSnapshot(story: KeepsakeStory): Partial<KeepsakeStory> {
  const kept = keptStatements(story);
  if (!kept) {
    const copy: Partial<KeepsakeStory> = { ...story };
    delete copy.imageUrl;
    delete copy.cloudImageKey;
    delete copy.cloudSyncedAt;
    return JSON.parse(JSON.stringify(copy)) as Partial<KeepsakeStory>;
  }

  const conversation = keptMessages(story.conversation ?? [], kept);
  const ownerNote = joinSentences(kept.filter((s) => !s.messageId));
  const statements = reread(kept, conversation, ownerNote);
  const snapshot: Partial<KeepsakeStory> = {
    id: story.id,
    objectId: story.objectId,
    objectName: story.objectName,
    title: story.title,
    introduction: story.introduction,
    body: story.body,
    people: story.people,
    places: story.places,
    createdAt: story.createdAt,
    updatedAt: story.updatedAt,
    engineMode: story.engineMode,
    hasManualEdits: story.hasManualEdits,
    isDemo: story.isDemo,
    demoDisclosure: story.demoDisclosure,
    conversation,
    ownerNote: ownerNote || undefined,
    ownerStatements: statements.map(({ id, source, messageId, text, reasons }) => ({ id, source, messageId, text, reasons })),
    // Only so that a reworded sentence still reads as reworded if the story is written again.
    ownerChoices: statements
      .filter((s) => s.source === 'edited')
      .map((s) => ({ statementId: s.id, messageId: s.messageId, original: s.text, action: 'edit', edited: s.text })),
    photoObservations: story.photoObservations?.filter((p) => p.status !== 'dismissed'),
    textBeforeEdits: keptTextBeforeEdits(story),
  };
  // Also drops the fields that are undefined.
  return JSON.parse(JSON.stringify(snapshot)) as Partial<KeepsakeStory>;
}

/** True for a card that came from the archive with the kept sentences instead of the whole interview. */
export function hasOnlyKeptSentences(story: KeepsakeStory): boolean {
  return Boolean(story.ownerStatements) && !(story.conversation ?? []).some((m) => m.sender === 'object');
}

/**
 * Puts an archive version that has only the kept sentences back together with the interview in
 * this browser, so that replacing the older card doesn't lose the interview. What the archive
 * no longer has becomes a left-out choice here: another device took it out on purpose.
 */
export function rejoinInterview(browserCopy: KeepsakeStory, archived: KeepsakeStory): KeepsakeStory {
  const interview = browserCopy.conversation ?? [];
  if (!archived.ownerStatements || !interview.some((m) => m.sender === 'object')) return archived;

  const waiting = [...archived.ownerStatements];
  const takeAll = (test: (s: OwnerStatement) => boolean): OwnerStatement[] => {
    const taken = waiting.filter(test);
    for (const s of taken) waiting.splice(waiting.indexOf(s), 1);
    return taken;
  };
  const ownerNote = browserCopy.ownerNote ?? archived.ownerNote;
  const said = listOwnerStatements(interview, ownerNote);
  const sameHere = new Map(
    said.flatMap((s) => {
      const at = waiting.findIndex((w) => w.source !== 'edited' && w.messageId === s.messageId && w.text === s.text);
      return at < 0 ? [] : [[s, waiting.splice(at, 1)[0]] as const];
    })
  );

  const settled: OwnerStatement[] = [];
  const choices: OwnerChoice[] = [];
  for (const s of said) {
    const same = sameHere.get(s);
    if (same) {
      settled.push({ ...same, id: s.id });
      continue;
    }
    const choice = { statementId: s.id, messageId: s.messageId, original: s.text };
    const wording = browserCopy.ownerChoices?.find((c) => c.messageId === s.messageId && c.original === s.text)?.edited;
    // The same new wording as here, or else whatever was reworded in this answer on the other device.
    const reworded =
      (wording && takeAll((w) => w.messageId === s.messageId && w.source === 'edited' && squash(wording).includes(squash(w.text)))) || [];
    if (reworded.length === 0) reworded.push(...takeAll((w) => w.messageId === s.messageId && w.source === 'edited'));
    if (reworded.length === 0) {
      choices.push({ ...choice, action: 'leave-out' });
      continue;
    }
    const edited = joinSentences(reworded);
    settled.push({ ...reworded[0], id: s.id, text: edited });
    choices.push({ ...choice, action: 'edit', edited });
  }

  return {
    ...archived,
    conversation: interview,
    ownerNote,
    ownerStatements: [...settled, ...waiting],
    ownerChoices: choices,
  };
}
