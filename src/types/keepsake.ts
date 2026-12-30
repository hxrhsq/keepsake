export type AppView =
  | 'landing'
  | 'choose-object'
  | 'conversation'
  | 'fact-confirm'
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

export type FactCategory =
  | 'person'
  | 'relationship'
  | 'place'
  | 'event'
  | 'date'
  | 'uncertain'
  | 'user-confirmed';

/**
 * Owner decisions made on the fact confirmation gate. They are re-applied on every
 * re-extraction so a recompile never silently resurrects a detail the owner removed
 * or re-hedges a detail the owner vouched for.
 */
export interface FactDecisions {
  /** Normalized fact values the owner chose to leave out of the story. */
  excluded: string[];
  /** Normalized fact values the owner explicitly marked as certain. */
  upgraded: string[];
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
  /** Details the owner explicitly vouched for as certain during fact confirmation. */
  userConfirmedDetails?: TraceableFact[];
  /** Populated when a model-produced record was checked against the user's own words. */
  verificationNotes?: {
    droppedUnverified: string[];
    demotedToUncertain: string[];
    /** Values the owner chose to leave out at the fact confirmation gate. */
    userExcluded?: string[];
    /** ISO timestamp of the owner's explicit "these facts are correct" confirmation. */
    userConfirmedAt?: string;
  };
}

export type StoryVerificationIssueKind =
  | 'unsupported_number'
  | 'unsupported_place'
  | 'unsupported_proper_noun'
  | 'unsupported_relationship'
  | 'unsupported_emotion'
  | 'uncertain_presented_as_fact'
  | 'superseded_detail'
  | 'negated_fact_reversed'
  | 'low_evidence_sentence'
  | 'user_excluded_detail';

export interface StoryVerificationIssue {
  kind: StoryVerificationIssueKind;
  value: string;
  field: 'title' | 'introduction' | 'body';
  sentence: string;
}

export interface StoryVerificationResult {
  passed: boolean;
  issues: StoryVerificationIssue[];
  sentencesChecked: number;
  verifiedAt: string;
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
  verification?: StoryVerificationResult;
  /** Owner decisions from the fact confirmation gate (persisted so recompiles honor them). */
  factDecisions?: FactDecisions;
  /** ISO timestamp when the owner explicitly confirmed the fact list. */
  factConfirmedAt?: string;
  cloudImageKey?: string;
  cloudImageDataSignature?: string;
  cloudSyncedAt?: string;
}

export type CloudSyncStatus = 'off' | 'syncing' | 'synced' | 'error';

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

  /** Stage B only: compose a story from an already extracted (and owner-reviewed) record. */
  synthesizeStoryFromRecord(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    memoryRecord: ConfirmedMemoryRecord;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>>;

  synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>>;
}
