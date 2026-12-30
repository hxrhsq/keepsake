import type {
  ConfirmedMemoryRecord,
  ConversationMemoryState,
  ConversationMessage,
  ConversationTopic,
  EmotionalRegister,
  TraceableFact,
  UserCorrection,
} from '../types/keepsake';

export const KNOWN_PLACES = [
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
  'Sorry',
  'Wait',
  'Not',
  'Nothing',
]);

/**
 * Unicode-aware building blocks.
 *
 * `[A-Z][a-z]+` and `\b` only understand ASCII letters, so an accented name or
 * place used to be cut short (`Zoë` → `Zo`, `Montréal` → `Montr`). `\b` stays
 * ASCII-only even under the `u` flag, so word boundaries are expressed as
 * "not preceded / not followed by a letter or digit" look-arounds instead.
 */
const NAME_TOKEN = '\\p{Lu}\\p{Ll}+';
const NAME_TOKEN_BOUNDED = '\\p{Lu}\\p{Ll}{2,18}';
/** Characters allowed inside a short correction label ("Seattle", "my aunt Zoë"). */
const LABEL_CHARS = "[\\p{L}\\p{N}'\\u2019\\s]";
const NOT_AFTER_WORD = '(?<![\\p{L}\\p{N}])';
const NOT_BEFORE_WORD = '(?![\\p{L}\\p{N}])';
const unicodePattern = (source: string): RegExp => new RegExp(source, 'gu');

const RELATIONSHIP_PATTERNS: RegExp[] = [
  unicodePattern(
    `${NOT_AFTER_WORD}[Mm]y\\s+(?:late\\s+)?(?:grandmother|grandma|nan|nana|oma)(?:\\s+${NAME_TOKEN})?${NOT_BEFORE_WORD}`
  ),
  unicodePattern(
    `${NOT_AFTER_WORD}[Mm]y\\s+(?:late\\s+)?(?:grandfather|grandpa|granddad|opa)(?:\\s+${NAME_TOKEN})?${NOT_BEFORE_WORD}`
  ),
  unicodePattern(`${NOT_AFTER_WORD}[Mm]y\\s+(?:late\\s+)?(?:dad|father|pop|pops)${NOT_BEFORE_WORD}`),
  unicodePattern(`${NOT_AFTER_WORD}[Mm]y\\s+(?:late\\s+)?(?:mom|mum|mother)${NOT_BEFORE_WORD}`),
  unicodePattern(
    `${NOT_AFTER_WORD}[Mm]y\\s+(?:older\\s+|younger\\s+|twin\\s+|little\\s+|big\\s+)?(?:sister|brother)(?:\\s+${NAME_TOKEN})?${NOT_BEFORE_WORD}`
  ),
  unicodePattern(
    `${NOT_AFTER_WORD}[Mm]y\\s+(?:best\\s+friend|childhood\\s+friend|close\\s+friend|college\\s+roommate|roommate|flatmate|housemate)(?:\\s+${NAME_TOKEN})?${NOT_BEFORE_WORD}`
  ),
  unicodePattern(`${NOT_AFTER_WORD}[Mm]y\\s+friend\\s+${NAME_TOKEN}${NOT_BEFORE_WORD}`),
  unicodePattern(
    `${NOT_AFTER_WORD}[Mm]y\\s+(?:partner|wife|husband|spouse|fianc[eé]e?|girlfriend|boyfriend|ex-partner|ex-boyfriend|ex-girlfriend|ex)${NOT_BEFORE_WORD}`
  ),
  unicodePattern(
    `${NOT_AFTER_WORD}[Mm]y\\s+(?:aunt|uncle|cousin|niece|nephew|daughter|son|parents|grandparents)(?:\\s+${NAME_TOKEN})?${NOT_BEFORE_WORD}`
  ),
  unicodePattern(`${NOT_AFTER_WORD}(?:Aunt|Uncle|Grandma|Grandpa)\\s+${NAME_TOKEN}${NOT_BEFORE_WORD}`),
];

