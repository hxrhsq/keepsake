import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandInput,
} from '@aws-sdk/client-bedrock-runtime';
import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  KeepsakeObject,
  StructuredConversationResponse,
  StructuredStorySynthesisOutput,
} from '../../src/types/keepsake';
import {
  buildFactExtractionSystemPrompt,
  buildObjectCharacterSystemPrompt,
  buildStorySynthesisSystemPrompt,
} from '../../src/services/promptArchitecture';
import { buildConversationMemoryState } from '../../src/services/memoryExtractor';
import {
  buildUserMessageEvidence,
  validateConfirmedMemoryRecord,
  validateConversationModelOutput,
  validateStorySynthesisOutput,
} from '../../src/services/modelValidation';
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
}

export interface BedrockCallOptions {
  signal?: AbortSignal;
}

export interface BedrockRetryBudget extends BedrockCallOptions {
  getRemainingTimeMs?: () => number;
  minRetryRemainingMs?: number;
}

export const DEFAULT_BEDROCK_MODEL_ID = 'us.anthropic.claude-3-5-sonnet-20241022-v2:0';
/** Minimum remaining Lambda budget required before starting a Stage B retry (audit P1-3). */
export const MIN_STAGE_B_RETRY_REMAINING_MS = 8_000;
const MIN_STAGE_A_RETRY_REMAINING_MS = 6_000;

function canRunAnotherAttempt(options: BedrockRetryBudget | undefined, fallbackMinRemainingMs: number): boolean {
  if (options?.signal?.aborted) return false;
  const remaining = options?.getRemainingTimeMs?.();
  if (typeof remaining === 'number' && Number.isFinite(remaining)) {
    return remaining >= (options?.minRetryRemainingMs ?? fallbackMinRemainingMs);
  }
  return true;
}

export interface BedrockClientLike {
  converse(input: BedrockConverseInput, options?: BedrockCallOptions): Promise<string>;
}

/**
 * Default Amazon Bedrock Runtime invoker using AWS SDK v3 (bundled at build time)
 * and the Lambda execution IAM role (zero static credentials or API keys).
 * Propagates AbortSignal into SDK request handler options to cancel in-flight calls.
 */
export async function createDefaultBedrockClient(region?: string): Promise<BedrockClientLike> {
  const client = new BedrockRuntimeClient({
    region: region || process.env.AWS_REGION || 'us-east-1',
  });

  return {
    async converse(input: BedrockConverseInput, options?: BedrockCallOptions): Promise<string> {
      const response = await client.send(
        new ConverseCommand(input as unknown as ConverseCommandInput),
        options?.signal ? { abortSignal: options.signal } : undefined
      );
      const message = response.output && 'message' in response.output ? response.output.message : undefined;
      const blocks = message?.content ?? [];
      return blocks
        .map((block) => ('text' in block && block.text ? block.text : ''))
        .join('\n')
        .trim();
    },
  };
}

export class BedrockStoryModelAdapter {
  private readonly client: BedrockClientLike;
  private readonly modelId: string;

  constructor(params: { client: BedrockClientLike; modelId?: string }) {
    this.client = params.client;
    this.modelId = params.modelId || process.env.BEDROCK_MODEL_ID || DEFAULT_BEDROCK_MODEL_ID;
  }

  async generateOpening(
    object: KeepsakeObject,
    language = 'en',
    options?: BedrockCallOptions
  ): Promise<StructuredConversationResponse> {
    const systemPrompt = buildObjectCharacterSystemPrompt({ object, language });
    const raw = await this.client.converse({
      modelId: this.modelId,
      system: [{ text: systemPrompt }],
      messages: [
        {
          role: 'user',
          content: [
            {
              text: `Greet your owner for the first time as "${object.name}" and ask one warm, natural opening question. Remember: never claim to remember unshared events. Return ONLY valid JSON.`,
            },
          ],
        },
      ],
      inferenceConfig: { maxTokens: 450, temperature: 0.7 },
    }, options);

    const validated = validateConversationModelOutput(raw, '', object.name);
    if (!validated) {
      throw new Error('Model returned malformed opening JSON.');
    }
    return validated;
  }

