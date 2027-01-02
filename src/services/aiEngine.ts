import type {
  ConversationMemoryState,
  ConversationMessage,
  EngineActionResult,
  EngineExecutionMode,
  KeepsakeObject,
  KeepsakeStory,
  PhotoObservation,
  StoryEngineProvider,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
} from '../types/keepsake';
import {
  ContextualSimulatedEngine,
  simulateStory,
} from './contextualSimulator';
import { extractConfirmedMemoryRecord } from './memoryExtractor';
import { checkInterviewReply, checkStory } from './modelValidation';
import {
  AI_BUSY_NOTICE,
  AI_UNAVAILABLE_NOTICE,
  AI_USED_UP_NOTICE,
  ownerTextOf,
  ownSentencesStory,
  OWN_SENTENCES_NOTICE,
  STANDARD_OPENING,
  STANDARD_QUESTION_NOTICE,
  standardQuestion,
  VISITOR_LIMIT_NOTICE,
} from './ownerStory';
import { getObjectPersonality } from './promptArchitecture';
import {
  findPhotoDetailInStoryText,
  parsePhotoObservations,
  usablePhotoObservations,
} from './photoObservations';
import { parseAiServiceStatus, type AiServiceInfo, type AiServiceStatus } from './aiService';
import { preparePhotoForAnalysis, type AnalysisPhoto } from '../utils/imageUpload';

export const CALM_FALLBACK_NOTICE =
  'The AI could not be reached in time, so a local simulation wrote this. Your conversation is safe, and your next answer goes to the AI again.';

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

/** The backend answered, but the AI gave it nothing usable, even on a second try. */
class NoUsableAnswerError extends Error {
  readonly notice: string;

  constructor(reasons: unknown[] = []) {
    super();
    this.notice = reasons.includes('rate_limited') ? AI_BUSY_NOTICE : STANDARD_QUESTION_NOTICE;
  }
}

/** The AI cannot answer for the rest of this visit, so it is not asked again. */
class AiStoppedError extends Error {
  readonly notice: string;

  constructor(notice: string) {
    super();
    this.notice = notice;
  }
}

const STOP_NOTICES = new Map<unknown, string>([
  ['quota_used_up', AI_USED_UP_NOTICE],
  ['daily_limit_reached', AI_USED_UP_NOTICE],
  ['visitor_limit_reached', VISITOR_LIMIT_NOTICE],
  ['key_or_billing', AI_UNAVAILABLE_NOTICE],
  ['limit_unavailable', AI_UNAVAILABLE_NOTICE],
]);

function throwIfStopped(reasons: unknown[]): void {
  const notice = reasons.map((reason) => STOP_NOTICES.get(reason)).find(Boolean);
  if (notice) throw new AiStoppedError(notice);
}

function throwIfFallback(raw: unknown): void {
  const reasons = (raw as { fallback_reasons?: unknown } | null)?.fallback_reasons;
  if (!Array.isArray(reasons)) return;
  throwIfStopped(reasons);
  throw new NoUsableAnswerError(reasons);
}

/** The backend accepts 40 messages and 64 KB for /reply; this stays well below both. */
const MAX_RECENT_MESSAGES = 30;
const MAX_RECENT_BYTES = 36 * 1024;
const MAX_EARLIER_BYTES = 14 * 1024;

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** The newest items that fit, oldest first. */
function newestWithin<T>(items: T[], maxCount: number, maxBytes: number): T[] {
  let bytes = 0;
  let start = items.length;
  while (start > 0 && items.length - start < maxCount) {
    bytes += bytesOf(items[start - 1]);
    if (bytes > maxBytes) break;
    start -= 1;
  }
  return items.slice(start);
}

/**
 * A long interview is sent from its most recent messages. What the owner said before goes
 * along separately: the AI does not read it, but a name from the first answer is still a name
 * they mentioned.
 */
export function splitForReply(messages: ConversationMessage[]): {
  recent: ConversationMessage[];
  earlierOwnerWords?: string;
} {
  const recent = newestWithin(messages, MAX_RECENT_MESSAGES, MAX_RECENT_BYTES);
  const isShortened = recent.length < messages.length;
  while (isShortened && recent[0]?.sender === 'object') recent.shift();
  const earlier = messages
    .slice(0, messages.length - recent.length)
    .filter((m) => m.sender === 'person')
    .map((m) => m.text);
  const kept = newestWithin(earlier, Infinity, MAX_EARLIER_BYTES);
  return { recent, ...(kept.length > 0 ? { earlierOwnerWords: kept.join('\n') } : {}) };
}

