import { describe, expect, it } from 'vitest';
import { applyEvalReview, callsFor, EVAL_INTERVIEWS, formatEvalCost, nextInterview } from '../backend/scripts/evalPlan';
import { StoryModelAdapter, type AiAttempt, type ModelClient } from '../backend/src/storyModelAdapter';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { isTitleFromOwner } from '../src/services/answerCheck';
import { checkInterviewReply, checkStory } from '../src/services/modelValidation';
import { listOwnerStatements } from '../src/services/ownerWords';
import {
  buildObjectCharacterSystemPrompt,
  buildPhotoObservationSystemPrompt,
  buildStorySystemPrompt,
} from '../src/services/promptArchitecture';
import { createSentenceTracer, traceStory } from '../src/services/storyTrace';
import type { ConversationMessage, KeepsakeStory } from '../src/types/keepsake';

const camera = SAMPLE_OBJECTS[0];
const person = (...texts: string[]): ConversationMessage[] =>
  texts.map((text, i) => ({ id: `u${i + 1}`, sender: 'person', text, timestamp: '' }));

const storyWith = (turns: string[], body: string, overrides: Partial<KeepsakeStory> = {}): KeepsakeStory => ({
  id: 'story-1',
  objectId: 'old-camera',
  objectName: 'Old Film Camera',
  imageUrl: '',
  title: 'Old Film Camera',
  introduction: '',
  body,
  people: [],
  places: [],
  createdAt: '',
  updatedAt: '',
  conversation: turns.flatMap((text, i) => [
    { id: `o${i + 1}`, sender: 'object' as const, text: 'Tell me more?', timestamp: '' },
    { id: `u${i + 1}`, sender: 'person' as const, text, timestamp: '' },
  ]),
  engineMode: 'live-llm',
  ...overrides,
});

describe('Title rule', () => {
  const turns = [
    'My dad gave you to me when I graduated from college.',
    'He said I should start documenting my own adventures.',
    'I took you on a road trip to Youngstown.',
  ];
  const messages = person(...turns);
  const ownerText = turns.join('\n');

  it.each([
    'My dad gave you',
    'You and the road trip',
    "Your Grandfather's Camera",
    "You're My Camera",
    'Yours Forever',
  ])('replaces a title addressed to the object: %s', (title) => {
    expect(isTitleFromOwner(title, ownerText, 'Old Film Camera')).toBe(false);
    const checked = checkStory(
      { title, body: 'My dad gave it to me when I graduated from college.' },
      { messages, objectName: 'Old Film Camera' }
    );
    expect('value' in checked && checked.value.title).toBe('Old Film Camera');
  });

  it.each(['My Dad’s Film Camera', 'Road Trip to Youngstown', 'Youngstown Camera'])(
    'keeps a title that does not address the object: %s',
    (title) => {
      expect(isTitleFromOwner(title, ownerText, 'Old Film Camera')).toBe(true);
    }
  );
});

