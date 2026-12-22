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

export interface KeepsakeObject {
  id: string;
  name: string;
  subtitle: string;
  archetype: ObjectArchetype;
  imageUrl: string;
  editorialCaption: string;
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
  | 'funny_ordinary'
  | 'bittersweet'
  | 'adventurous'
  | 'hesitant'
  | 'neutral';

export interface ExtractedMemoryContext {
  people: string[];
  places: string[];
  timeMarkers: string[];
  latestPeople: string[];
  latestPlaces: string[];
  latestTimeMarkers: string[];
  tone: EmotionalRegister;
  coveredTopics: Set<ConversationDimension>;
}

export type ConversationDimension =
  | 'origin'
  | 'person'
  | 'place'
  | 'moment'
  | 'present_day'
  | 'meaning';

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
  engineMode: 'contextual-simulation' | 'live-llm';
}

export interface StoryEngineProvider {
  readonly mode: 'contextual-simulation' | 'live-llm';
  readonly providerLabel: string;

  getOpeningGreeting(object: KeepsakeObject): Promise<string>;

  generateNextReply(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<string>;

  synthesizeStory(params: {
    object: KeepsakeObject;
    messages: ConversationMessage[];
  }): Promise<Omit<KeepsakeStory, 'id' | 'createdAt' | 'updatedAt'>>;
}
