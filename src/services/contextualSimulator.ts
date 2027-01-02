import type {
  ConversationMemoryState,
  ConversationMessage,
  EngineActionResult,
  KeepsakeObject,
  KeepsakeStory,
  StoryEngineProvider,
  StructuredConversationResponse,
} from '../types/keepsake';
import {
  buildConversationMemoryState,
  extractConfirmedMemoryRecord,
} from './memoryExtractor';
import { builtInOpening, builtInReply } from './builtInInterview';
import { ownSentencesStory } from './ownerStory';
import { titleFor } from './retelling';

/** The card without AI: the sentences the owner settled, in order, told about the object. */
export function simulateStory(
  object: KeepsakeObject,
  messages: ConversationMessage[]
): Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    objectId: object.id,
    objectName: object.name,
    imageUrl: object.imageUrl,
    ...ownSentencesStory(object.name, messages, { retell: true }),
    title: titleFor(object.name),
    // The title already names the object, and any other line would be one the owner never said.
    introduction: '',
    conversation: messages,
    engineMode: 'contextual-simulation',
    memoryRecord: extractConfirmedMemoryRecord(messages),
  };
}

export class ContextualSimulatedEngine implements StoryEngineProvider {
  readonly configuredMode = 'contextual-simulation' as const;
  readonly providerLabel = 'Local Simulation Mode';
  private readonly simulatedDelayMs: number;

  constructor(simulatedDelayMs = 450) {
    this.simulatedDelayMs = simulatedDelayMs;
  }

  private async pause(): Promise<void> {
    if (this.simulatedDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.simulatedDelayMs));
    }
  }

  async getOpeningGreeting(
    object: KeepsakeObject
  ): Promise<EngineActionResult<StructuredConversationResponse>> {
    return {
      data: {
        reply: builtInOpening(object.archetype),
        detected_entities: { people: [], places: [], events: [] },
        emotional_tone: 'warm',
        suggested_follow_up: true,
      },
      activeMode: 'contextual-simulation',
    };
  }

  async generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState?: ConversationMemoryState;
  }): Promise<EngineActionResult<StructuredConversationResponse>> {
    await this.pause();
    const memoryState =
      params.memoryState ?? buildConversationMemoryState(params.messages);
    const reply = builtInReply(params.object, params.messages, memoryState);
    const valuesOf = (facts: Array<{ value: string }>) => facts.map((f) => f.value);
    return {
      data: {
        reply,
        detected_entities: {
          people: valuesOf(memoryState.entitiesConfirmed.people),
          places: valuesOf(memoryState.entitiesConfirmed.places),
          events: valuesOf(memoryState.entitiesConfirmed.events),
        },
        emotional_tone: memoryState.latestTone,
        suggested_follow_up: reply.includes('?'),
      },
      activeMode: 'contextual-simulation',
    };
  }

  async synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>> {
    if (params.existingStory?.hasManualEdits && !params.allowOverwriteManualEdits) {
      const { id: _id, createdAt: _c, updatedAt: _u, ...preserved } = params.existingStory;
      return {
        data: {
          ...preserved,
          conversation: params.messages,
        },
        activeMode: 'contextual-simulation',
      };
    }

    await this.pause();
    return {
      data: simulateStory(params.object, params.messages),
      activeMode: 'contextual-simulation',
    };
  }
}
