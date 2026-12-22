import type {
  ConversationDimension,
  ConversationMessage,
  EmotionalRegister,
  ExtractedMemoryContext,
} from '../types/keepsake';

const KNOWN_PLACES = [
  'California',
  'New York',
  'Brooklyn',
  'Manhattan',
  'Queens',
  'Chicago',
  'Boston',
  'Seattle',
  'Portland',
  'Austin',
  'San Francisco',
  'Los Angeles',
  'Big Sur',
  'Oregon',
  'Maine',
  'Vermont',
  'Colorado',
  'Texas',
  'Ohio',
  'Michigan',
  'Montana',
  'Arizona',
  'New Orleans',
  'Philadelphia',
  'Washington',
  'Virginia',
  'North Carolina',
  'Florida',
  'New England',
  'Midwest',
  'London',
  'Paris',
  'Berlin',
  'Rome',
  'Milan',
  'Florence',
  'Venice',
  'Lisbon',
  'Porto',
  'Madrid',
  'Barcelona',
  'Amsterdam',
  'Dublin',
  'Edinburgh',
  'Glasgow',
  'Scotland',
  'Ireland',
  'Wales',
  'Cornwall',
  'Yorkshire',
  'Oxford',
  'Cambridge',
  'Brighton',
  'Bristol',
  'Manchester',
  'Vienna',
  'Prague',
  'Copenhagen',
  'Stockholm',
  'Oslo',
  'Zurich',
  'Geneva',
  'Brussels',
  'Antwerp',
  'Munich',
  'Hamburg',
  'Athens',
  'France',
  'Italy',
  'Spain',
  'Portugal',
  'Germany',
  'England',
  'Europe',
  'America',
  'Canada',
  'Montreal',
  'Toronto',
  'Vancouver',
];

const NON_PLACE_PROPER_WORDS = new Set([
  'I',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
  'Christmas',
  'Easter',
  'Thanksgiving',
  'Polaroid',
  'Kodak',
  'Nikon',
  'Canon',
  'Leica',
  'Sony',
  'Beatles',
  'Dad',
  'Mom',
  'Mum',
  'Father',
  'Mother',
  'Grandma',
  'Grandpa',
  'Grandmother',
  'Grandfather',
  'Yes',
  'No',
  'Yeah',
  'Well',
  'Honestly',
  'Actually',
  'Maybe',
]);

const RELATIONSHIP_PATTERNS: Array<{ regex: RegExp; normalize?: (match: string) => string }> = [
  {
    regex: /\bmy\s+(?:late\s+)?(?:grandmother|grandma|nan|nana|oma)(?:\s+[A-Z][a-z]+)?\b/gi,
  },
  {
    regex: /\bmy\s+(?:late\s+)?(?:grandfather|grandpa|granddad|opa)(?:\s+[A-Z][a-z]+)?\b/gi,
  },
  {
    regex: /\bmy\s+(?:late\s+)?(?:dad|father|pop|pops)\b/gi,
  },
  {
    regex: /\bmy\s+(?:late\s+)?(?:mom|mum|mother)\b/gi,
  },
  {
    regex: /\bmy\s+(?:older\s+|younger\s+|twin\s+|little\s+|big\s+)?(?:sister|brother)(?:\s+[A-Z][a-z]+)?\b/gi,
  },
  {
    regex: /\bmy\s+(?:best\s+friend|childhood\s+friend|close\s+friend|college\s+roommate|roommate|flatmate|housemate)(?:\s+[A-Z][a-z]+)?\b/gi,
  },
  {
    regex: /\bmy\s+friend\s+[A-Z][a-z]+\b/g,
  },
  {
    regex: /\bmy\s+(?:partner|wife|husband|spouse|fianc[eé]e?|girlfriend|boyfriend|ex-partner|ex-boyfriend|ex-girlfriend|ex)\b/gi,
  },
  {
    regex: /\bmy\s+(?:aunt|uncle|cousin|niece|nephew|daughter|son|parents|grandparents)(?:\s+[A-Z][a-z]+)?\b/gi,
  },
  {
    regex: /\b(?:Aunt|Uncle|Grandma|Grandpa)\s+[A-Z][a-z]+\b/g,
  },
];