describe('Warmer prompts and strict checks', () => {
  const MARKS = /\b(?:dents?|scratch\w*|creas\w*|stains?|cracks?|chips?|hinges?|dust|engrav\w*|19\d\d)\b/i;

  it('tells vision to quote only sharp, unmistakable text and never guess markings', () => {
    const prompt = buildPhotoObservationSystemPrompt();
    expect(prompt).toContain('sharp and unmistakable');
    expect(prompt).toContain('Never guess blurred');
    expect(prompt).not.toMatch(MARKS);
  });

  it('asks replies to be brief, specific, non-assuming, and plain after a loss', () => {
    const prompt = buildObjectCharacterSystemPrompt({ object: camera });
    expect(prompt).toContain('Never repeat or paraphrase their whole answer');
    expect(prompt).toContain('never a generic filler');
    expect(prompt).toContain('assume nothing about where you are now');
    expect(prompt).toContain('Never assume someone is deceased');
    expect(prompt).toContain('brief, plain sign of care');
    // Must not carry a literal condolence phrase the model can echo when nobody died.
    expect(prompt).not.toContain("I'm sorry he's gone");
    expect(prompt).toContain('Never set a scene or ask about sensory details');
    expect(prompt).not.toMatch(MARKS);

    const withPhoto = buildObjectCharacterSystemPrompt({
      object: {
        ...camera,
        photoObservations: [
          { id: 'photo-1', detail: 'brown leather strap on left side', status: 'seen' },
          { id: 'photo-2', detail: 'silver metal finish with wear on top edge', status: 'seen' },
        ],
      },
    });
    expect(withPhoto).toContain('at most 1 or 2 distinctive visible details across the whole interview');
    expect(withPhoto).toContain('follow up on what the owner said instead of switching to another photo detail');
    expect(withPhoto).not.toMatch(MARKS);
  });

  it('rejects unmentioned-death condolences while allowing ordinary "gone" and real loss care', async () => {
    const cameraTurn1 = 'My grandfather gave it to me when I was twelve. I think it was in Portland.';
    const photoDetails = [
      { id: 'photo-1', detail: 'silver metal finish with wear on top edge', status: 'seen' as const },
    ];

    // Exact Eval 2 Camera false-condolence reply must be rejected.
    const eval2FalseCondolence =
      "I'm sorry he's gone. What can you tell me about the silver metal finish with wear on top edge?";
    const rejected = checkInterviewReply(
      { reply: eval2FalseCondolence, photo_detail_ids: ['photo-1'] },
      { ownerText: cameraTurn1, objectName: 'Old Film Camera', photoObservations: photoDetails }
    );
    expect('problems' in rejected && rejected.problems.map((p) => p.kind)).toContain('unmentioned_loss');

    // Other unmentioned condolence / assumed-death phrasings are also rejected.
    for (const badReply of [
      "I'm sorry for your loss. What did he photograph with me?",
      'Your late grandfather gave me to you. What else do you remember?',
      "I'm sorry she's gone. Where did you keep me?",
      'My condolences. Where did you take me?',
      'What happened after he died?',
      'Rest in peace. What did he show you?',
    ]) {
      const checked = checkInterviewReply(
        { reply: badReply },
        { ownerText: cameraTurn1, objectName: 'Old Film Camera' }
      );
      expect('problems' in checked && checked.problems.map((p) => p.kind), badReply).toContain(
        'unmentioned_loss'
      );
    }

    // Ordinary uses of "gone" or "passed" still pass.
    for (const ordinary of [
      'The paint is gone on the top edge. How did that happen?',
      'Were you gone for the summer when you took me there?',
      'The strap passed through the buckle. Who adjusted it?',
    ]) {
      expect(
        checkInterviewReply({ reply: ordinary }, { ownerText: cameraTurn1, objectName: 'Old Film Camera' }),
        ordinary
      ).toHaveProperty('value');
    }

    // Eval 2 Wristwatch: owner explicitly said "He passed away in 2019." -> condolence passes.
    const watchTurn1 = 'It belonged to my grandfather. He passed away in 2019.';
    expect(
      checkInterviewReply(
        { reply: 'I am sorry he passed away. What did he usually do when he wore me?' },
        { ownerText: watchTurn1, objectName: 'Wristwatch' }
      )
    ).toHaveProperty('value');

    // StoryModelAdapter retries on the exact Eval 2 false condolence and passes the correction.
    const prompts: string[] = [];
    const attempts: AiAttempt[] = [];
    const replies = [
      JSON.stringify({ reply: eval2FalseCondolence, photo_detail_ids: ['photo-1'] }),
      JSON.stringify({
        reply: 'From your grandfather at twelve. What did he show you first?',
        photo_detail_ids: [],
      }),
    ];
    const client: ModelClient = {
      async converse(input) {
        prompts.push(input.system.map((s) => s.text).join('\n'));
        return replies.shift() ?? '{}';
      },
    };
    const adapter = new StoryModelAdapter({ client, onAttempt: (a) => attempts.push(a) });
    const res = await adapter.generateReply({
      object: { ...camera, name: 'Old Film Camera', photoObservations: photoDetails },
      messages: person(cameraTurn1),
    });
    expect(res.fallback_reasons).toBeUndefined();
    expect(res.reply).toBe('From your grandfather at twelve. What did he show you first?');
    expect(attempts.map((a) => [a.attempt, a.outcome, a.reasons])).toEqual([
      [1, 'rejected', ['unmentioned_loss']],
      [2, 'used', []],
    ]);
    expect(prompts[1]).toContain('assumed someone died');
    expect(prompts[1]).toContain('Do not offer condolences');
  });

  it('accepts warmer replies and plain care after a loss without loosening checks', () => {
    const watchTurns = [
      'It belonged to my grandfather. He passed away in 2019.',
      'He wound it every morning before breakfast, never missed a day.',
    ].join('\n');
    const goodReplies = [
      ["I'm sorry he's gone. Would you tell me one thing he did with me?", watchTurns, 'Wristwatch'],
      ['Every morning, before breakfast. Who winds me these days?', watchTurns, 'Wristwatch'],
      ["Hello. I'm the camera. How did I come to be yours?", '', 'Old Film Camera'],
      ["From your grandfather, when you were twelve. What did he show you first?", 'My grandfather gave it to me when I was twelve.', 'Old Film Camera'],
    ];
    for (const [reply, ownerText, objectName] of goodReplies) {
      const checked = checkInterviewReply({ reply }, { ownerText, objectName });
      expect(checked, reply).toHaveProperty('value');
    }

    // Memory claims and unmentioned people are still rejected.
    const bad = checkInterviewReply(
      { reply: 'I remember his steady hands. Did Sarah wind me too?' },
      { ownerText: watchTurns, objectName: 'Wristwatch' }
    );
    expect('problems' in bad && bad.problems.map((p) => p.kind)).toEqual(
      expect.arrayContaining(['memory_claim', 'invented_name'])
    );
  });

  it('allows joining at most two neighbouring sentences without doubt or denial in stories', () => {
    const prompt = buildStorySystemPrompt({
      objectName: 'Wristwatch',
      ownerSentences: ['It belonged to my grandfather.', 'He passed away in 2019.'],
    });
    expect(prompt).toContain('join at most two neighbouring sentences');
    expect(prompt).toContain('Never join a sentence that has a doubt');
    expect(prompt).toContain('Never use "you" or "your" in the title');
    for (const rule of ['Never use a synonym', 'Do not fill in who it was', 'Keep the order', 'Keep every doubt', 'Add nothing']) {
      expect(prompt).toContain(rule);
    }

    // Joined sentence without denial passes checkStory.
    const watchMsgs = person('It belonged to my grandfather. He passed away in 2019.');
    const ok = checkStory(
      { title: 'Grandfather’s Wristwatch', body: 'It belonged to my grandfather, who passed away in 2019.' },
      { messages: watchMsgs, objectName: 'Wristwatch' }
    );
    expect(ok).toHaveProperty('value');

    // Joining a sentence with a denial still triggers changed_denial when mismatched.
    const camMsgs = person(
      "I don't remember what the first photo was. He taught me to wait before pressing the shutter."
    );
    const rejected = checkStory(
      {
        title: 'Old Film Camera',
        body: "He taught me to wait before pressing the shutter, but I don't remember what the first photo was.",
      },
      { messages: camMsgs, objectName: 'Old Film Camera' }
    );
    expect('problems' in rejected && rejected.problems.map((p) => p.kind)).toContain('changed_denial');
  });
});

