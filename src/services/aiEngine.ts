import type {
  ConversationMessage,
  KeepsakeObject,
  KeepsakeStory,
  StoryEngineProvider,
} from '../types/keepsake';
import { ContextualSimulatedEngine } from './contextualSimulator';

/**
 * Clean LLM adapter ready for future AWS Bedrock / API Gateway or OpenAI-compatible
 * integration when VITE_KEEP_LLM_ENDPOINT is configured.
 *
 * When no remote endpoint is configured (default prototype mode), Keepsake uses
 * ContextualSimulatedEngine and transparently indicates local simulation mode
 * without pretending cloud LLM or image vision is active.
 */
export class RemoteLLMEngine implements StoryEngineProvider {
  readonly mode = 'live-llm' as const;
  readonly providerLabel = 'Connected Cloud Story Model';
  private readonly endpoint: string;
  private readonly apiKey?: string;

  constructor(endpoint: string, apiKey?: string) {
    this.endpoint = endpoint;
    this.apiKey = apiKey;
  }

  private async postJson<T>(path: string, payload: unknown): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    const response = await fetch(`${this.endpoint.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(`Story API request failed with HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  }

  async getOpeningGreeting(object: KeepsakeObject): Promise<string> {
    const data = await this.postJson<{ reply: string }>('/opening', { object });
    return data.reply;
  }

  async generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<string> {
    const data = await this.postJson<{ reply: string }>('/reply', params);
    return data.reply;
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>> {
    return this.postJson<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>(
      '/synthesize',
      params
    );
  }
}

export function createStoryEngine(): StoryEngineProvider {
  const endpoint = import.meta.env.VITE_KEEP_LLM_ENDPOINT as string | undefined;
  const apiKey = import.meta.env.VITE_KEEP_LLM_API_KEY as string | undefined;

  if (endpoint && endpoint.trim().length > 0) {
    return new RemoteLLMEngine(endpoint.trim(), apiKey);
  }

  return new ContextualSimulatedEngine();
}

export const storyEngine: StoryEngineProvider = createStoryEngine();