function formatLabel(raw: string): string {
  const trimmed = raw.trim().replace(/[.,!?;:]+$/, '');
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function addUniqueCaseInsensitive(target: string[], candidate: string): void {
  const cleaned = formatLabel(candidate);
  if (!cleaned) return;
  const lower = cleaned.toLowerCase();

  // If a more specific label exists or replaces a generic one (e.g. "My friend Clara" vs "My friend")
  const existingIdx = target.findIndex((item) => item.toLowerCase() === lower);
  if (existingIdx === -1) {
    target.push(cleaned);
  }
}

export function extractPeopleFromText(text: string): string[] {
  const found: string[] = [];

  for (const { regex } of RELATIONSHIP_PATTERNS) {
    const matches = text.match(regex);
    if (matches) {
      for (const m of matches) {
        addUniqueCaseInsensitive(found, m);
      }
    }
  }

  // Named people introduced via "with Sarah", "from Julian", "named Clara"
  const namedPersonRegex =
    /\b(?:with|from|named|called)\s+([A-Z][a-z]{2,18})(?:\s+and\s+([A-Z][a-z]{2,18}))?\b/g;
  let match: RegExpExecArray | null;
  while ((match = namedPersonRegex.exec(text)) !== null) {
    const candidates = [match[1], match[2]].filter(Boolean) as string[];
    for (const candidate of candidates) {
      if (
        !NON_PLACE_PROPER_WORDS.has(candidate) &&
        !KNOWN_PLACES.some((p) => p.toLowerCase() === candidate.toLowerCase()) &&
        !found.some((existing) => existing.toLowerCase().includes(candidate.toLowerCase()))
      ) {
        addUniqueCaseInsensitive(found, candidate);
      }
    }
  }

  return found;
}

export function extractPlacesFromText(text: string, knownPeople: string[] = []): string[] {
  const found: string[] = [];

  for (const place of KNOWN_PLACES) {
    const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    if (re.test(text)) {
      const exactMatch = text.match(re);
      addUniqueCaseInsensitive(found, exactMatch ? exactMatch[0] : place);
    }
  }

  // Preposition-anchored proper place names: "in Lisbon", "across Montana", "near Lake Como", "to Brighton"
  const prepPlaceRegex =
    /\b(?:in|to|across|around|near|outside|through|visit(?:ed|ing)?|left)\s+([A-Z][a-z]{2,18}(?:\s+[A-Z][a-z]{2,18})?)\b/g;
  let match: RegExpExecArray | null;
  while ((match = prepPlaceRegex.exec(text)) !== null) {
    const candidate = match[1].trim();
    const firstWord = candidate.split(/\s+/)[0];
    const isPerson = knownPeople.some((p) =>
      p.toLowerCase().includes(candidate.toLowerCase())
    );
    if (!NON_PLACE_PROPER_WORDS.has(firstWord) && !isPerson) {
      addUniqueCaseInsensitive(found, candidate);
    }
  }

  // Explicit everyday settings mentioned by the user ("my first apartment", "a flea market", "a garage sale")
  const settingRegex =
    /\b(?:my\s+first\s+apartment|our\s+first\s+apartment|a\s+flea\s+market|a\s+thrift\s+(?:shop|store)|a\s+garage\s+sale|a\s+record\s+(?:shop|store)|my\s+childhood\s+bedroom)\b/gi;
  const settings = text.match(settingRegex);
  if (settings) {
    for (const s of settings) {
      addUniqueCaseInsensitive(found, s);
    }
  }

  return found;
}

export function extractTimeMarkersFromText(text: string): string[] {
  const markers: string[] = [];
  const patterns = [
    /\b(?:in\s+)?the\s+(?:19[5-9]0s|20[0-2]0s|'[6-9]0s)\b/gi,
    /\b(?:in|back\s+in|summer\s+of|winter\s+of|autumn\s+of|fall\s+of|spring\s+of)\s+(?:19[4-9]\d|20[0-2]\d)\b/gi,
    /\bwhen\s+I\s+(?:graduated(?:\s+from\s+(?:college|university|high\s+school))?|moved(?:\s+out)?|turned\s+\w+|was\s+(?:a\s+kid|young|growing\s+up|\d+))\b/gi,
  ];

  for (const regex of patterns) {
    const matches = text.match(regex);
    if (matches) {
      for (const m of matches) {
        addUniqueCaseInsensitive(markers, m);
      }
    }
  }

  return markers;
}

export function detectEmotionalRegister(text: string): EmotionalRegister {
  const lower = text.toLowerCase();

  if (
    /\b(passed away|died|funeral|grief|miss (?:him|her|them)|lost (?:him|her|them)|divorce|broke up|breakup|ex\b|complicated|hard time|uncomfortable|regret|never spoke|estranged|hospital|sick)\b/.test(
      lower
    )
  ) {
    return 'bittersweet';
  }

  if (
    /\b(don't remember|not sure|can't recall|nothing special|hard to say|i guess|honestly no idea|just an old)\b/.test(
      lower
    ) &&
    text.trim().split(/\s+/).length < 14
  ) {
    return 'hesitant';
  }

  if (
    /\b(laugh|laughed|laughing|funny|hilarious|garage sale|thrift|flea market|three dollars|five bucks|cheap|accident|spilled|stole|borrowed and never|weird|random|overheated)\b/.test(
      lower
    )
  ) {
    return 'funny_ordinary';
  }

  if (
    /\b(road trip|adventure|adventures|traveled|travelled|backpack|train across|coast|concert|festival|summer|highway|flight|moved to)\b/.test(
      lower
    )
  ) {
    return 'adventurous';
  }

  if (
    /\b(gave|gift|loved|favorite|favourite|smile|warm|special|always|every morning|together)\b/.test(
      lower
    )
  ) {
    return 'warm';
  }

  return 'neutral';
}

export function analyzeConversationMemory(
  messages: ConversationMessage[]
): ExtractedMemoryContext {
  const userMessages = messages.filter((m) => m.sender === 'person');
  const objectMessages = messages.filter((m) => m.sender === 'object');

  const people: string[] = [];
  const places: string[] = [];
  const timeMarkers: string[] = [];

  for (const msg of userMessages) {
    const msgPeople = extractPeopleFromText(msg.text);
    for (const p of msgPeople) addUniqueCaseInsensitive(people, p);

    const msgPlaces = extractPlacesFromText(msg.text, people);
    for (const pl of msgPlaces) addUniqueCaseInsensitive(places, pl);

    const msgTimes = extractTimeMarkersFromText(msg.text);
    for (const t of msgTimes) addUniqueCaseInsensitive(timeMarkers, t);
  }

  const latestUserText =
    userMessages.length > 0 ? userMessages[userMessages.length - 1].text : '';
  const latestPeople = extractPeopleFromText(latestUserText);
  const latestPlaces = extractPlacesFromText(latestUserText, people);
  const latestTimeMarkers = extractTimeMarkersFromText(latestUserText);
  const tone = detectEmotionalRegister(latestUserText);

  const coveredTopics = new Set<ConversationDimension>();
  const allUserLower = userMessages.map((m) => m.text.toLowerCase()).join(' ');
  const allObjectLower = objectMessages.map((m) => m.text.toLowerCase()).join(' ');

  if (
    /\b(gave|bought|found|got|inherited|picked up|gifted|handed|came from|started)\b/.test(
      allUserLower
    ) ||
    /\b(how did i end up|first meet|first time)\b/.test(allObjectLower)
  ) {
    coveredTopics.add('origin');
  }
  if (people.length > 0 || /\b(who was|anyone else|particular reason)\b/.test(allObjectLower)) {
    coveredTopics.add('person');
  }
  if (
    places.length > 0 ||
    /\b(where did we go|any adventures|take me anywhere)\b/.test(allObjectLower)
  ) {
    coveredTopics.add('place');
  }
  if (
    /\b(one moment|specific moment|particular day|small detail|habit of)\b/.test(allObjectLower)
  ) {
    coveredTopics.add('moment');
  }
  if (/\b(keep me these days|where do i live now|still use me)\b/.test(allObjectLower)) {
    coveredTopics.add('present_day');
  }
  if (/\b(why you kept me|held onto me|never threw me out)\b/.test(allObjectLower)) {
    coveredTopics.add('meaning');
  }

  return {
    people,
    places,
    timeMarkers,
    latestPeople,
    latestPlaces,
    latestTimeMarkers,
    tone,
    coveredTopics,
  };
}
