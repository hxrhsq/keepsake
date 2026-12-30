import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  EngineActionResult,
  KeepsakeObject,
  KeepsakeStory,
  StoryEngineProvider,
  StructuredConversationResponse,
} from '../types/keepsake';
import {
  ContextualSimulatedEngine,
  synthesizeGroundedStoryFromRecord,
} from './contextualSimulator';
import {
  buildConversationMemoryState,
  extractConfirmedMemoryRecord,
} from './memoryExtractor';
import {
  buildUserMessageEvidence,
  validateConfirmedMemoryRecord,
  validateConversationModelOutput,
  validateStorySynthesisOutput,
} from './modelValidation';
import { verifyStoryAgainstRecord } from './storyVerifier';
import { getObjectPersonality } from './promptArchitecture';

export const CALM_FALLBACK_NOTICE =
  'AI connection timed out—switched to local demo mode so you can keep going without losing this conversation.';

export interface BackendAdapterOptions {
  apiBaseUrl: string;
  timeoutMs?: number;
  storyTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Lambda Timeout is 25s and API Gateway HTTP API integration timeout cap is 30s.
 * Frontend budgets exceed Lambda's 25s so the client does not abort at 15s while
 * Lambda (and Bedrock billing) continues running in the background.
 */
export const DEFAULT_CONVERSATION_TIMEOUT_MS = 26_000;
export const DEFAULT_STORY_TIMEOUT_MS = 28_000;

const CLIENT_MAX_MESSAGES = 30;
const CLIENT_MAX_MESSAGE_CHARS = 1500;

/** Sliding window matching backend request bounds (30 messages x 1500 chars < 64 KB). */
export function fitMessagesForBackend(messages: ConversationMessage[]): ConversationMessage[] {
  return messages.slice(-CLIENT_MAX_MESSAGES).map((m) => ({
    ...m,
    text: m.text.length > CLIENT_MAX_MESSAGE_CHARS ? m.text.slice(0, CLIENT_MAX_MESSAGE_CHARS) : m.text,
  }));
}

/**
 * Frontend client for the Keepsake backend API (AWS API Gateway + Lambda + Bedrock).
 *
 * Security guarantee:
 * - Never reads or transmits model API keys or AWS credentials from the browser.
 * - All LLM credentials and IAM permissions live exclusively on the backend.
 */
export class BackendStoryAdapter {
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly storyTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BackendAdapterOptions) {
    this.apiBaseUrl = options.apiBaseUrl.replace(/\/$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CONVERSATION_TIMEOUT_MS;
    this.storyTimeoutMs = options.storyTimeoutMs ?? options.timeoutMs ?? DEFAULT_STORY_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async postJson<T>(
    path: string,
    payload: unknown,
    timeoutMs: number = this.timeoutMs
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Backend request failed (${response.status})`);
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private buildObjectPayload(object: KeepsakeObject) {
    const personality = getObjectPersonality(object);
    return {
      id: object.id,
      name: object.name,
      subtitle: object.subtitle,
      archetype: object.archetype,
      categoryLabel: personality.categoryLabel,
      personalityTraits: personality.traits,
      userDescription: object.userDescription,
    };
  }

  async requestOpening(object: KeepsakeObject): Promise<StructuredConversationResponse> {
    const raw = await this.postJson<unknown>('/opening', {
      object: this.buildObjectPayload(object),
      language: 'en',
    });
    const validated = validateConversationModelOutput(raw, '', object.name);
    if (!validated) {
      throw new Error('Invalid opening response from AI backend');
    }
    return validated;
  }

  async requestReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState: ConversationMemoryState;
  }): Promise<StructuredConversationResponse> {
    const outboundMessages = fitMessagesForBackend(params.messages);
    const userTranscript = outboundMessages
      .filter((m) => m.sender === 'person')
      .map((m) => m.text)
      .join(' ');

    const raw = await this.postJson<unknown>('/reply', {
      object: this.buildObjectPayload(params.object),
      messages: outboundMessages,
      language: 'en',
    });

    const validated = validateConversationModelOutput(raw, userTranscript, params.object.name);
    if (!validated) {
      throw new Error('Invalid reply response from AI backend');
    }
    return validated;
  }

  async requestFactExtraction(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<ConfirmedMemoryRecord> {
    const outboundMessages = fitMessagesForBackend(params.messages);
    const userMessageEvidence = buildUserMessageEvidence(outboundMessages);
    const raw = await this.postJson<unknown>(
      '/story/extract',
      {
        object: this.buildObjectPayload(params.object),
        messages: outboundMessages,
      },
      this.storyTimeoutMs
    );
    const validated = validateConfirmedMemoryRecord(raw, userMessageEvidence);
    if (!validated) {
      throw new Error('Invalid Stage A memory extraction response');
    }
    return validated;
  }

  async requestStorySynthesis(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryRecord: ConfirmedMemoryRecord;
  }): Promise<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>> {
    const raw = await this.postJson<unknown>(
      '/story/synthesize',
      {
        object: this.buildObjectPayload(params.object),
        memoryRecord: params.memoryRecord,
      },
      this.storyTimeoutMs
    );
    const validated = validateStorySynthesisOutput(raw, params.memoryRecord);
    if (!validated) {
      throw new Error('Invalid Stage B story synthesis response');
    }

    // Independent client-side check: never show a story with unsourced specifics.
    const verification = verifyStoryAgainstRecord(validated, params.memoryRecord, params.object.name, {
      extraUserText: params.object.userDescription,
    });
    if (!verification.passed) {
      throw new Error('Stage B story failed evidence verification');
    }

    return {
      objectId: params.object.id,
      objectName: params.object.name,
      imageUrl: params.object.imageUrl,
      title: validated.title,
      introduction: validated.introduction,
      body: validated.body,
      people: validated.people,
      places: validated.places,
      conversation: params.messages,
      engineMode: 'live-llm',
      memoryRecord: params.memoryRecord,
      verification,
    };
  }
}

/**
 * Dual-mode orchestrator:
 * - Uses Real AI mode when a backend API base URL is configured.
 * - Automatically falls back to ContextualSimulatedEngine on timeout, network failure,
 *   or malformed model output without interrupting the user or falsely claiming live AI.
 */
export class ResilientStoryEngine implements StoryEngineProvider {
  readonly configuredMode: 'live-llm' | 'contextual-simulation';
  readonly providerLabel: string;
  private readonly backendAdapter: BackendStoryAdapter | null;
  private readonly fallbackSimulator: ContextualSimulatedEngine;

  constructor(options?: {
    apiBaseUrl?: string;
    timeoutMs?: number;
    storyTimeoutMs?: number;
    fetchImpl?: typeof fetch;
    simulatorDelayMs?: number;
  }) {
    const cleanBaseUrl = options?.apiBaseUrl?.trim() || '';
    this.fallbackSimulator = new ContextualSimulatedEngine(options?.simulatorDelayMs ?? 450);

    if (cleanBaseUrl) {
      this.backendAdapter = new BackendStoryAdapter({
        apiBaseUrl: cleanBaseUrl,
        timeoutMs: options?.timeoutMs,
        storyTimeoutMs: options?.storyTimeoutMs,
        fetchImpl: options?.fetchImpl,
      });
      this.configuredMode = 'live-llm';
      this.providerLabel = 'AI Storytelling Backend';
    } else {
      this.backendAdapter = null;
      this.configuredMode = 'contextual-simulation';
      this.providerLabel = 'Local Simulation Mode';
    }
  }

  async getOpeningGreeting(
    object: KeepsakeObject
  ): Promise<EngineActionResult<StructuredConversationResponse>> {
    if (!this.backendAdapter) {
      return this.fallbackSimulator.getOpeningGreeting(object);
    }

    try {
      const data = await this.backendAdapter.requestOpening(object);
      return { data, activeMode: 'live-llm' };
    } catch {
      const fallback = await this.fallbackSimulator.getOpeningGreeting(object);
      return {
        data: fallback.data,
        activeMode: 'fallback-simulation',
        fallbackNotice: CALM_FALLBACK_NOTICE,
      };
    }
  }

  async generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState?: ConversationMemoryState;
  }): Promise<EngineActionResult<StructuredConversationResponse>> {
    const memoryState =
      params.memoryState ?? buildConversationMemoryState(params.messages);

    if (!this.backendAdapter) {
      return this.fallbackSimulator.generateNextReply({
        ...params,
        memoryState,
      });
    }

    try {
      const data = await this.backendAdapter.requestReply({
        object: params.object,
        messages: params.messages,
        memoryState,
      });
      return { data, activeMode: 'live-llm' };
    } catch {
      const fallback = await this.fallbackSimulator.generateNextReply({
        ...params,
        memoryState,
      });
      return {
        data: fallback.data,
        activeMode: 'fallback-simulation',
        fallbackNotice: CALM_FALLBACK_NOTICE,
      };
    }
  }

  async extractConfirmedMemory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<EngineActionResult<ConfirmedMemoryRecord>> {
    if (!this.backendAdapter) {
      return this.fallbackSimulator.extractConfirmedMemory(params);
    }

    try {
      const data = await this.backendAdapter.requestFactExtraction(params);
      return { data, activeMode: 'live-llm' };
    } catch {
      const fallback = await this.fallbackSimulator.extractConfirmedMemory(params);
      return {
        data: fallback.data,
        activeMode: 'fallback-simulation',
        fallbackNotice: CALM_FALLBACK_NOTICE,
      };
    }
  }

  async synthesizeStoryFromRecord(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryRecord: ConfirmedMemoryRecord;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
    if (!this.backendAdapter) {
      return this.fallbackSimulator.synthesizeStoryFromRecord(params);
    }

    try {
      const story = await this.backendAdapter.requestStorySynthesis(params);
      return { data: story, activeMode: 'live-llm' };
    } catch {
      const fallbackStory = synthesizeGroundedStoryFromRecord(
        params.object,
        params.messages,
        params.memoryRecord,
        'fallback-simulation'
      );
      return {
        data: fallbackStory,
        activeMode: 'fallback-simulation',
        fallbackNotice: CALM_FALLBACK_NOTICE,
      };
    }
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
    // Protect manually edited stories from silent AI overwrite
    if (params.existingStory?.hasManualEdits && !params.allowOverwriteManualEdits) {
      const { id: _id, createdAt: _c, updatedAt: _u, ...preserved } = params.existingStory;
      return {
        data: {
          ...preserved,
          conversation: params.messages,
        },
        activeMode: this.configuredMode,
      };
    }

    if (!this.backendAdapter) {
      return this.fallbackSimulator.synthesizeStory(params);
    }

    try {
      // Stage A: Extract strictly confirmed, traceable facts
      const memoryRecord = await this.backendAdapter.requestFactExtraction({
        object: params.object,
        messages: params.messages,
      });
      // Stage B: Generate readable narrative grounded solely in Stage A facts
      const story = await this.backendAdapter.requestStorySynthesis({
        object: params.object,
        messages: params.messages,
        memoryRecord,
      });
      return { data: story, activeMode: 'live-llm' };
    } catch {
      const localRecord = extractConfirmedMemoryRecord(params.messages);
      const fallbackStory = synthesizeGroundedStoryFromRecord(
        params.object,
        params.messages,
        localRecord,
        'fallback-simulation'
      );
      return {
        data: fallbackStory,
        activeMode: 'fallback-simulation',
        fallbackNotice: CALM_FALLBACK_NOTICE,
      };
    }
  }
}

export function createStoryEngine(overrides?: {
  apiBaseUrl?: string;
  timeoutMs?: number;
  storyTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  simulatorDelayMs?: number;
}): ResilientStoryEngine {
  // Public backend endpoint URL only — NEVER read secret keys or AWS credentials in VITE_* env vars
  const configuredApiBaseUrl =
    overrides?.apiBaseUrl ??
    ((import.meta.env.VITE_KEEPSAKE_API_BASE_URL as string | undefined) || '');

  return new ResilientStoryEngine({
    apiBaseUrl: configuredApiBaseUrl,
    timeoutMs: overrides?.timeoutMs,
    storyTimeoutMs: overrides?.storyTimeoutMs,
    fetchImpl: overrides?.fetchImpl,
    simulatorDelayMs: overrides?.simulatorDelayMs,
  });
}

export const storyEngine: ResilientStoryEngine = createStoryEngine();
