import type {
  ConversationMessage,
  KeepsakeObject,
  PhotoObservation,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
} from '../../src/types/keepsake';
import {
  buildObjectCharacterSystemPrompt,
  buildPhotoObservationSystemPrompt,
  buildStorySystemPrompt,
} from '../../src/services/promptArchitecture';
import {
  checkInterviewReply,
  checkStory,
  validatePhotoVisionOutput,
  type AnswerProblem,
  type CheckedAnswer,
} from '../../src/services/modelValidation';
import {
  ownerTextOf,
  ownSentencesStory,
  STANDARD_OPENING,
  standardQuestion,
} from '../../src/services/ownerStory';
import { usablePhotoObservations } from '../../src/services/photoObservations';
import type { AiServiceInfo } from '../../src/services/aiService';
import { ModelProviderError, type ModelFailureReason } from './modelProviderError';
import { conversationSchema, STORY_SCHEMA, type JsonSchema } from './responseSchemas';

export interface ModelTextInput {
  system: Array<{ text: string }>;
  messages: Array<{
    role: 'user' | 'assistant';
    content: Array<{ text: string }>;
  }>;
  /** Room for the answer itself. The client adds what the model needs for thinking. */
  maxTokens: number;
  /** Shape of the expected JSON, which the provider enforces. */
  responseSchema?: JsonSchema;
  /** How long this call may take. */
  timeoutMs: number;
}

export type PhotoMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface PhotoVisionInput {
  systemPrompt: string;
  userText: string;
  image: { mimeType: PhotoMimeType; base64: string };
  maxTokens: number;
  signal: AbortSignal;
}

/** Optional capability: a provider that cannot read images simply leaves it out. */
export interface PhotoVisionProvider {
  describePhoto(input: PhotoVisionInput): Promise<string>;
}

/** Shown to users before anything is sent, so it must be who really receives it. */
export type ModelServiceInfo = Pick<AiServiceInfo, 'name' | 'dataNotice'>;

/** A client that can see photos must say who receives them. */
export type ModelClient = {
  converse(input: ModelTextInput): Promise<string>;
} & (
  | { service: ModelServiceInfo; vision: PhotoVisionProvider }
  | { service?: ModelServiceInfo; vision?: undefined }
);

/** The interview waits for this call, so a slow answer is dropped instead of awaited. */
export const PHOTO_VISION_TIMEOUT_MS = 9_000;

/**
 * Time for a text answer, the retry included. The browser gives up after 15 seconds, so
 * this leaves 3 for the network and a cold start.
 */
export const TEXT_BUDGET_MS = 12_000;
/** With less time than this left, a second try would only delay the fallback. */
export const MIN_RETRY_MS = 3_000;

/** Failures that asking again may fix. A refusal, a rate limit or a bad key stays one. */
const WORTH_RETRYING = new Set<ModelFailureReason>([
  'truncated',
  'empty_answer',
  'stopped_early',
  'provider_unavailable',
  'network',
]);

export type AiTask = 'opening' | 'reply' | 'story';
export type FailureReason = ModelFailureReason | AnswerProblem['kind'];

/** One model call and how it went. Holds no user text, so it is safe to log. */
export interface AiAttempt {
  task: AiTask;
  attempt: number;
  outcome: 'used' | 'rejected' | 'failed';
  reasons: FailureReason[];
  /** The provider's HTTP status, when there was one. */
  status?: number;
  ms: number;
}

/** The model's own words, which may echo the owner's, as a quoted string without tags. */
const quote = (value = '') =>
  JSON.stringify(value.slice(0, 300)).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

function describeProblem({ kind, value }: AnswerProblem): string {
  switch (kind) {
    case 'memory_claim':
      return `It claimed a memory (${quote(value)}). You have none.`;
    case 'unmentioned_loss':
      return `It assumed someone died (${quote(value)}), which the owner never said. Do not offer condolences or assume anyone is deceased.`;
    case 'photo_claim':
      return 'It said more about the photo than what is visible. Do not mention the photo.';
    case 'unsupported_sentence':
      return `The owner did not say this: ${quote(value)}. Use their sentences.`;
    case 'changed_denial':
      return `This turns what the owner said into its opposite: ${quote(value)}. Keep every "not" and "never", and add none.`;
    case 'malformed':
      return 'It was not in the required JSON format.';
    default:
      return `It contained ${quote(value)}, which the owner never mentioned.`;
  }
}

