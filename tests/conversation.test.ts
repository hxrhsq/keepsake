import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_OBJECTS } from '../src/data/sampleObjects';
import { CALM_FALLBACK_NOTICE, ResilientStoryEngine } from '../src/services/aiEngine';
import { ContextualSimulatedEngine } from '../src/services/contextualSimulator';
import { buildConversationMemoryState } from '../src/services/memoryExtractor';
import {
  containsFabricatedObjectMemoryClaim,
  validateConversationModelOutput,
} from '../src/services/modelValidation';
import { buildObjectCharacterSystemPrompt } from '../src/services/promptArchitecture';
import type { ConversationMessage } from '../src/types/keepsake';

const oldCamera = SAMPLE_OBJECTS[0];
const leatherJacket = SAMPLE_OBJECTS[1];

describe('Conversation Memory & Context Continuity', () => {
  it('does NOT mark a topic as answered just because the AI asked about it and the user said "I don\'t remember"', () => {
    const messages: ConversationMessage[] = [
      {
        id: 'm1',
        sender: 'object',
        text: 'Tell me... where did we go together?',
        timestamp: '2026-12-22T01:00:00Z',
      },
      {
        id: 'm2',
        sender: 'person',
        text: "I don't remember.",
        timestamp: '2026-12-22T01:01:00Z',
      },
    ];

    const state = buildConversationMemoryState(messages);
    expect(state.topicsIntroduced).toContain('places');
    expect(state.topicsAnswered).not.toContain('places');
    expect(state.latestUserAnsweredSubstantively).toBe(false);
    expect(state.unresolvedReferences.length).toBeGreaterThan(0);
  });

  it('tracks previous user answers and avoids repeating questions already asked', async () => {
    const simulator = new ContextualSimulatedEngine(0);
    const messages: ConversationMessage[] = [
      {
        id: 'm1',
        sender: 'object',
        text: "Well, look who's finally taking me out of the drawer.\n\nTell me... where did we go together?",
        timestamp: '2026-12-22T01:00:00Z',
      },
      {
        id: 'm2',
        sender: 'person',
        text: 'My dad gave you to me when I graduated from college.',
        timestamp: '2026-12-22T01:01:00Z',
      },
    ];

    const r1 = await simulator.generateNextReply({ object: oldCamera, messages });
    expect(r1.data.reply.toLowerCase()).toContain('your dad');

    const messagesTurn2: ConversationMessage[] = [
      ...messages,
      { id: 'm3', sender: 'object', text: r1.data.reply, timestamp: '2026-12-22T01:01:30Z' },
      {
        id: 'm4',
        sender: 'person',
        text: 'He said I should start documenting my own adventures.',
        timestamp: '2026-12-22T01:02:00Z',
      },
    ];

    const r2 = await simulator.generateNextReply({
      object: oldCamera,
      messages: messagesTurn2,
    });
    // Because "places" was NOT falsely marked answered by the opening question,
    // the camera naturally asks about adventures now.
    expect(r2.data.reply.toLowerCase()).toContain('adventures');
    expect(r2.data.reply).not.toBe(r1.data.reply);

    const messagesTurn3: ConversationMessage[] = [
      ...messagesTurn2,
      { id: 'm5', sender: 'object', text: r2.data.reply, timestamp: '2026-12-22T01:02:30Z' },
      {
        id: 'm6',
        sender: 'person',
        text: 'Yes. I took you on a road trip across California with my best friend.',
        timestamp: '2026-12-22T01:03:00Z',
      },
    ];

    const r3 = await simulator.generateNextReply({
      object: oldCamera,
      messages: messagesTurn3,
    });
    expect(r3.data.reply).toContain('California');
    expect(r3.data.detected_entities.people).toEqual(
      expect.arrayContaining(['My dad', 'My best friend'])
    );
    expect(r3.data.detected_entities.places).toContain('California');
  });

  it('passes object identity, personality traits, and full history to the AI backend', async () => {
    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}'));
      expect(payload.object.name).toBe('Leather Jacket');
      expect(payload.object.archetype).toBe('jacket');
      expect(payload.object.personalityTraits).toContain('confident');
      expect(payload.messages).toHaveLength(2);
      expect(payload.memoryState.entitiesConfirmed.places[0].value).toBe('Chicago');

      return new Response(
        JSON.stringify({
          reply: 'Chicago wind has a way of testing leather. Who were you meeting that night?',
          detected_entities: { people: [], places: ['Chicago'], events: [] },
          emotional_tone: 'nostalgic',
          suggested_follow_up: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const engine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.com/prod',
      fetchImpl: mockFetch as unknown as typeof fetch,
      simulatorDelayMs: 0,
    });

    const messages: ConversationMessage[] = [
      { id: 'm1', sender: 'object', text: 'Do you remember the first time you wore me?', timestamp: '2026-12-22T01:00:00Z' },
      { id: 'm2', sender: 'person', text: 'My first winter in Chicago.', timestamp: '2026-12-22T01:01:00Z' },
    ];

    const res = await engine.generateNextReply({ object: leatherJacket, messages });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(res.activeMode).toBe('live-llm');
    expect(res.data.reply).toContain('Chicago');
  });

  it('triggers graceful fallback with calm notice when remote AI fails, times out, or returns malformed JSON', async () => {
    const failingFetch = vi.fn(async () => new Response('Internal Server Error', { status: 500 }));
    const engine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.com/prod',
      fetchImpl: failingFetch as unknown as typeof fetch,
      simulatorDelayMs: 0,
    });

    const messages: ConversationMessage[] = [
      { id: 'm1', sender: 'object', text: 'Where did we go together?', timestamp: '2026-12-22T01:00:00Z' },
      { id: 'm2', sender: 'person', text: 'We drove up to Oregon.', timestamp: '2026-12-22T01:01:00Z' },
    ];

    const res = await engine.generateNextReply({ object: oldCamera, messages });
    expect(res.activeMode).toBe('fallback-simulation');
    expect(res.fallbackNotice).toBe(CALM_FALLBACK_NOTICE);
    expect(res.data.reply).toContain('Oregon');

    // Also test malformed JSON response triggers fallback
    const malformedFetch = vi.fn(async () => new Response('not-json {{{', { status: 200 }));
    const engine2 = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.com/prod',
      fetchImpl: malformedFetch as unknown as typeof fetch,
      simulatorDelayMs: 0,
    });
    const res2 = await engine2.generateNextReply({ object: oldCamera, messages });
    expect(res2.activeMode).toBe('fallback-simulation');
    expect(res2.fallbackNotice).toBe(CALM_FALLBACK_NOTICE);

    // Also test request timeout triggers calm fallback cleanly
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        })
    );
    const timeoutEngine = new ResilientStoryEngine({
      apiBaseUrl: 'https://api.example.com/prod',
      timeoutMs: 25,
      fetchImpl: hangingFetch as unknown as typeof fetch,
      simulatorDelayMs: 0,
    });
    const res3 = await timeoutEngine.generateNextReply({ object: oldCamera, messages });
    expect(res3.activeMode).toBe('fallback-simulation');
    expect(res3.fallbackNotice).toBe(CALM_FALLBACK_NOTICE);
    expect(res3.data.reply).toContain('Oregon');
  });

  it('rejects fabricated object memory claims about unmentioned places and builds grounded system prompts', () => {
    const transcript = 'I bought you at a flea market in Austin.';
    const fabricated = 'I remember the night we went to Paris together in the rain.';
    expect(containsFabricatedObjectMemoryClaim(fabricated, transcript)).toBe(true);
    expect(
      validateConversationModelOutput(
        JSON.stringify({
          reply: fabricated,
          detected_entities: { people: [], places: ['Paris'], events: [] },
          emotional_tone: 'nostalgic',
          suggested_follow_up: false,
        }),
        transcript
      )
    ).toBeNull();

    const prompt = buildObjectCharacterSystemPrompt({ object: oldCamera });
    expect(prompt).toContain('Old Camera');
    expect(prompt).toContain('curious, observant, adventurous');
    expect(prompt).toContain('NEVER claim to remember an event the user has not explicitly described');
  });
});
