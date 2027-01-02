import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  KeepsakeObject,
  PhotoObservation,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
} from '../../src/types/keepsake';
import {
  buildFactExtractionSystemPrompt,
  buildObjectCharacterSystemPrompt,
  buildPhotoObservationSystemPrompt,
  buildStorySynthesisSystemPrompt,
} from '../../src/services/promptArchitecture';
import {
  buildUserMessageEvidence,
  validateConfirmedMemoryRecord,
  validateInterviewReply,
  validatePhotoVisionOutput,
  validateStorySynthesisOutput,
} from '../../src/services/modelValidation';
import { usablePhotoObservations } from '../../src/services/photoObservations';
import type { AiServiceInfo } from '../../src/services/aiService';
import { ModelProviderError } from './modelProviderError';
import {
  conversationSchema,
  MEMORY_RECORD_SCHEMA,
  STORY_SCHEMA,
  type JsonSchema,
} from './responseSchemas';
import {
  describeVerificationIssues,
  verifyStoryAgainstRecord,
} from '../../src/services/storyVerifier';

export interface BedrockConverseInput {
  modelId: string;
  system: Array<{ text: string }>;
  messages: Array<{
    role: 'user' | 'assistant';
    content: Array<{ text: string }>;
  }>;
  inferenceConfig: {
    maxTokens: number;
    temperature: number;
  };
  /** Shape of the expected JSON, for providers that can enforce it. */
  responseSchema?: JsonSchema;
}