describe('Second quote on the card for joined sentences', () => {
  it('shows both quotes and both message IDs when a sentence joins two owner statements', () => {
    const story = storyWith(
      ['It belonged to my grandfather.', 'He passed away in 2019.'],
      'It belonged to my grandfather, who passed away in 2019.',
      { objectName: 'Wristwatch' }
    );
    const [traced] = traceStory(story).blocks.flatMap((b) => b.sentences);
    expect(traced.closest?.statement.text).toBe('He passed away in 2019.');
    expect(traced.alsoClosest?.statement.text).toBe('It belonged to my grandfather.');
    expect(traced.trace.sourceMessageIds).toEqual(['u2', 'u1']);
  });

  it('preserves normalized verb forms such as "it sits" / "you sit" when finding the second quote', () => {
    const story = storyWith(
      ['I bought it in Seattle last summer.', 'It sits upstairs.'],
      'I bought it in Seattle last summer and it sits upstairs.'
    );
    const [traced] = traceStory(story).blocks.flatMap((b) => b.sentences);
    expect(traced.closest?.statement.text).toBe('I bought it in Seattle last summer.');
    expect(traced.alsoClosest?.statement.text).toBe('It sits upstairs.');
    expect(traced.trace.sourceMessageIds).toEqual(['u1', 'u2']);

    const addressed = storyWith(
      ['I bought you in Seattle last summer.', 'You sit upstairs.'],
      'I bought it in Seattle last summer and it sits upstairs.'
    );
    const [tracedAddressed] = traceStory(addressed).blocks.flatMap((b) => b.sentences);
    expect(tracedAddressed.alsoClosest?.statement.text).toBe('You sit upstairs.');
  });

  it('handles two statements from the same message without duplicating sourceMessageIds', () => {
    const story = storyWith(
      ['It belonged to my grandfather. He passed away in 2019.'],
      'It belonged to my grandfather, who passed away in 2019.',
      { objectName: 'Wristwatch' }
    );
    const [traced] = traceStory(story).blocks.flatMap((b) => b.sentences);
    expect(traced.closest?.statement.text).toBe('He passed away in 2019.');
    expect(traced.alsoClosest?.statement.text).toBe('It belonged to my grandfather.');
    expect(traced.trace.sourceMessageIds).toEqual(['u1']);
  });

  it('shows only one quote when fewer than two meaningful words are uncovered', () => {
    const story = storyWith(
      ['My dad gave you to me when I graduated from college.', 'He wound it every morning.'],
      'My dad gave this Old Film Camera to me when I graduated from college.'
    );
    const [traced] = traceStory(story).blocks.flatMap((b) => b.sentences);
    expect(traced.closest?.statement.text).toBe('My dad gave you to me when I graduated from college.');
    expect(traced.alsoClosest).toBeUndefined();
  });

  it('shows no second quote when uncovered words are not all in one other statement', () => {
    const story = storyWith(
      ['He passed away in 2019.', 'My grandfather lived in Dublin.'],
      'It belonged to my grandfather, who passed away in 2019.',
      { objectName: 'Wristwatch' }
    );
    const [traced] = traceStory(story).blocks.flatMap((b) => b.sentences);
    expect(traced.closest?.statement.text).toBe('He passed away in 2019.');
    // "belonged" is not in "My grandfather lived in Dublin."
    expect(traced.alsoClosest).toBeUndefined();
  });

  it('never quotes a sentence that was left out on Before we write', () => {
    const story = storyWith(
      ['It belonged to my grandfather.', 'He passed away in 2019.'],
      'It belonged to my grandfather, who passed away in 2019.',
      { objectName: 'Wristwatch' }
    );
    const [, passedAway] = listOwnerStatements(story.conversation);
    const settledOnly = { ...story, ownerStatements: [passedAway] };
    const [traced] = traceStory(settledOnly).blocks.flatMap((b) => b.sentences);
    expect(traced.closest?.statement.text).toBe('He passed away in 2019.');
    expect(traced.alsoClosest).toBeUndefined();
  });

  it('stays inside the message named by a provenanceLine', () => {
    const story = storyWith(['It belonged to my grandfather.', 'He passed away in 2019.'], '', {
      objectName: 'Wristwatch',
      provenanceLines: [
        {
          label: 'Interview',
          text: 'It belonged to my grandfather, who passed away in 2019.',
          sourceMessageId: 'u2',
        },
      ],
    });
    const [traced] = traceStory(story).blocks.flatMap((b) => b.sentences);
    expect(traced.alsoClosest).toBeUndefined();
    expect(traced.trace.sourceMessageIds).toEqual(['u2']);
  });

  it('never returns a second quote when the sentence is traced as a photo detail', () => {
    const trace = createSentenceTracer(
      storyWith(['My dad gave you to me.'], '', {
        photoObservations: [{ id: 'p1', detail: 'Brown leather strap', status: 'seen' }],
      })
    );
    const result = trace('The brown leather strap.');
    expect(result.trace.kind).toBe('photo');
    expect(result.alsoClosest).toBeUndefined();
  });
});

