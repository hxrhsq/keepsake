import type { OwnerStatement } from '../services/ownerWords';

export type AppView =
  | 'landing'
  | 'choose-object'
  | 'conversation'
  | 'before-we-write'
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

/**
 * Something an AI model reported as visible in the object's photo.
 * It is never a memory and never counts as something the owner said.
 */
export interface PhotoObservation {
  id: string;
  detail: string;
  status: 'seen' | 'confirmed' | 'dismissed';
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
  /** Present (possibly empty) only after an AI model actually looked at the photo. */
  photoObservations?: PhotoObservation[];
}

export interface ConversationMessage {
  id: string;
  sender: 'object' | 'person';
  text: string;
  timestamp: string;
  /** Photo details an object message was, or may have been, based on. */
  photoObservationIds?: string[];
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
  /** Populated when a model-produced record was checked against the user's own words. */
  verificationNotes?: {
    droppedUnverified: string[];
    demotedToUncertain: string[];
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
  | 'low_evidence_sentence';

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
  /** What local simulation noticed. The AI is not asked for these. */
  detected_entities?: {
    people: string[];
    places: string[];
    events: string[];
  };
  emotional_tone?: string;
  suggested_follow_up?: boolean;
  /** Photo details this reply is, or may be, based on. */
  photo_detail_ids?: string[];
  /** Present when the AI gave no usable answer and did not write this text. */
  fallback_reasons?: string[];
}

export interface StructuredStorySynthesisOutput {
  title: string;
  introduction: string;
  body: string;
  people: string[];
  places: string[];
  /** Present when the AI gave no usable answer and did not write this text. */
  fallback_reasons?: string[];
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

export type StoryProvenanceLabel = 'Interview' | 'Photo' | 'User note';

export interface StoryProvenanceLine {
  label: StoryProvenanceLabel;
  text: string;
  /** ID of the person's conversation message this line restates. */
  sourceMessageId?: string;
}

/** What the owner decided about one of their sentences before the story was written. */
export interface OwnerChoice {
  /** ID from listOwnerStatements in src/services/ownerWords.ts. */
  statementId: string;
  /** Missing when the sentence comes from the owner's note. */
  messageId?: string;
  /** The sentence when the owner chose. If the answer reads differently now, they are asked again. */
  original: string;
  action: 'keep' | 'edit' | 'leave-out';
  /** The owner's new wording, only for 'edit'. */
  edited?: string;
}

/**
 * What a story sentence can be compared with. Worked out by src/services/storyTrace.ts each
 * time a card is shown. 'said' means there is a quote to show, not that the sentence is right.
 */
export interface StorySentenceTrace {
  sentence: string;
  sourceMessageIds: string[];
  photoObservationIds: string[];
  kind: 'said' | 'photo' | 'unsupported' | 'edited';
}

/** The card's text before the owner's first edit; shows which sentences they changed. */
export interface StoryTextBeforeEdits {
  objectName: string;
  introduction: string;
  body: string;
  /** True when the card had already been edited before Keepsake kept this copy. */
  hadEarlierEdits?: boolean;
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
  cloudImageKey?: string;
  cloudSyncedAt?: string;
  /** True for the static preloaded example card (no interview or AI call). */
  isDemo?: boolean;
  /** Exact honesty disclosure that a fictional demo card must display. */
  demoDisclosure?: string;
  /** Optional per-line provenance labels shown instead of plain prose. */
  provenanceLines?: StoryProvenanceLine[];
  /** Details seen in the photo. Label them as such; never attribute them to the owner. */
  photoObservations?: PhotoObservation[];
  textBeforeEdits?: StoryTextBeforeEdits;
  /**
   * The statements the owner kept or reworded before the story was written, in order. Left-out
   * ones are not listed. Missing on stories written without that step; those use `conversation`.
   */
  ownerStatements?: OwnerStatement[];
  /** What the owner typed about the object before the interview, unchanged. May hold left-out sentences. */
  ownerNote?: string;
  /**
   * The owner's choices, so they can change them later. Holds the text of left-out sentences:
   * never quote it or show it to anyone else.
   */
  ownerChoices?: OwnerChoice[];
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

  synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
    existingStory?: KeepsakeStory | null;
    allowOverwriteManualEdits?: boolean;
  }): Promise<EngineActionResult<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>>;
}