export type PhotoMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface PhotoVisionInput {
  /** The configured Bedrock model. Other providers use their own. */
  modelId: string;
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
export type BedrockClientLike = {
  converse(input: BedrockConverseInput): Promise<string>;
} & (
  | { service: ModelServiceInfo; vision: PhotoVisionProvider }
  | { service?: ModelServiceInfo; vision?: undefined }
);

/** The interview waits for this call, so a slow answer is dropped instead of awaited. */
export const PHOTO_VISION_TIMEOUT_MS = 9_000;

/**
 * Default Amazon Bedrock Runtime invoker using AWS SDK v3 and the Lambda
 * execution IAM role (zero static credentials or API keys).
 */
export async function createDefaultBedrockClient(region?: string): Promise<BedrockClientLike> {
  // Dynamic import keeps frontend unit tests decoupled from @aws-sdk/client-bedrock-runtime
  const sdkName = '@aws-sdk/client-bedrock-runtime';
  const sdk = (await import(/* @vite-ignore */ sdkName)) as {
    BedrockRuntimeClient: new (cfg: { region: string; maxAttempts?: number }) => {
      send: (cmd: unknown, options?: { abortSignal?: AbortSignal }) => Promise<{
        output?: { message?: { content?: Array<{ text?: string }> } };
      }>;
    };
    ConverseCommand: new (input: unknown) => unknown;
  };

  const client = new sdk.BedrockRuntimeClient({
    region: region || process.env.AWS_REGION || 'us-east-1',
  });
  // The SDK retries up to three times by default; a photo is sent once.
  const photoClient = new sdk.BedrockRuntimeClient({
    region: region || process.env.AWS_REGION || 'us-east-1',
    maxAttempts: 1,
  });

  return {
    async converse({ responseSchema: _unused, ...input }: BedrockConverseInput): Promise<string> {
      const response = await client.send(new sdk.ConverseCommand(input));
      const blocks = response.output?.message?.content ?? [];
      return blocks.map((b) => b.text ?? '').join('\n').trim();
    },
    service: { name: 'Amazon Bedrock' },
    vision: {
      async describePhoto(input: PhotoVisionInput): Promise<string> {
        const response = await photoClient.send(
          new sdk.ConverseCommand({
            modelId: input.modelId,
            system: [{ text: input.systemPrompt }],
            messages: [
              {
                role: 'user',
                content: [
                  {
                    image: {
                      format: input.image.mimeType.slice('image/'.length),
                      source: { bytes: Buffer.from(input.image.base64, 'base64') },
                    },
                  },
                  { text: input.userText },
                ],
              },
            ],
            inferenceConfig: { maxTokens: input.maxTokens, temperature: 0 },
          }),
          { abortSignal: input.signal }
        );
        const blocks = response.output?.message?.content ?? [];
        return blocks.map((b) => b.text ?? '').join('\n').trim();
      },
    },
  };
}

export class BedrockStoryModelAdapter {
  private readonly client: BedrockClientLike;
  private readonly modelId: string;

  constructor(params: { client: BedrockClientLike; modelId?: string }) {
    this.client = params.client;
    this.modelId =
      params.modelId ||
      process.env.BEDROCK_MODEL_ID ||
      'us.amazon.nova-pro-v1:0';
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
          modelId: this.modelId,
          systemPrompt: buildPhotoObservationSystemPrompt(),
          userText: `The owner calls this object ${JSON.stringify(params.objectName)}. List its visible details as JSON.`,
          image: params.image,
          maxTokens: 300,
          signal: controller.signal,
        }),
        timeout,
      ]);
      const observations = validatePhotoVisionOutput(raw);
      if (!observations) {
        throw new Error('Model returned malformed photo JSON.');
      }
      return observations;
    } finally {
      clearTimeout(timer);
    }
  }

  async generateOpening(
    object: KeepsakeObject,
    language = 'en'
  ): Promise<StructuredConversationResponse> {
    const details = usablePhotoObservations(object.photoObservations);
    const photoInstruction =
      details.length > 0
        ? ' Make that question about the most distinctive line under Photo Details, without guessing its answer.'
        : '';
    const systemPrompt = buildObjectCharacterSystemPrompt({ object, language });
    const raw = await this.client.converse({
      modelId: this.modelId,
      system: [{ text: systemPrompt }],
      messages: [
        {
          role: 'user',
          content: [
            {
              text: `Greet your owner for the first time as the object and ask one warm, natural opening question. Remember: never claim to remember unshared events.${photoInstruction} Return ONLY valid JSON.`,
            },
          ],
        },
      ],
      inferenceConfig: { maxTokens: 450, temperature: 0.7 },
      responseSchema: conversationSchema(details.map((o) => o.id)),
    });

    const validated = validateInterviewReply(raw, '', object.name, details);
    if (!validated && details.length > 0) {
      // The photo is a bonus: if it led the model astray, open as if there were none.
      return this.generateOpening({ ...object, photoObservations: undefined }, language);
    }
    if (!validated) {
      throw new Error('Model returned malformed opening JSON.');
    }
    return validated;
  }

  async generateReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState?: ConversationMemoryState;
    language?: string;
  }): Promise<StructuredConversationResponse> {
    const systemPrompt = buildObjectCharacterSystemPrompt({
      object: params.object,
      memoryState: params.memoryState,
      language: params.language,
    });

    // Convert Keepsake messages to Bedrock alternating conversation turns
    const bedrockMessages: BedrockConverseInput['messages'] = [];
    for (const msg of params.messages) {
      const role: 'user' | 'assistant' = msg.sender === 'person' ? 'user' : 'assistant';
      const last = bedrockMessages[bedrockMessages.length - 1];
      if (last && last.role === role) {
        last.content[0].text += `\n\n${msg.text}`;
      } else {
        bedrockMessages.push({ role, content: [{ text: msg.text }] });
      }
    }

    // Bedrock Converse requires conversations to start with a user role
    if (bedrockMessages.length > 0 && bedrockMessages[0].role === 'assistant') {
      bedrockMessages.unshift({
        role: 'user',
        content: [{ text: `[User picked up "${params.object.name}"]` }],
      });
    }

    const details = usablePhotoObservations(params.object.photoObservations);
    const raw = await this.client.converse({
      modelId: this.modelId,
      system: [{ text: systemPrompt }],
      messages: bedrockMessages,
      inferenceConfig: { maxTokens: 550, temperature: 0.65 },
      responseSchema: conversationSchema(details.map((o) => o.id)),
    });

    const userTranscript = params.messages
      .filter((m) => m.sender === 'person')
      .map((m) => m.text)
      .join(' ');

    const validated = validateInterviewReply(
      raw,
      userTranscript,
      params.object.name,
      details
    );
    if (!validated && details.length > 0) {
      return this.generateReply({
        ...params,
        object: { ...params.object, photoObservations: undefined },
      });
    }
    if (!validated) {
      throw new Error('Model returned malformed or ungrounded reply JSON.');
    }
    return validated;
  }

  async extractConfirmedMemory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<ConfirmedMemoryRecord> {
    const systemPrompt = buildFactExtractionSystemPrompt(params.object);
    const userMessageEvidence = buildUserMessageEvidence(params.messages);

    const transcriptPayload = params.messages.map((m) => ({
      messageId: m.id,
      sender: m.sender,
      text: m.text,
    }));

    const raw = await this.client.converse({
      modelId: this.modelId,
      system: [{ text: systemPrompt }],
      messages: [
        {
          role: 'user',
          content: [
            {
              text: `Extract the Stage A ConfirmedMemoryRecord strictly from the user messages in this transcript:\n${JSON.stringify(
                transcriptPayload
              )}`,
            },
          ],
        },
      ],
      inferenceConfig: { maxTokens: 900, temperature: 0.1 },
      responseSchema: MEMORY_RECORD_SCHEMA,
    });

    const validated = validateConfirmedMemoryRecord(raw, userMessageEvidence);
    if (!validated) {
      throw new Error('Model returned invalid Stage A memory extraction JSON.');
    }
    return validated;
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    memoryRecord: ConfirmedMemoryRecord;
  }): Promise<StructuredStorySynthesisOutput> {
    const systemPrompt = buildStorySynthesisSystemPrompt({
      object: params.object,
      memoryRecord: params.memoryRecord,
    });

    const baseInstruction =
      'Compose the Stage B truthful story card strictly from the Stage A ConfirmedMemoryRecord. Return ONLY valid JSON.';
    let feedback = '';

    // One generation plus at most one corrective retry; never return an unverified story.
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await this.client.converse({
        modelId: this.modelId,
        system: [{ text: systemPrompt }],
        messages: [
          {
            role: 'user',
            content: [{ text: feedback ? `${baseInstruction}\n\n${feedback}` : baseInstruction }],
          },
        ],
        inferenceConfig: { maxTokens: 900, temperature: attempt === 0 ? 0.3 : 0.1 },
        responseSchema: STORY_SCHEMA,
      });

      const validated = validateStorySynthesisOutput(raw, params.memoryRecord);
      if (!validated) {
        feedback = 'Your previous answer was not valid JSON in the required schema.';
        continue;
      }

      const verification = verifyStoryAgainstRecord(
        validated,
        params.memoryRecord,
        params.object.name,
        { extraUserText: params.object.userDescription }
      );
      if (verification.passed) {
        return validated;
      }

      feedback = [
        'Your previous draft included details that are not in the owner\'s words. Rewrite it and remove or hedge every one of these:',
        ...describeVerificationIssues(verification).map((line) => `- ${line}`),
        'Use only names, places, dates, relationships and feelings that appear in directStatements or confirmed facts. Mention uncertain details only with a hedge such as "maybe" or "I think".',
      ].join('\n');
    }

    throw new Error('Model story did not pass evidence verification.');
  }
}