function withCorrection(systemPrompt: string, problems: AnswerProblem[]): string {
  if (problems.length === 0) return systemPrompt;
  return `${systemPrompt}

## Your Last Answer Was Rejected
${problems
  .slice(0, 8)
  .map((p) => `- ${describeProblem(p)}`)
  .join('\n')}
Write a new answer without this.`;
}

export class StoryModelAdapter {
  private readonly client: ModelClient;
  private readonly onAttempt: (attempt: AiAttempt) => void;
  private readonly budgetMs: number;

  constructor(params: {
    client: ModelClient;
    onAttempt?: (attempt: AiAttempt) => void;
    budgetMs?: number;
  }) {
    this.client = params.client;
    this.onAttempt = params.onAttempt ?? (() => {});
    this.budgetMs = params.budgetMs ?? TEXT_BUDGET_MS;
  }

  get seesPhotos(): boolean {
    return Boolean(this.client.vision && this.client.service.name);
  }

  get serviceInfo(): AiServiceInfo | null {
    return this.client.service ? { ...this.client.service, seesPhotos: this.seesPhotos } : null;
  }

  /** One vision call, never retried. Throws on timeout or malformed output. */
  async observePhoto(params: {
    objectName: string;
    image: PhotoVisionInput['image'];
    timeoutMs?: number;
  }): Promise<PhotoObservation[]> {
    const vision = this.seesPhotos ? this.client.vision : undefined;
    if (!vision) return [];

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ModelProviderError('timeout'));
      }, params.timeoutMs ?? PHOTO_VISION_TIMEOUT_MS);
    });
    try {
      const raw = await Promise.race([
        vision.describePhoto({
          systemPrompt: buildPhotoObservationSystemPrompt(),
          userText: `The owner calls this object ${JSON.stringify(params.objectName)}. List its visible details as JSON.`,
          image: params.image,
          maxTokens: 300,
          signal: controller.signal,
        }),
        timeout,
      ]);
      const observations = validatePhotoVisionOutput(raw);
      if (!observations) throw new ModelProviderError('malformed');
      return observations;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Asks once, and once more with the specific reasons if the answer was not usable and
   * there is time. Returns the reasons of the last try when there is still no answer.
   */
  private async ask<T>(
    task: AiTask,
    prepare: (problems: AnswerProblem[]) => {
      input: Omit<ModelTextInput, 'timeoutMs'>;
      check: (raw: string) => CheckedAnswer<T>;
    }
  ): Promise<{ value: T } | { reasons: FailureReason[] }> {
    const deadline = Date.now() + this.budgetMs;
    let problems: AnswerProblem[] = [];
    let reasons: FailureReason[] = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      const started = Date.now();
      let status: number | undefined;
      let canRetry = true;
      let outcome: AiAttempt['outcome'] = 'rejected';
      try {
        const { input, check } = prepare(problems);
        const checked = check(await this.client.converse({ ...input, timeoutMs: deadline - started }));
        if ('value' in checked) {
          this.onAttempt({ task, attempt, outcome: 'used', reasons: [], ms: Date.now() - started });
          return checked;
        }
        problems = checked.problems;
        reasons = [...new Set(problems.map((p) => p.kind))];
      } catch (err) {
        if (!(err instanceof ModelProviderError)) throw err;
        outcome = 'failed';
        reasons = [err.reason];
        status = err.status;
        canRetry = WORTH_RETRYING.has(err.reason);
      }
      const ms = Date.now() - started;
      this.onAttempt({ task, attempt, outcome, reasons, status, ms });
      // The second try probably takes as long as the first.
      if (!canRetry || deadline - Date.now() < Math.max(MIN_RETRY_MS, ms)) break;
    }
    return { reasons };
  }

  private async askAsObject(
    task: 'opening' | 'reply',
    params: {
      object: KeepsakeObject;
      language: string;
      ownerText: string;
      turnsFor: (details: PhotoObservation[]) => ModelTextInput['messages'];
      fallback: string;
    }
  ): Promise<StructuredConversationResponse> {
    const answer = await this.ask(task, (problems) => {
      // The photo is a bonus: if it led the model astray, carry on as if there were none.
      const object = problems.some((p) => p.kind === 'photo_claim')
        ? { ...params.object, photoObservations: undefined }
        : params.object;
      const details = usablePhotoObservations(object.photoObservations);
      const systemPrompt = buildObjectCharacterSystemPrompt({ object, language: params.language });
      return {
        input: {
          system: [{ text: withCorrection(systemPrompt, problems) }],
          messages: params.turnsFor(details),
          maxTokens: 300,
          responseSchema: conversationSchema(details.map((o) => o.id)),
        },
        check: (raw) =>
          checkInterviewReply(raw, {
            ownerText: params.ownerText,
            objectName: object.name,
            ownerNote: object.userDescription,
            photoObservations: details,
            applyPhotoRules: true,
          }),
      };
    });
    return 'value' in answer
      ? answer.value
      : { reply: params.fallback, fallback_reasons: answer.reasons };
  }

  generateOpening(object: KeepsakeObject, language = 'en'): Promise<StructuredConversationResponse> {
    return this.askAsObject('opening', {
      object,
      language,
      ownerText: '',
      turnsFor: (details) => [
        {
          role: 'user',
          content: [
            {
              text: `This is your first message. Greet your owner simply—assume nothing about where you are, whether they are holding you, or how you got there—then ask one open question.${
                details.length > 0
                  ? ' Ask specifically about the most distinctive photo detail, as something visible on you, without suggesting an answer.'
                  : ''
              } Return ONLY valid JSON.`,
            },
          ],
        },
      ],
      fallback: STANDARD_OPENING,
    });
  }

  generateReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    /** What the owner said before these messages. The model does not see it. */
    earlierOwnerWords?: string;
    language?: string;
  }): Promise<StructuredConversationResponse> {
    // The model expects alternating turns, starting with the user.
    const turns: ModelTextInput['messages'] = [];
    for (const msg of params.messages) {
      const role: 'user' | 'assistant' = msg.sender === 'person' ? 'user' : 'assistant';
      const last = turns[turns.length - 1];
      if (last && last.role === role) {
        last.content[0].text += `\n\n${msg.text}`;
      } else {
        turns.push({ role, content: [{ text: msg.text }] });
      }
    }
    if (turns[0]?.role === 'assistant') {
      turns.unshift({ role: 'user', content: [{ text: 'Greet your owner.' }] });
    }
    return this.askAsObject('reply', {
      object: params.object,
      language: params.language ?? 'en',
      ownerText: [params.earlierOwnerWords ?? '', ownerTextOf(params.messages)].join('\n'),
      turnsFor: () => turns,
      fallback: standardQuestion(params.messages),
    });
  }

  /** Writes the card from the owner's messages only, or returns them unchanged. */
  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<StructuredStorySynthesisOutput> {
    const { object } = params;
    const messages = params.messages.filter((m) => m.sender === 'person');
    const systemPrompt = buildStorySystemPrompt({
      objectName: object.name,
      ownerSentences: messages.map((m) => m.text),
    });
    const answer = await this.ask('story', (problems) => ({
      input: {
        system: [{ text: withCorrection(systemPrompt, problems) }],
        messages: [
          { role: 'user', content: [{ text: 'Write the story card. Return ONLY valid JSON.' }] },
        ],
        // The card is about as long as what the owner said; a token is about 4 characters.
        maxTokens: Math.min(6_000, 400 + Math.ceil(ownerTextOf(messages).length / 3)),
        responseSchema: STORY_SCHEMA,
      },
      check: (raw) =>
        checkStory(raw, {
          messages,
          objectName: object.name,
          ownerNote: object.userDescription,
        }),
    }));
    return 'value' in answer
      ? answer.value
      : { ...ownSentencesStory(object.name, messages), fallback_reasons: answer.reasons };
  }
}