const EVENT_PATTERNS: Array<{ regex: RegExp; label?: string }> = [
  { regex: /\bgraduat(?:ed|ion)(?:\s+from\s+(?:college|university|high\s+school))?\b/gi },
  { regex: /\broad\s+trip\b/gi },
  { regex: /\bmoved\s+(?:to|into|out)\b/gi },
  { regex: /\bwedding\b/gi },
  { regex: /\bconcert\b/gi },
  { regex: /\bfestival\b/gi },
  { regex: /\bfirst\s+apartment\b/gi },
  { regex: /\bcollege\s+years?\b/gi },
  { regex: /\bsummer\s+(?:vacation|trip|holiday)\b/gi },
  { regex: /\bbirthday\b/gi },
  { regex: /\bChristmas\b/g },
  { regex: /\bThanksgiving\b/g },
];

const UNCERTAINTY_CUE_REGEX =
  /\b(maybe|perhaps|probably|possibly|i\s+think|i\s+believe|not\s+(?:really\s+)?sure|might\s+have\s+been|could\s+have\s+been|around\s+\d{4}|roughly|i\s+guess|can['\u2019]?t\s+(?:really\s+)?remember|don['\u2019]?t\s+(?:really\s+)?remember)\b/i;

/**
 * Typographic apostrophes (`’`) are common in real transcripts and used to slip
 * past every `don'?t` pattern, so they are normalised to `'` before matching.
 */
const NORMALIZE_APOSTROPHES = /[\u2018\u2019\u02BC]/g;

const DECLINE_LEAD =
  '(?:honestly|really|actually|truly|well|oh|um|hmm|yeah|yes|yep|no|nope|ok|okay|sorry)';
const DECLINE_ADVERB = '(?:really|honestly|actually|truly|definitely)';
const DECLINE_TAIL = '(?:\\s*,?\\s*(?:sorry|thanks|thank\\s+you|no\\s+worries))?';

/**
 * Whole-message declines only. The entire message must be a refusal to answer,
 * optionally wrapped in filler words ("I really don't know.", "No, I can't
 * recall, sorry."). Staying anchored is what keeps an answer that merely starts
 * with a decline — "I don't know the name of the shop" — out of this pattern.
 */
const NON_ANSWER_REGEX = new RegExp(
  `^(?:${DECLINE_LEAD}\\s*,?\\s*)*(?:i\\s+)?(?:${DECLINE_ADVERB}\\s+)*` +
    `(?:don'?t\\s+(?:${DECLINE_ADVERB}\\s+)*(?:remember|know|recall)` +
    `|can'?t\\s+(?:${DECLINE_ADVERB}\\s+)*(?:remember|recall|say)` +
    `|not\\s+(?:${DECLINE_ADVERB}\\s+)*sure` +
    `|no\\s+idea|hard\\s+to\\s+say|nothing\\s+(?:specific|comes\\s+to\\s+mind)` +
    `|i\\s+forgot|skip|pass)` +
    `${DECLINE_TAIL}[.!?]*$`,
  'i'
);