export interface BackendAdapterOptions {
  apiBaseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Frontend client for the Keepsake backend API (AWS API Gateway + Lambda).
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
        throwIfStopped([body?.code]);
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
      }),
      // DEV is false in every build, so the public site can never accept the free tier.
      { allowFreeTier: import.meta.env.DEV && Boolean(import.meta.env.VITE_KEEPSAKE_LOCAL_AI) }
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
    return this.readReply(raw, object, '');
  }

  async requestReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    unsentIds?: ReadonlySet<string>;
  }): Promise<StructuredConversationResponse> {
    const { recent, earlierOwnerWords } = splitForReply(
      params.messages.filter((m) => !params.unsentIds?.has(m.id))
    );
    const raw = await this.postJson<unknown>('/reply', {
      object: this.buildInterviewObjectPayload(params.object),
      messages: recent,
      earlierOwnerWords,
      language: 'en',
    });
    return this.readReply(raw, params.object, ownerTextOf(params.messages));
  }

  private readReply(
    raw: unknown,
    object: KeepsakeObject,
    ownerText: string
  ): StructuredConversationResponse {
    throwIfFallback(raw);
    const checked = checkInterviewReply(raw, {
      ownerText,
      objectName: object.name,
      ownerNote: object.userDescription,
      photoObservations: usablePhotoObservations(object.photoObservations),
    });
    if ('problems' in checked) throw new NoUsableAnswerError();
    return checked.value;
  }

  /** Sends the owner's messages only. What the object said is not a source for the story. */
  async requestStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<StructuredStorySynthesisOutput> {
    const { object } = params;
    const messages = params.messages.filter((m) => m.sender === 'person');
    const raw = await this.postJson<unknown>('/story/synthesize', {
      object: this.buildObjectPayload(object),
      messages,
    });
    throwIfFallback(raw);
    const checked = checkStory(raw, {
      messages,
      objectName: object.name,
      ownerNote: object.userDescription,
    });
    if ('problems' in checked) throw new NoUsableAnswerError();
    return checked.value;
  }
}

/**
 * Dual-mode orchestrator:
 * - Uses Real AI mode when a backend API base URL is configured.
 * - When the AI gives no usable answer, asks a standard question or shows the owner's own
 *   sentences; when the backend cannot be reached, ContextualSimulatedEngine replies.
 *   Both are labelled as not written by AI, and the next request goes to the AI again.
 */
