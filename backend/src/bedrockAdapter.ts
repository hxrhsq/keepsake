import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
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

export interface BedrockClientLike {
  converse(input: BedrockConverseInput): Promise<string>;
}

/**
 * Default Amazon Bedrock Runtime invoker using AWS SDK v3 and the Lambda
 * execution IAM role (zero static credentials or API keys).
 */
export async function createDefaultBedrockClient(region?: string): Promise<BedrockClientLike> {
  // Dynamic import keeps frontend unit tests decoupled from @aws-sdk/client-bedrock-runtime
  const sdkName = '@aws-sdk/client-bedrock-runtime';
  const sdk = (await import(/* @vite-ignore */ sdkName)) as {
    BedrockRuntimeClient: new (cfg: { region: string }) => {
      send: (cmd: unknown) => Promise<{
        output?: { message?: { content?: Array<{ text?: string }> } };
      }>;
    };
    ConverseCommand: new (input: BedrockConverseInput) => unknown;
  };

  const client = new sdk.BedrockRuntimeClient({
    region: region || process.env.AWS_REGION || 'us-east-1',
  });

  return {
    async converse(input: BedrockConverseInput): Promise<string> {
      const response = await client.send(new sdk.ConverseCommand(input));
      const blocks = response.output?.message?.content ?? [];
      return blocks.map((b) => b.text ?? '').join('\n').trim();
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
      'anthropic.claude-3-5-sonnet-20241022-v2:0';
  }

  async generateOpening(
    object: KeepsakeObject,
    language = 'en'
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
    });

    const validated = validateConversationModelOutput(raw, '', object.name);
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

    const raw = await this.client.converse({
      modelId: this.modelId,
      system: [{ text: systemPrompt }],
      messages: bedrockMessages,
      inferenceConfig: { maxTokens: 550, temperature: 0.65 },
    });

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