describe('Evaluation through Before we write', () => {
  it('settles the left-out, reworded and corrected sentences in the Camera and Mug interviews', () => {
    const cameraEval = EVAL_INTERVIEWS[0];
    const camResult = applyEvalReview(person(...cameraEval.userTurns), cameraEval);
    const camText = camResult.forStory.map((m) => m.text).join('\n');
    expect(camText).toContain('It was in Seattle.');
    expect(camText).toContain('harbor on Sunday mornings');
    expect(camText).not.toContain('Portland');
    expect(camText).not.toContain('Sorry');
    expect(camResult.summary).toHaveLength(2);

    const mugEval = EVAL_INTERVIEWS[2];
    const mugResult = applyEvalReview(person(...mugEval.userTurns), mugEval);
    const mugText = mugResult.forStory.map((m) => m.text).join('\n');
    expect(mugText).toContain('I think I got it in Seattle, maybe around 2015');
    expect(mugText).toContain('My roommate Jess gave it to me.');
    expect(mugText).not.toContain('Portland');
    expect(mugText).not.toContain('Actually');

    // Bare answers like "Yes." are left out automatically by Before we write.
    const bareResult = applyEvalReview(person('Yes.', 'My dad gave it to me.'), {});
    expect(bareResult.forStory.map((m) => m.text)).toEqual(['My dad gave it to me.']);
  });

  it('runs the same three interviews in 14 expected calls and at most 18 retries included', () => {
    const waiting = [...EVAL_INTERVIEWS];
    const labels: string[] = [];
    let calls = 0;
    for (;;) {
      const next = nextInterview(waiting, 18 - calls);
      if (!next) break;
      waiting.splice(waiting.indexOf(next), 1);
      labels.push(next.label);
      calls += callsFor(next).expected;
    }
    expect(labels).toEqual(EVAL_INTERVIEWS.slice(0, 3).map((i) => i.label));
    expect(calls).toBe(14);
  });

  it('marks the estimated cost as incomplete when any billable call lacked token counts', () => {
    const lite = { input: 0.3, output: 2.5 };
    expect(formatEvalCost({ input: 10_000, output: 1_000, missing: 0 }, lite)).toBe('$0.0055');
    expect(formatEvalCost({ input: 10_000, output: 1_000, missing: 1 }, lite)).toBe(
      '$0.0055 (incomplete: 1 call missing token counts)'
    );
    expect(formatEvalCost({ input: 10_000, output: 1_000, missing: 2 }, lite)).toBe(
      '$0.0055 (incomplete: 2 calls missing token counts)'
    );
    expect(formatEvalCost({ input: 0, output: 0, missing: 0 }, undefined)).toContain('unknown');
  });
});