function formatLabel(raw: string): string {
  const trimmed = raw.trim().replace(/[.,!?;:]+$/, '');
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function splitIntoClauses(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|;\s*|\s+—\s+|,\s*(?:but|though|although)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isClauseUncertain(clause: string, value: string): boolean {
  if (UNCERTAINTY_CUE_REGEX.test(clause)) {
    // Check if the clause explicitly says "not sure about X" or prefixes X with uncertainty
    const lowerClause = clause.toLowerCase();
    const lowerVal = value.toLowerCase();
    if (lowerClause.includes(lowerVal)) {
      return true;
    }
  }
  return false;
}

export function isNonAnswerOrDecline(text: string): boolean {
  const cleaned = text.trim().replace(NORMALIZE_APOSTROPHES, "'");
  if (!cleaned) return true;
  if (NON_ANSWER_REGEX.test(cleaned)) return true;

  // Short answers expressing inability to remember without adding new details.
  // "don't know" is deliberately absent here: "I don't know the name of the shop"
  // is an answer with content, so only the anchored pattern above may treat a
  // whole message as a decline.
  const words = cleaned.split(/\s+/);
  if (
    words.length <= 10 &&
    /\b(don'?t\s+remember|can'?t\s+remember|not\s+sure|no\s+idea|can'?t\s+recall|forgot)\b/i.test(
      cleaned
    ) &&
    !/\b(but|though|except|only\s+that)\b/i.test(cleaned)
  ) {
    return true;
  }

  return false;
}

function addUniqueFact(target: TraceableFact[], fact: TraceableFact): void {
  const key = fact.value.toLowerCase();
  const existing = target.findIndex((f) => f.value.toLowerCase() === key);
  if (existing === -1) {
    target.push(fact);
  }
}

function removeSupersededFact(target: TraceableFact[], replacedValue: string): void {
  const targetLower = replacedValue.trim().toLowerCase();
  if (!targetLower) return;
  for (let i = target.length - 1; i >= 0; i--) {
    const val = target[i].value.toLowerCase();
    if (
      val === targetLower ||
      val === `my ${targetLower}` ||
      val.replace(/^my\s+/, '') === targetLower.replace(/^my\s+/, '')
    ) {
      target.splice(i, 1);
    }
  }
}

export function extractPeopleFromText(text: string): string[] {
  const found: string[] = [];
  const pushUnique = (val: string) => {
    const formatted = formatLabel(val);
    if (formatted && !found.some((x) => x.toLowerCase() === formatted.toLowerCase())) {
      found.push(formatted);
    }
  };

  for (const regex of RELATIONSHIP_PATTERNS) {
    const matches = text.match(regex);
    if (matches) {
      for (const m of matches) pushUnique(m);
    }
  }

  const namedPersonRegex = unicodePattern(
    `${NOT_AFTER_WORD}(?:with|from|named|called)\\s+(${NAME_TOKEN_BOUNDED})(?:\\s+and\\s+(${NAME_TOKEN_BOUNDED}))?${NOT_BEFORE_WORD}`
  );
  let match: RegExpExecArray | null;
  while ((match = namedPersonRegex.exec(text)) !== null) {
    const candidates = [match[1], match[2]].filter(Boolean) as string[];
    for (const candidate of candidates) {
      if (
        !NON_PLACE_PROPER_WORDS.has(candidate) &&
        !KNOWN_PLACES.some((p) => p.toLowerCase() === candidate.toLowerCase()) &&
        !found.some((existing) => existing.toLowerCase().includes(candidate.toLowerCase()))
      ) {
        pushUnique(candidate);
      }
    }
  }

  return found;
}

export function extractPlacesFromText(text: string, knownPeople: string[] = []): string[] {
  const found: string[] = [];
  const pushUnique = (val: string) => {
    const formatted = formatLabel(val);
    if (formatted && !found.some((x) => x.toLowerCase() === formatted.toLowerCase())) {
      found.push(formatted);
    }
  };

  for (const place of KNOWN_PLACES) {
    const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${NOT_AFTER_WORD}${escaped}${NOT_BEFORE_WORD}`, 'iu');
    const match = text.match(re);
    if (match) {
      pushUnique(match[0]);
    }
  }

  const prepPlaceRegex = unicodePattern(
    `${NOT_AFTER_WORD}(?:in|to|across|around|near|outside|through|visit(?:ed|ing)?|left)\\s+(${NAME_TOKEN_BOUNDED}(?:\\s+${NAME_TOKEN_BOUNDED})?)${NOT_BEFORE_WORD}`
  );
  let match: RegExpExecArray | null;
  while ((match = prepPlaceRegex.exec(text)) !== null) {
    const candidate = match[1].trim();
    const firstWord = candidate.split(/\s+/)[0];
    const isPerson = knownPeople.some((p) =>
      p.toLowerCase().includes(candidate.toLowerCase())
    );
    if (!NON_PLACE_PROPER_WORDS.has(firstWord) && !isPerson) {
      pushUnique(candidate);
    }
  }

  const settingRegex =
    /\b(?:my\s+first\s+apartment|our\s+first\s+apartment|a\s+flea\s+market|a\s+thrift\s+(?:shop|store)|a\s+garage\s+sale|a\s+record\s+(?:shop|store)|my\s+childhood\s+bedroom)\b/gi;
  const settings = text.match(settingRegex);
  if (settings) {
    for (const s of settings) pushUnique(s);
  }

  return found;
}

export function extractTimeMarkersFromText(text: string): string[] {
  const markers: string[] = [];
  const pushUnique = (val: string) => {
    const formatted = formatLabel(val);
    if (formatted && !markers.some((x) => x.toLowerCase() === formatted.toLowerCase())) {
      markers.push(formatted);
    }
  };

  const patterns = [
    /\b(?:in\s+)?the\s+(?:19[5-9]0s|20[0-2]0s|'[6-9]0s)\b/gi,
    /\b(?:in|back\s+in|around|summer\s+of|winter\s+of|autumn\s+of|fall\s+of|spring\s+of)\s+(?:19[4-9]\d|20[0-2]\d)\b/gi,
    /\b(?:19[4-9]\d|20[0-2]\d)\b/g,
    /\bwhen\s+I\s+(?:graduated(?:\s+from\s+(?:college|university|high\s+school))?|moved(?:\s+out)?|turned\s+\w+|was\s+(?:a\s+kid|young|growing\s+up|\d+))\b/gi,
  ];

  for (const regex of patterns) {
    const matches = text.match(regex);
    if (matches) {
      for (const m of matches) {
        // Skip bare year if already captured inside a richer phrase like "in 1998"
        if (/^\d{4}$/.test(m) && markers.some((existing) => existing.includes(m))) {
          continue;
        }
        pushUnique(m);
      }
    }
  }

  return markers;
}

function extractEventsFromText(text: string): string[] {
  const events: string[] = [];
  for (const { regex } of EVENT_PATTERNS) {
    const matches = text.match(regex);
    if (matches) {
      for (const m of matches) {
        const formatted = formatLabel(m);
        if (formatted && !events.some((e) => e.toLowerCase() === formatted.toLowerCase())) {
          events.push(formatted);
        }
      }
    }
  }
  return events;
}

/**
 * Detects explicit user corrections such as:
 * - "Actually it was my uncle, not my dad."
 * - "Sorry, Seattle not Portland."
 * - "Wait, not 1998 — 1999."
 */
export function extractCorrectionsFromMessage(msg: ConversationMessage): UserCorrection[] {
  const corrections: UserCorrection[] = [];
  const text = msg.text.trim();

  // Pattern 1: "<newValue>, not <oldValue>" or "<newValue> not <oldValue>"
  const xNotYRegex = new RegExp(
    `${NOT_AFTER_WORD}(?:actually|sorry|wait|no|i\\s+meant|correction)[,:\\s]+(?:it\\s+was\\s+|in\\s+|from\\s+)?(${LABEL_CHARS}{2,32}?),?\\s+not\\s+(?:in\\s+|from\\s+)?(${LABEL_CHARS}{2,32}?)(?:[.!?]|$)`,
    'giu'
  );
  let match: RegExpExecArray | null;
  while ((match = xNotYRegex.exec(text)) !== null) {
    const correctedValue = formatLabel(match[1]);
    const replacedValue = formatLabel(match[2]);
    if (correctedValue && replacedValue && correctedValue.toLowerCase() !== replacedValue.toLowerCase()) {
      corrections.push({
        sourceMessageId: msg.id,
        replacedValue,
        correctedValue,
        category: inferCorrectionCategory(correctedValue, replacedValue),
        rawText: text,
      });
    }
  }

  // Pattern 2: "not <oldValue> — <newValue>" / "not <oldValue>, it was <newValue>"
  const notXButYRegex = new RegExp(
    `${NOT_AFTER_WORD}not\\s+(?:in\\s+|from\\s+)?(${LABEL_CHARS}{2,28}?)(?:,\\s*(?:it\\s+was|but)\\s+|\\s+[—-]\\s+|\\s+but\\s+)(${LABEL_CHARS}{2,28}?)(?:[.!?]|$)`,
    'giu'
  );
  while ((match = notXButYRegex.exec(text)) !== null) {
    const replacedValue = formatLabel(match[1]);
    const correctedValue = formatLabel(match[2]);
    if (
      correctedValue &&
      replacedValue &&
      !corrections.some((c) => c.correctedValue.toLowerCase() === correctedValue.toLowerCase())
    ) {
      corrections.push({
        sourceMessageId: msg.id,
        replacedValue,
        correctedValue,
        category: inferCorrectionCategory(correctedValue, replacedValue),
        rawText: text,
      });
    }
  }

  // Pattern 1b: sentence-initial "<newValue>, not <oldValue>" without an explicit cue word,
  // e.g. "It was Seattle, not Portland." or "Seattle, not Portland."
  const plainXNotYRegex = new RegExp(
    `(?:^|[.!?]\\s+)(?:it\\s+was\\s+|it\\s+is\\s+|in\\s+|from\\s+)?(\\p{L}[\\p{L}'\\u2019 -]{1,30}?)\\s*,?\\s+not\\s+(?:in\\s+|from\\s+)?(\\p{L}[\\p{L}'\\u2019 -]{1,30}?)(?:[.!?]|,|$)`,
    'giu'
  );
  while ((match = plainXNotYRegex.exec(text)) !== null) {
    const rawNew = match[1].trim();
    const rawOld = match[2].trim();
    const isConciseLabel = (v: string) =>
      v.split(/\s+/).length <= 5 && !/\b(?:i|we|they)\b/i.test(v);
    if (!isConciseLabel(rawNew) || !isConciseLabel(rawOld)) continue;
    const correctedValue = formatLabel(rawNew);
    const replacedValue = formatLabel(rawOld);
    const duplicate = corrections.some(
      (c) =>
        c.correctedValue.toLowerCase() === correctedValue.toLowerCase() &&
        (c.replacedValue ?? '').toLowerCase() === replacedValue.toLowerCase()
    );
    if (correctedValue && replacedValue && correctedValue.toLowerCase() !== replacedValue.toLowerCase() && !duplicate) {
      corrections.push({
        sourceMessageId: msg.id,
        replacedValue,
        correctedValue,
        category: inferCorrectionCategory(correctedValue, replacedValue),
        rawText: text,
      });
    }
  }

  return corrections;
}

function inferCorrectionCategory(
  correctedValue: string,
  replacedValue: string
): 'person' | 'place' | 'date' | 'detail' {
  const combined = `${correctedValue} ${replacedValue}`;
  if (/\b(?:19\d{2}|20\d{2})\b/.test(combined)) return 'date';
  if (
    KNOWN_PLACES.some(
      (p) =>
        p.toLowerCase() === correctedValue.toLowerCase() ||
        p.toLowerCase() === replacedValue.toLowerCase()
    )
  ) {
    return 'place';
  }
  if (
    /\b(dad|father|mom|mum|mother|uncle|aunt|sister|brother|friend|grandma|grandpa|grandmother|grandfather|partner|wife|husband)\b/i.test(
      combined
    )
  ) {
    return 'person';
  }
  return 'detail';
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

  if (isNonAnswerOrDecline(text)) {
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

  if (/\b(nostalgic|remember when|back then|years ago|used to)\b/.test(lower)) {
    return 'nostalgic';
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

function classifyQuestionTopics(text: string): ConversationTopic[] {
  const lower = text.toLowerCase();
  const topics: ConversationTopic[] = [];
  if (/\b(how did i end up|first meet|first cross paths|come to be yours|first time you wore|when i arrived)\b/.test(lower)) {
    topics.push('origin');
  }
  if (/\b(who was|who wrote|whose|anyone else|particular reason|your dad|your mom|your friend)\b/.test(lower)) {
    topics.push('giver_or_people');
  }
  if (/\b(where did we go|where were you living|any adventures|take me anywhere)\b/.test(lower)) {
    topics.push('places');
  }
  if (/\b(one moment|specific moment|particular day|particular night|ordinary detail|earliest memory|scene that comes back)\b/.test(lower)) {
    topics.push('moments');
  }
  if (/\b(keep me these days|where do i live now|still use me)\b/.test(lower)) {
    topics.push('present_day');
  }
  if (/\b(why you kept me|hold onto me|survived every move|decide to keep me)\b/.test(lower)) {
    topics.push('meaning');
  }
  return topics;
}

function extractQuestionsAsked(messages: ConversationMessage[]): string[] {
  const questions: string[] = [];
  for (const msg of messages) {
    if (msg.sender !== 'object') continue;
    const matches = msg.text.match(/[^.!?\n]+\?/g);
    if (matches) {
      for (const q of matches) {
        const clean = q.trim();
        if (clean && !questions.includes(clean)) {
          questions.push(clean);
        }
      }
    }
  }
  return questions;
}

/**
 * Stage A: Builds a strictly grounded, traceable ConfirmedMemoryRecord from
 * the user's messages ONLY. Separates confirmed facts from uncertain details
 * and applies user corrections with top priority.
 */
export function extractConfirmedMemoryRecord(
  messages: ConversationMessage[]
): ConfirmedMemoryRecord {
  const confirmedPeople: TraceableFact[] = [];
  const confirmedRelationships: TraceableFact[] = [];
  const confirmedLocations: TraceableFact[] = [];
  const confirmedEvents: TraceableFact[] = [];
  const confirmedDates: TraceableFact[] = [];
  const directStatements: Array<{ messageId: string; text: string }> = [];
  const uncertainDetails: TraceableFact[] = [];
  const userCorrections: UserCorrection[] = [];

  for (const msg of messages) {
    if (msg.sender !== 'person') continue;
    const trimmed = msg.text.trim();
    if (!trimmed) continue;

    if (!isNonAnswerOrDecline(trimmed)) {
      directStatements.push({ messageId: msg.id, text: trimmed });
    } else {
      // A refusal is not a fact. It used to be promoted into uncertainDetails,
      // which put whole sentences like "I don't remember." into the fact
      // confirmation list, provenance and the story card. Decline awareness now
      // lives in ConversationMemoryState instead (see buildConversationMemoryState).
      continue;
    }

    // 1. Check explicit corrections first
    const corrections = extractCorrectionsFromMessage(msg);
    const supersededInThisMessage = new Set<string>();
    for (const corr of corrections) {
      userCorrections.push(corr);
      if (corr.replacedValue) {
        supersededInThisMessage.add(corr.replacedValue.toLowerCase());
        removeSupersededFact(confirmedPeople, corr.replacedValue);
        removeSupersededFact(confirmedRelationships, corr.replacedValue);
        removeSupersededFact(confirmedLocations, corr.replacedValue);
        removeSupersededFact(confirmedDates, corr.replacedValue);
        removeSupersededFact(confirmedEvents, corr.replacedValue);
        // A corrected-away value must not survive as an uncertain detail either,
        // otherwise the gate keeps offering it back to the owner.
        removeSupersededFact(uncertainDetails, corr.replacedValue);
      }
    }

    const clauses = splitIntoClauses(trimmed);
    for (const clause of clauses) {
      // Remove negated phrases like "not my dad" or "not Portland" before extracting entities
      const clauseWithoutNegated = clause.replace(
        new RegExp(
          `${NOT_AFTER_WORD}not\\s+(?:in\\s+|from\\s+)?(?:my\\s+)?${LABEL_CHARS}{2,28}?(?=[,.;!?]|$)`,
          'giu'
        ),
        ''
      );

      const people = extractPeopleFromText(clauseWithoutNegated);
      for (const person of people) {
        if (supersededInThisMessage.has(person.toLowerCase())) continue;
        const uncertain = isClauseUncertain(clause, person);
        const fact: TraceableFact = {
          value: person,
          sourceMessageId: msg.id,
          excerpt: clause,
          confidence: uncertain ? 'uncertain' : 'confirmed',
        };
        if (uncertain) {
          addUniqueFact(uncertainDetails, fact);
        } else {
          addUniqueFact(confirmedPeople, fact);
          if (/^my\s+/i.test(person)) {
            addUniqueFact(confirmedRelationships, fact);
          }
        }
      }

      const knownPeopleNames = confirmedPeople.map((p) => p.value);
      const places = extractPlacesFromText(clauseWithoutNegated, knownPeopleNames);
      for (const place of places) {
        if (supersededInThisMessage.has(place.toLowerCase())) continue;
        const uncertain = isClauseUncertain(clause, place);
        const fact: TraceableFact = {
          value: place,
          sourceMessageId: msg.id,
          excerpt: clause,
          confidence: uncertain ? 'uncertain' : 'confirmed',
        };
        if (uncertain) {
          addUniqueFact(uncertainDetails, fact);
        } else {
          addUniqueFact(confirmedLocations, fact);
        }
      }

      const dates = extractTimeMarkersFromText(clauseWithoutNegated);
      for (const dateVal of dates) {
        if (supersededInThisMessage.has(dateVal.toLowerCase())) continue;
        const uncertain =
          isClauseUncertain(clause, dateVal) || /\baround\s+\d{4}\b/i.test(dateVal);
        const fact: TraceableFact = {
          value: dateVal,
          sourceMessageId: msg.id,
          excerpt: clause,
          confidence: uncertain ? 'uncertain' : 'confirmed',
        };
        if (uncertain) {
          addUniqueFact(uncertainDetails, fact);
        } else {
          addUniqueFact(confirmedDates, fact);
        }
      }

      const events = extractEventsFromText(clauseWithoutNegated);
      for (const ev of events) {
        if (supersededInThisMessage.has(ev.toLowerCase())) continue;
        const uncertain = isClauseUncertain(clause, ev);
        const fact: TraceableFact = {
          value: ev,
          sourceMessageId: msg.id,
          excerpt: clause,
          confidence: uncertain ? 'uncertain' : 'confirmed',
        };
        if (uncertain) {
          addUniqueFact(uncertainDetails, fact);
        } else {
          addUniqueFact(confirmedEvents, fact);
        }
      }
    }

    // Ensure corrected values are represented in their confirmed bucket
    for (const corr of corrections) {
      const fact: TraceableFact = {
        value: corr.correctedValue,
        sourceMessageId: msg.id,
        excerpt: trimmed,
        confidence: 'confirmed',
      };
      if (corr.category === 'person') {
        addUniqueFact(confirmedPeople, fact);
        if (/^my\s+/i.test(corr.correctedValue)) {
          addUniqueFact(confirmedRelationships, fact);
        }
      } else if (corr.category === 'place') {
        addUniqueFact(confirmedLocations, fact);
      } else if (corr.category === 'date') {
        addUniqueFact(confirmedDates, fact);
      } else {
        addUniqueFact(confirmedEvents, fact);
      }
    }
  }

  return {
    confirmedPeople,
    confirmedRelationships,
    confirmedLocations,
    confirmedEvents,
    confirmedDates,
    directStatements,
    uncertainDetails,
    userCorrections,
  };
}

/**
 * Builds the full ConversationMemoryState.
 * Crucially, topics are ONLY added to `topicsAnswered` when the user actually
 * contributes substantive information—never merely because the AI asked a question.
 */
export function buildConversationMemoryState(
  messages: ConversationMessage[]
): ConversationMemoryState {
  const record = extractConfirmedMemoryRecord(messages);

  const topicsIntroducedSet = new Set<ConversationTopic>();
  const topicsAnsweredSet = new Set<ConversationTopic>();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.sender === 'object') {
      for (const t of classifyQuestionTopics(msg.text)) {
        topicsIntroducedSet.add(t);
      }
      continue;
    }

    // User message: check if it is a decline / "I don't remember"
    if (isNonAnswerOrDecline(msg.text)) {
      continue;
    }

    const lower = msg.text.toLowerCase();

    // Determine what the preceding object prompt asked (if any)
    let precedingTopics: ConversationTopic[] = [];
    for (let j = i - 1; j >= 0; j--) {
      if (messages[j].sender === 'object') {
        precedingTopics = classifyQuestionTopics(messages[j].text);
        break;
      }
    }

    // Check substantive content signals in the user's own reply
    if (
      /\b(gave|gift|gifted|bought|found|got|inherited|picked up|handed|passed down|belonged to|stole|borrowed)\b/.test(
        lower
      )
    ) {
      topicsIntroducedSet.add('origin');
      topicsAnsweredSet.add('origin');
    }

    const msgPeople = extractPeopleFromText(msg.text);
    if (msgPeople.length > 0 && !isClauseUncertain(msg.text, msgPeople[0])) {
      topicsIntroducedSet.add('giver_or_people');
      topicsAnsweredSet.add('giver_or_people');
    }

    const msgPlaces = extractPlacesFromText(msg.text, msgPeople);
    if (msgPlaces.length > 0 && !isClauseUncertain(msg.text, msgPlaces[0])) {
      topicsIntroducedSet.add('places');
      topicsAnsweredSet.add('places');
    }

    if (
      /\b(trip|road trip|night|morning|summer|winter|day|moment|remember|concert|graduat|drove|walked|sat|laughed|cried|spilled)\b/.test(
        lower
      ) &&
      msg.text.trim().split(/\s+/).length >= 5
    ) {
      topicsIntroducedSet.add('moments');
      topicsAnsweredSet.add('moments');
    }

    if (
      /\b(drawer|shelf|closet|desk|kitchen|wall|box|mantel|bedroom|wear it|use it|still have|keep it|stays)\b/.test(
        lower
      )
    ) {
      topicsIntroducedSet.add('present_day');
      topicsAnsweredSet.add('present_day');
    }

    if (
      /\b(kept|keep|remind|reminds|means|meaning|can't throw|never threw|part of|important)\b/.test(
        lower
      )
    ) {
      topicsIntroducedSet.add('meaning');
      topicsAnsweredSet.add('meaning');
    }

    // If user gave a substantive multi-word response directly answering the asked topic
    if (msg.text.trim().split(/\s+/).length >= 4 && !UNCERTAINTY_CUE_REGEX.test(msg.text)) {
      for (const askedTopic of precedingTopics) {
        if (askedTopic === 'present_day' || askedTopic === 'meaning' || askedTopic === 'moments') {
          topicsAnsweredSet.add(askedTopic);
        }
      }
    }
  }

  const userMessages = messages.filter((m) => m.sender === 'person');
  const latestUserText =
    userMessages.length > 0 ? userMessages[userMessages.length - 1].text : '';
  const latestTone = detectEmotionalRegister(latestUserText);
  const latestUserAnsweredSubstantively =
    latestUserText.trim().length > 0 && !isNonAnswerOrDecline(latestUserText);

  const latestPeople = latestUserAnsweredSubstantively
    ? extractPeopleFromText(latestUserText)
    : [];
  const latestPlaces = latestUserAnsweredSubstantively
    ? extractPlacesFromText(latestUserText, [
        ...record.confirmedPeople.map((p) => p.value),
        ...latestPeople,
      ])
    : [];

  // Declines are conversation state, not facts: they never enter the memory
  // record, but the object still needs to know the owner declined so it does not
  // push the same question again.
  const declineReferences: TraceableFact[] = messages
    .filter((m) => m.sender === 'person' && m.text.trim() && isNonAnswerOrDecline(m.text))
    .map((m) => {
      const text = m.text.trim();
      return {
        value: text,
        sourceMessageId: m.id,
        excerpt: text,
        confidence: 'uncertain' as const,
      };
    });

  const summaryParts: string[] = [];
  if (record.confirmedPeople.length > 0) {
    summaryParts.push(
      `People mentioned: ${record.confirmedPeople.map((f) => f.value).join(', ')}.`
    );
  }
  if (record.confirmedLocations.length > 0) {
    summaryParts.push(
      `Places mentioned: ${record.confirmedLocations.map((f) => f.value).join(', ')}.`
    );
  }
  if (record.confirmedEvents.length > 0) {
    summaryParts.push(
      `Events mentioned: ${record.confirmedEvents.map((f) => f.value).join(', ')}.`
    );
  }
  if (record.confirmedDates.length > 0) {
    summaryParts.push(
      `Time references: ${record.confirmedDates.map((f) => f.value).join(', ')}.`
    );
  }
  if (record.uncertainDetails.length > 0) {
    summaryParts.push(`Uncertain details: ${record.uncertainDetails.length}.`);
  }
  if (declineReferences.length > 0) {
    const countText =
      declineReferences.length === 1
        ? 'once'
        : declineReferences.length === 2
          ? 'twice'
          : `${declineReferences.length} times`;
    summaryParts.push(
      `The owner declined to answer ${countText}; accept it warmly and do not push.`
    );
  }

  return {
    topicsIntroduced: Array.from(topicsIntroducedSet),
    topicsAnswered: Array.from(topicsAnsweredSet),
    entitiesConfirmed: {
      people: record.confirmedPeople,
      relationships: record.confirmedRelationships,
      places: record.confirmedLocations,
      events: record.confirmedEvents,
      dates: record.confirmedDates,
    },
    unresolvedReferences: [...record.uncertainDetails, ...declineReferences],
    questionsAlreadyAsked: extractQuestionsAsked(messages),
    userCorrections: record.userCorrections,
    conversationSummary:
      summaryParts.join(' ') || 'No confirmed factual details shared yet.',
    latestTone,
    latestMentionedPeople: latestPeople,
    latestMentionedPlaces: latestPlaces,
    latestUserAnsweredSubstantively,
  };
}
