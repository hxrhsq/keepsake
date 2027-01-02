import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  EngineActionResult,
  EngineExecutionMode,
  KeepsakeObject,
  KeepsakeStory,
  PhotoObservation,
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
  validateInterviewReply,
  validateStorySynthesisOutput,
} from './modelValidation';
import { verifyStoryAgainstRecord } from './storyVerifier';
import { getObjectPersonality } from './promptArchitecture';
import {
  findPhotoDetailInStoryText,
  parsePhotoObservations,
  usablePhotoObservations,
} from './photoObservations';
import { parseAiServiceStatus, type AiServiceStatus } from './aiService';
import { preparePhotoForAnalysis, type AnalysisPhoto } from '../utils/imageUpload';

export const CALM_FALLBACK_NOTICE =
  'AI connection timed out—switched to local demo mode so you can keep going without losing this conversation.';

/** Total wait for photo analysis, including preparing the image, before opening without it. */
const PHOTO_ANALYSIS_TIMEOUT_MS = 10_000;

/** True for photos of the object itself, not the placeholder used when none was uploaded. */
export function hasAnalyzablePhoto(object: KeepsakeObject): boolean {
  return Boolean(object.imageUrl) && (object.isUploadedImage === true || !object.isCustom);
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** The backend has no AI provider configured, which is a setting and not a failure. */
class AiOffError extends Error {}

export interface BackendAdapterOptions {
  apiBaseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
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
  private readonly fetchImpl: typeof fetch;

  constructor(options: BackendAdapterOptions) {
    this.apiBaseUrl = options.apiBaseUrl.replace(/\/$/, '');
    this.timeoutMs = options.timeoutMs ?? 15000;
    // Browsers reject `fetch` called as a method of another object ("Illegal invocation").
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit,
    timeoutMs = this.timeoutMs
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
        if (body?.code === 'ai_off') throw new AiOffError();
        throw new Error(`Backend request failed (${response.status})`);
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private postJson<T>(path: string, payload: unknown, timeoutMs?: number): Promise<T> {
    return this.requestJson<T>(
      path,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
      },
      timeoutMs
    );
  }

  async requestAiService(): Promise<AiServiceStatus> {
    return parseAiServiceStatus(
      await this.requestJson<unknown>('/ai-service', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
    );
  }

  async requestPhotoObservations(
    object: KeepsakeObject,
    image: AnalysisPhoto,
    timeoutMs: number
  ): Promise<PhotoObservation[]> {
    const raw = await this.postJson<{ available?: unknown; observations?: unknown }>(
      '/photos/observe',
      { object: { name: object.name }, image },
      timeoutMs
    );
    const observations = parsePhotoObservations(raw.observations);
    if (raw.available !== true || !observations) {
      throw new Error('Photo analysis is unavailable');
    }
    return observations;
  }

  /** Photo details go to the interview routes only, and never the dismissed ones. */
  private buildInterviewObjectPayload(object: KeepsakeObject) {
    return {
      ...this.buildObjectPayload(object),
      photoObservations:
        object.photoObservations && usablePhotoObservations(object.photoObservations),
    };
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
      object: this.buildInterviewObjectPayload(object),
      language: 'en',
    });
    const validated = validateInterviewReply(
      raw,
      '',
      object.name,
      usablePhotoObservations(object.photoObservations)
    );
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
    const userTranscript = params.messages
      .filter((m) => m.sender === 'person')
      .map((m) => m.text)
      .join(' ');

    const raw = await this.postJson<unknown>('/reply', {
      object: this.buildInterviewObjectPayload(params.object),
      messages: params.messages,
      memoryState: params.memoryState,
      language: 'en',
    });

    const validated = validateInterviewReply(
      raw,
      userTranscript,
      params.object.name,
      usablePhotoObservations(params.object.photoObservations)
    );
    if (!validated) {
      throw new Error('Invalid reply response from AI backend');
    }
    return validated;
  }

  async requestFactExtraction(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<ConfirmedMemoryRecord> {
    const userMessageEvidence = buildUserMessageEvidence(params.messages);
    const raw = await this.postJson<unknown>('/story/extract', {
      object: this.buildObjectPayload(params.object),
      messages: params.messages,
    });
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
    const raw = await this.postJson<unknown>('/story/synthesize', {
      object: this.buildObjectPayload(params.object),
      memoryRecord: params.memoryRecord,
    });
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
    // A photo detail in the prose would read as the owner's own words.
    if (
      findPhotoDetailInStoryText(
        validated,
        params.memoryRecord,
        params.object.photoObservations,
        `${params.object.name} ${params.object.userDescription ?? ''}`
      )
    ) {
      throw new Error('Stage B story presents a photo detail as the owner\'s words');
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
  readonly providerLabel: string;
  /** Cleared for the session once the backend says it has no AI. */
  private backendAdapter: BackendStoryAdapter | null;
  private readonly fallbackSimulator: ContextualSimulatedEngine;
  private readonly preparePhoto: (imageUrl: string) => Promise<AnalysisPhoto | null>;
  private readonly photoTimeoutMs: number;

  constructor(options?: {
    apiBaseUrl?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    simulatorDelayMs?: number;
    photoTimeoutMs?: number;
    preparePhoto?: (imageUrl: string) => Promise<AnalysisPhoto | null>;
  }) {
    this.preparePhoto = options?.preparePhoto ?? preparePhotoForAnalysis;
    this.photoTimeoutMs = options?.photoTimeoutMs ?? PHOTO_ANALYSIS_TIMEOUT_MS;
    const cleanBaseUrl = options?.apiBaseUrl?.trim() || '';
    this.fallbackSimulator = new ContextualSimulatedEngine(options?.simulatorDelayMs ?? 450);

    if (cleanBaseUrl) {
      this.backendAdapter = new BackendStoryAdapter({
        apiBaseUrl: cleanBaseUrl,
        timeoutMs: options?.timeoutMs,
        fetchImpl: options?.fetchImpl,
      });
      this.providerLabel = 'AI Storytelling Backend';
    } else {
      this.backendAdapter = null;
      this.providerLabel = 'Local Simulation Mode';
    }
  }

  get configuredMode(): 'live-llm' | 'contextual-simulation' {
    return this.backendAdapter ? 'live-llm' : 'contextual-simulation';
  }

  /** Asks who receives the user's words and photo, so the app can say so first. */
  async getAiService(): Promise<AiServiceStatus> {
    if (!this.backendAdapter) return 'off';
    const status = await this.backendAdapter.requestAiService().catch(() => null);
    if (status === 'off') this.backendAdapter = null;
    return status;
  }

  /**
   * How a simulated answer is labelled after a failed request. When the backend has no
   * AI this is ordinary simulation, and calling it a timeout would be untrue.
   */
  private labelSimulated(err: unknown): {
    activeMode: EngineExecutionMode;
    fallbackNotice?: string;
  } {
    if (err instanceof AiOffError) {
      this.backendAdapter = null;
      return { activeMode: 'contextual-simulation' };
    }
    return { activeMode: 'fallback-simulation', fallbackNotice: CALM_FALLBACK_NOTICE };
  }

  /**
   * Looks at the object's photo once. Returns undefined when the photo was not
   * analysed for any reason, and the interview then runs as if this did not exist.
   * There is deliberately no simulated version: nothing may pretend to see.
   */
  async observePhoto(object: KeepsakeObject): Promise<PhotoObservation[] | undefined> {
    const backend = this.backendAdapter;
    if (!backend || !hasAnalyzablePhoto(object)) return undefined;

    const deadline = Date.now() + this.photoTimeoutMs;
    const look = async () => {
      const image = await this.preparePhoto(object.imageUrl);
      const remaining = deadline - Date.now();
      if (!image || remaining <= 0) return undefined;
      return backend.requestPhotoObservations(object, image, remaining);
    };
    return withDeadline(look(), this.photoTimeoutMs).catch(() => undefined);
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
    } catch (err) {
      const fallback = await this.fallbackSimulator.getOpeningGreeting(object);
      return { data: fallback.data, ...this.labelSimulated(err) };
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
    } catch (err) {
      const fallback = await this.fallbackSimulator.generateNextReply({
        ...params,
        memoryState,
      });
      return { data: fallback.data, ...this.labelSimulated(err) };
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
    } catch (err) {
      const fallback = await this.fallbackSimulator.extractConfirmedMemory(params);
      return { data: fallback.data, ...this.labelSimulated(err) };
    }
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
    const result = await this.composeStory(params);
    // Photo details travel beside the prose, labelled, and never inside it.
    const { photoObservations: _previous, ...data } = result.data;
    const details = usablePhotoObservations(params.object.photoObservations);
    return {
      ...result,
      data: details.length > 0 ? { ...data, photoObservations: details } : data,
    };
  }

  private async composeStory(params: {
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
    } catch (err) {
      const label = this.labelSimulated(err);
      const localRecord = extractConfirmedMemoryRecord(params.messages);
      const fallbackStory = synthesizeGroundedStoryFromRecord(
        params.object,
        params.messages,
        localRecord,
        label.activeMode === 'contextual-simulation' ? label.activeMode : 'fallback-simulation'
      );
      return { data: fallbackStory, ...label };
    }
  }
}

export function createStoryEngine(overrides?: {
  apiBaseUrl?: string;
  timeoutMs?: number;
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
    fetchImpl: overrides?.fetchImpl,
    simulatorDelayMs: overrides?.simulatorDelayMs,
  });
}

export const storyEngine: ResilientStoryEngine = createStoryEngine();