  async generateReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    language?: string;
  }, options?: BedrockCallOptions): Promise<StructuredConversationResponse> {
    // Recompute memory state server-side from validated messages. Never trust a
    // client-supplied memoryState blob to inject "confirmed facts" into system prompt.
    const memoryState = buildConversationMemoryState(params.messages);
    const systemPrompt = buildObjectCharacterSystemPrompt({
      object: params.object,
      memoryState,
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

    const raw = await this.client.converse({
      modelId: this.modelId,
      system: [{ text: systemPrompt }],
      messages: bedrockMessages,
      inferenceConfig: { maxTokens: 550, temperature: 0.65 },
    }, options);

    const userTranscript = params.messages
      .filter((m) => m.sender === 'person')
      .map((m) => m.text)
      .join(' ');

    const validated = validateConversationModelOutput(raw, userTranscript, params.object.name);
    if (!validated) {
      throw new Error('Model returned malformed or ungrounded reply JSON.');
    }
    return validated;
  }

  async extractConfirmedMemory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }, options?: BedrockRetryBudget): Promise<ConfirmedMemoryRecord> {
    const systemPrompt = buildFactExtractionSystemPrompt(params.object);
    const userMessageEvidence = buildUserMessageEvidence(params.messages);

    const transcriptPayload = params.messages.map((m) => ({
      messageId: m.id,
      sender: m.sender,
      text: m.text,
    }));

    const baseInstruction = `Extract the Stage A ConfirmedMemoryRecord strictly from the user messages in this transcript:\n${JSON.stringify(
      transcriptPayload
    )}`;
    let promptText = baseInstruction;

    // One generation plus at most one budget-gated retry on malformed JSON.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && !canRunAnotherAttempt(options, MIN_STAGE_A_RETRY_REMAINING_MS)) break;
      const raw = await this.client.converse(
        {
          modelId: this.modelId,
          system: [{ text: systemPrompt }],
          messages: [{ role: 'user', content: [{ text: promptText }] }],
          inferenceConfig: { maxTokens: 900, temperature: attempt === 0 ? 0.1 : 0 },
        },
        options
      );

      const validated = validateConfirmedMemoryRecord(raw, userMessageEvidence);
      if (validated) return validated;
      promptText = `${baseInstruction}\n\nYour previous answer was not valid JSON in the required schema. Return ONLY the JSON object matching the schema.`;
    }

    throw new Error('Model returned invalid Stage A memory extraction JSON.');
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    memoryRecord: ConfirmedMemoryRecord;
  }, options?: BedrockRetryBudget): Promise<StructuredStorySynthesisOutput> {
    const systemPrompt = buildStorySynthesisSystemPrompt({
      object: params.object,
      memoryRecord: params.memoryRecord,
    });

    const baseInstruction =
      'Compose the Stage B truthful story card strictly from the Stage A ConfirmedMemoryRecord. Return ONLY valid JSON.';
    let feedback = '';

    // One generation plus at most one corrective retry; skip retry when Lambda
    // remaining time budget is insufficient (< 8s by default) or signal aborted.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && !canRunAnotherAttempt(options, MIN_STAGE_B_RETRY_REMAINING_MS)) break;
      const raw = await this.client.converse(
        {
          modelId: this.modelId,
          system: [{ text: systemPrompt }],
          messages: [
            {
              role: 'user',
              content: [{ text: feedback ? `${baseInstruction}\n\n${feedback}` : baseInstruction }],
            },
          ],
          inferenceConfig: { maxTokens: 900, temperature: attempt === 0 ? 0.3 : 0.1 },
        },
        options
      );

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
