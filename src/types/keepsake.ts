export type AppView =
  | 'landing'
  | 'choose-object'
  | 'conversation'
  | 'story-card'
  | 'collection';

export type ObjectArchetype =
  | 'camera'
  | 'jacket'
  | 'vinyl'
  | 'watch'
  | 'mug'
  | 'postcard'
  | 'toy'
  | 'letter'
  | 'custom';

export interface ObjectPersonalityProfile {
  archetype: ObjectArchetype;
  categoryLabel: string;
  traits: string[];
  voiceGuidance: string;
}

export interface KeepsakeObject {
  id: string;
  name: string;
  subtitle: string;
  archetype: ObjectArchetype;
  imageUrl: string;
  editorialCaption: string;
  userDescription?: string;
  isUploadedImage?: boolean;
  isCustom?: boolean;
}

export interface ConversationMessage {
  id: string;
  sender: 'object' | 'person';
  text: string;
  timestamp: string;
}

export type EmotionalRegister =
  | 'warm'
  | 'nostalgic'
  | 'funny_ordinary'
  | 'bittersweet'
  | 'adventurous'
  | 'hesitant'
  | 'neutral';

export type ConversationTopic =
  | 'origin'
  | 'giver_or_people'
  | 'places'
  | 'moments'
  | 'present_day'
  | 'meaning';

export interface TraceableFact {
  value: string;
  sourceMessageId: string;
  excerpt: string;
  confidence: 'confirmed' | 'uncertain';
}

export interface UserCorrection {
  sourceMessageId: string;
  replacedValue?: string;
  correctedValue: string;
  category: 'person' | 'place' | 'date' | 'detail';
  rawText: string;
}

export interface ConversationMemoryState {
  topicsIntroduced: ConversationTopic[];
  topicsAnswered: ConversationTopic[];
  entitiesConfirmed: {
    people: TraceableFact[];
    relationships: TraceableFact[];
    places: TraceableFact[];
    events: TraceableFact[];
    dates: TraceableFact[];
  };
  unresolvedReferences: TraceableFact[];
  questionsAlreadyAsked: string[];
  userCorrections: UserCorrection[];
  conversationSummary: string;
  latestTone: EmotionalRegister;
  latestMentionedPeople: string[];
  latestMentionedPlaces: string[];
  latestUserAnsweredSubstantively: boolean;
}

export interface ConfirmedMemoryRecord {
  confirmedPeople: TraceableFact[];
  confirmedRelationships: TraceableFact[];
  confirmedLocations: TraceableFact[];
  confirmedEvents: TraceableFact[];
  confirmedDates: TraceableFact[];
  directStatements: Array<{
    messageId: string;
    text: string;
  }>;
  uncertainDetails: TraceableFact[];
  userCorrections: UserCorrection[];
}

export interface StructuredConversationResponse {
  reply: string;
  detected_entities: {
    people: string[];
    places: string[];
    events: string[];
  };
  emotional_tone: string;
  suggested_follow_up: boolean;
}

export interface StructuredStorySynthesisOutput {
  title: string;
  introduction: string;
  body: string;
  people: string[];
  places: string[];
}

export type EngineExecutionMode =
  | 'live-llm'
  | 'contextual-simulation'
  | 'fallback-simulation';

export interface EngineActionResult<T> {
  data: T;
  activeMode: EngineExecutionMode;
  fallbackNotice?: string;
}

export interface KeepsakeStory {
  id: string;
  objectId: string;
  objectName: string;
  imageUrl: string;
  title: string;
  introduction: string;
  body: string;
  people: string[];
  places: string[];
  createdAt: string;
  updatedAt: string;
  conversation: ConversationMessage[];
  engineMode: EngineExecutionMode;
  hasManualEdits?: boolean;
  memoryRecord?: ConfirmedMemoryRecord;
}

export interface StoryEngineProvider {
  readonly configuredMode: 'live-llm' | 'contextual-simulation';
  readonly providerLabel: string;

  getOpeningGreeting(
    object: KeepsakeObject
  ): Promise<EngineActionResult<StructuredConversationResponse>>;

  generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryState?: ConversationMemoryState;
  }): Promise<EngineActionResult<StructuredConversationResponse>>;

  extractConfirmedMemory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<EngineActionResult<ConfirmedMemoryRecord>>;

  synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>>;
}