export class ResilientStoryEngine implements StoryEngineProvider {
  readonly providerLabel: string;
  /** Cleared for the rest of the visit once the backend has no AI, or none left. */
  private backend: BackendStoryAdapter | null;
  /** Who the backend says receives the words. Null until it has named the expected service. */
  private service: AiServiceInfo | null = null;
  private asking: Promise<AiServiceStatus> | null = null;
  /** The service the user was told about before this interview. Null: simulate locally. */
  private disclosed: AiServiceInfo | null = null;
  /** Why AI stopped during photo analysis. Told with the next answer. */
  private untoldNotice: string | undefined;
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
    /** Starts as if the user had already been told about this service. */
    disclosedService?: AiServiceInfo;
  }) {
    this.service = this.disclosed = options?.disclosedService ?? null;
    this.preparePhoto = options?.preparePhoto ?? preparePhotoForAnalysis;
    this.photoTimeoutMs = options?.photoTimeoutMs ?? PHOTO_ANALYSIS_TIMEOUT_MS;
    const cleanBaseUrl = options?.apiBaseUrl?.trim() || '';
    this.fallbackSimulator = new ContextualSimulatedEngine(options?.simulatorDelayMs ?? 450);

    if (cleanBaseUrl) {
      this.backend = new BackendStoryAdapter({
        apiBaseUrl: cleanBaseUrl,
        timeoutMs: options?.timeoutMs,
        fetchImpl: options?.fetchImpl,
      });
      this.providerLabel = 'AI Storytelling Backend';
    } else {
      this.backend = null;
      this.providerLabel = 'Local Simulation Mode';
    }
  }

  get configuredMode(): 'live-llm' | 'contextual-simulation' {
    return this.backendAdapter ? 'live-llm' : 'contextual-simulation';
  }

  /** False when there is nobody to ask, or no AI left for this visit. */
  get hasBackend(): boolean {
    return this.backend !== null;
  }

  /**
   * The only way to the AI. No word, note, name or photo may leave the browser before the
   * backend has named who receives it and the user has been told, so every request for the
   * AI goes through here.
   */
  private get backendAdapter(): BackendStoryAdapter | null {
    return this.disclosed ? this.backend : null;
  }

  /**
   * Who receives the user's words and photo. Asks again as long as nobody has been named:
   * one failed request must not decide the whole visit.
   */
  async getAiService(): Promise<AiServiceStatus> {
    if (!this.backend) return 'off';
    if (this.service) return this.service;
    this.asking ??= this.backend
      .requestAiService()
      .catch(() => null)
      .finally(() => {
        this.asking = null;
      });
    const status = await this.asking;
    if (status === 'off') this.backend = null;
    else this.service = status;
    return status;
  }

  /**
   * Call at the start of every interview, with the service whose notice the user has seen,
   * or null to simulate this interview locally.
   */
  startInterview(disclosed: AiServiceInfo | null): void {
    this.disclosed = disclosed;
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
      this.backend = null;
      return { activeMode: 'contextual-simulation' };
    }
    if (err instanceof AiStoppedError) {
      this.backend = null;
      return { activeMode: 'contextual-simulation', fallbackNotice: err.notice };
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
    return withDeadline(look(), this.photoTimeoutMs).catch((err) => {
      if (err instanceof AiStoppedError) this.untoldNotice = this.labelSimulated(err).fallbackNotice;
      return undefined;
    });
  }

  async getOpeningGreeting(
    object: KeepsakeObject
  ): Promise<EngineActionResult<StructuredConversationResponse>> {
    if (!this.backendAdapter) {
      const greeting = await this.fallbackSimulator.getOpeningGreeting(object);
      const fallbackNotice = this.untoldNotice;
      this.untoldNotice = undefined;
      return fallbackNotice ? { ...greeting, fallbackNotice } : greeting;
    }

    try {
      const data = await this.backendAdapter.requestOpening(object);
      return { data, activeMode: 'live-llm' };
    } catch (err) {
      if (err instanceof NoUsableAnswerError) return this.standardReply(STANDARD_OPENING, err);
      const fallback = await this.fallbackSimulator.getOpeningGreeting(object);
      return { data: fallback.data, ...this.labelSimulated(err) };
    }
  }

  private standardReply(
    reply: string,
    { notice }: NoUsableAnswerError
  ): EngineActionResult<StructuredConversationResponse> {
    return {
      data: { reply },
      activeMode: 'fallback-simulation',
      fallbackNotice: notice,
    };
  }

  async generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState?: ConversationMemoryState;
    /** Messages that must not leave this device. */
    unsentIds?: ReadonlySet<string>;
  }): Promise<EngineActionResult<StructuredConversationResponse>> {
    if (!this.backendAdapter) {
      return this.fallbackSimulator.generateNextReply(params);
    }

    try {
      const data = await this.backendAdapter.requestReply(params);
      return { data, activeMode: 'live-llm' };
    } catch (err) {
      if (err instanceof NoUsableAnswerError) {
        return this.standardReply(standardQuestion(params.messages), err);
      }
      const fallback = await this.fallbackSimulator.generateNextReply(params);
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

    // Only what the owner said, and only what they kept: both for the card and for people
    // and places.
    const { object } = params;
    const memoryRecord = extractConfirmedMemoryRecord(params.messages);
    const base = {
      objectId: object.id,
      objectName: object.name,
      imageUrl: object.imageUrl,
      conversation: params.messages,
      memoryRecord,
    };
    try {
      const story = await this.backendAdapter.requestStory(params);
      // The model never saw the photo details, but in the prose one would read as the
      // owner's own words.
      const ownerText = `${object.name} ${object.userDescription ?? ''}`;
      if (findPhotoDetailInStoryText(story, memoryRecord, object.photoObservations, ownerText)) {
        throw new NoUsableAnswerError();
      }
      return { data: { ...base, ...story, engineMode: 'live-llm' }, activeMode: 'live-llm' };
    } catch (err) {
      const label = this.labelSimulated(err);
      if (err instanceof AiOffError) {
        return { data: simulateStory(object, params.messages), ...label };
      }
      return {
        data: {
          ...base,
          ...ownSentencesStory(object.name, params.messages),
          engineMode: 'fallback-simulation',
        },
        activeMode: label.activeMode,
        fallbackNotice: err instanceof AiStoppedError ? err.notice : OWN_SENTENCES_NOTICE,
      };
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
