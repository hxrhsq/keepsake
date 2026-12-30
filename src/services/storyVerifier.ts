import type {
  ConfirmedMemoryRecord,
  StoryVerificationIssue,
  StoryVerificationResult,
} from '../types/keepsake';
import {
  NEGATION_WORDS,
  allContentWordsPresent,
  contentTokens,
  emotionStemsIn,
  hasHedge,
  hasLocalNegation,
  knownPlacesIn,
  normalizeForEvidence,
  numbersIn,
  relationshipGroupsIn,
  splitEvidenceSegments,
  splitSentences,
  spokenNumberDigits,
  spokenNumberWordsIn,
  stemWord,
  stripPossessive,
  textContainsPhrase,
} from './evidence';

const IGNORED_CAPITALIZED = new Set(['I', "I'm", "I've", "I'd", "I'll", 'OK', 'Okay']);

/** Grammatical or narrative openers that are not person names when capitalized at sentence start. */
const IGNORED_SENTENCE_STARTERS = new Set([
  'The', 'This', 'That', 'These', 'Those', 'A', 'An', 'It', 'We', 'You', 'He', 'She', 'They',
  'My', 'Our', 'His', 'Her', 'Their', 'In', 'On', 'At', 'When', 'Where', 'Why', 'How', 'Who',
  'What', 'After', 'Before', 'Every', 'One', 'Two', 'Three', 'There', 'Here', 'Sometimes',
  'Often', 'Later', 'Even', 'Still', 'If', 'But', 'And', 'So', 'Though', 'Although', 'While',
  'Because', 'During', 'Through', 'From', 'With', 'Without', 'Under', 'Over', 'Between', 'As',
  'By', 'For', 'To', 'Of', 'Once', 'Now', 'Then', 'Years', 'Days', 'Long', 'Remembered',
  'Remembering', 'Tied', 'Kept', 'Held', 'Carried', 'Growing', 'Looking', 'Thinking', 'Back',
  // Negations and empty-state openers ("No confirmed memories were recorded …").
  'No', 'Not', 'None', 'Nothing', 'Neither', 'Never', 'Nobody',
]);

const TITLE_COMMON_WORDS = new Set([
  'story', 'memory', 'memories', 'keepsake', 'gift', 'object', 'thing', 'things', 'little',
  'ordinary', 'everyday', 'days', 'years', 'summer', 'winter', 'spring', 'autumn', 'morning',
  'afternoon', 'evening', 'night', 'home', 'house', 'journey', 'road', 'adventure', 'chapter',
  'beginning', 'kept', 'held', 'carried', 'together', 'always', 'never', 'first', 'last', 'old',
]);

/** Extracts candidate proper nouns, including sentence-initial and Unicode names. */
function candidateCapitalizedWords(text: string, mode: 'title' | 'prose'): string[] {
  const tokens =
    text
      .replace(/[\u2018\u2019]/g, "'")
      .match(/[\p{L}]+(?:'\p{L}+)*/gu) ?? [];
  const found: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    if (!/^\p{Lu}/u.test(raw)) continue;
    const possessive = /'s$/i.test(raw);
    const word = raw.replace(/'s$/i, '');
    if (IGNORED_CAPITALIZED.has(raw) || IGNORED_CAPITALIZED.has(word)) continue;

    if (mode === 'title') {
      const prev = (tokens[i - 1] ?? '').toLowerCase();
      const afterPreposition = i > 0 && /^(?:from|by|of|with|for|to)$/.test(prev);
      // In Title Case headings, common nouns are capitalized too; check names that
      // are possessives ("Margaret's Camera") or follow prepositions ("From Sarah").
      if (!possessive && !afterPreposition) continue;
      if (TITLE_COMMON_WORDS.has(word.toLowerCase())) continue;
    } else if (i === 0 && IGNORED_SENTENCE_STARTERS.has(word)) {
      continue;
    }
    found.push(word);
  }
  return found;
}

export interface StoryTextForVerification {
  title: string;
  introduction: string;
  body: string;
}

/**
 * Builds the evidence corpus: only the user's own words (verbatim statements,
 * fact excerpts, corrections) plus the object's name and the owner's own note.
 */
function buildEvidenceCorpus(
  record: ConfirmedMemoryRecord,
  objectName: string,
  extraUserText: string
): string {
  const parts: string[] = [objectName, extraUserText];
  for (const stmt of record.directStatements) parts.push(stmt.text);
  const factGroups = [
    record.confirmedPeople,
    record.confirmedRelationships,
    record.confirmedLocations,
    record.confirmedEvents,
    record.confirmedDates,
    record.userConfirmedDetails ?? [],
    record.uncertainDetails,
  ];
  for (const group of factGroups) {
    for (const fact of group) parts.push(fact.value, fact.excerpt);
  }
  for (const corr of record.userCorrections) parts.push(corr.correctedValue, corr.rawText);
  return parts.filter(Boolean).join('\n');
}

/** Builds content-token signatures of clauses the user explicitly negated. */
function buildNegatedSignatures(texts: string[]): string[][] {
  const signatures: string[][] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const segment of splitEvidenceSegments(text)) {
      if (!hasLocalNegation(segment)) continue;
      const tokens = Array.from(
        new Set(contentTokens(segment).filter((t) => !NEGATION_WORDS.has(t)))
      );
      if (tokens.length < 2) continue;
      const key = tokens.slice().sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      signatures.push(tokens);
    }
  }
  return signatures;
}

/**
 * Checks that a story only contains specifics the user actually provided.
 *
 * This is a deterministic, heuristic guard. It flags: numbers/years, known places,
 * capitalized names, relationships and emotions that never appear in the user's
 * words; uncertain details stated without a hedge; details the user corrected away;
 * and body sentences whose meaningful words mostly have no source.
 */
export function verifyStoryAgainstRecord(
  story: StoryTextForVerification,
  record: ConfirmedMemoryRecord,
  objectName: string,
  options?: { extraUserText?: string }
): StoryVerificationResult {
  const corpus = buildEvidenceCorpus(record, objectName, options?.extraUserText ?? '');
  const corpusNorm = ` ${normalizeForEvidence(corpus)} `;
  const corpusTokens = new Set(contentTokens(corpus));
  const corpusGroups = relationshipGroupsIn(corpus);
  const corpusEmotions = new Set(emotionStemsIn(corpus));
  const objectTokens = new Set(contentTokens(objectName));

  const confirmedNorms = new Set(
    [
      ...record.confirmedPeople,
      ...record.confirmedRelationships,
      ...record.confirmedLocations,
      ...record.confirmedEvents,
      ...record.confirmedDates,
      ...(record.userConfirmedDetails ?? []),
    ].map((f) => stripPossessive(f.value))
  );
  const correctedNorms = new Set(record.userCorrections.map((c) => stripPossessive(c.correctedValue)));

  const supersededValues = record.userCorrections
    .map((c) => (c.replacedValue ? c.replacedValue.replace(/^(?:my|our)\s+/i, '').trim() : ''))
    .filter((v) => {
      const norm = stripPossessive(v);
      return v && !confirmedNorms.has(norm) && !correctedNorms.has(norm);
    });

  const uncertainValues = record.uncertainDetails
    .map((f) => f.value)
    .filter((v) => contentTokens(v).length > 0 && !confirmedNorms.has(stripPossessive(v)));

  const userExcludedValues = (record.verificationNotes?.userExcluded ?? []).filter(
    (v) => v && contentTokens(v).length > 0
  );

  const negatedSignatures = buildNegatedSignatures([
    ...record.directStatements.map((s) => s.text),
    ...record.confirmedEvents.map((f) => f.excerpt),
  ]);

  const issues: StoryVerificationIssue[] = [];
  const seen = new Set<string>();
  const addIssue = (issue: StoryVerificationIssue) => {
    const key = `${issue.kind}::${issue.value.toLowerCase()}::${issue.field}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push(issue);
  };

  const fields: Array<{ field: StoryVerificationIssue['field']; text: string }> = [
    { field: 'title', text: story.title },
    { field: 'introduction', text: story.introduction },
    { field: 'body', text: story.body },
  ];

  let sentencesChecked = 0;

  for (const { field, text } of fields) {
    for (const sentence of splitSentences(text || '')) {
      sentencesChecked++;

      for (const num of numbersIn(sentence)) {
        if (!corpusNorm.includes(` ${num} `) && !corpusNorm.includes(` ${num}s `)) {
          addIssue({ kind: 'unsupported_number', value: num, field, sentence });
        }
      }

      for (const spokenWord of spokenNumberWordsIn(sentence)) {
        const digits = spokenNumberDigits(spokenWord);
        const inCorpus =
          corpusNorm.includes(` ${spokenWord} `) ||
          (digits !== undefined && corpusNorm.includes(` ${digits} `));
        if (!inCorpus) {
          addIssue({ kind: 'unsupported_number', value: spokenWord, field, sentence });
        }
      }

      const places = knownPlacesIn(sentence);
      for (const place of places) {
        if (!textContainsPhrase(corpus, place)) {
          addIssue({ kind: 'unsupported_place', value: place, field, sentence });
        }
      }

      for (const group of relationshipGroupsIn(sentence)) {
        if (!corpusGroups.has(group)) {
          addIssue({ kind: 'unsupported_relationship', value: group, field, sentence });
        }
      }

      for (const supersededValue of supersededValues) {
        if (textContainsPhrase(sentence, supersededValue)) {
          addIssue({ kind: 'superseded_detail', value: supersededValue, field, sentence });
        }
      }

      for (const excludedValue of userExcludedValues) {
        if (textContainsPhrase(sentence, excludedValue)) {
          addIssue({ kind: 'user_excluded_detail', value: excludedValue, field, sentence });
        }
      }

      for (const word of candidateCapitalizedWords(sentence, field === 'title' ? 'title' : 'prose')) {
        const norm = normalizeForEvidence(word);
        if (!norm || places.some((p) => textContainsPhrase(p, word))) continue;
        if (!corpusNorm.includes(` ${norm} `) && !corpusTokens.has(stemWord(norm))) {
          addIssue({ kind: 'unsupported_proper_noun', value: word, field, sentence });
        }
      }

      if (field === 'title') continue; // Remaining checks target prose sentences.

      for (const emotion of emotionStemsIn(sentence)) {
        if (!corpusEmotions.has(emotion)) {
          addIssue({ kind: 'unsupported_emotion', value: emotion, field, sentence });
        }
      }

      if (!hasHedge(sentence)) {
        for (const value of uncertainValues) {
          if (textContainsPhrase(sentence, value) || allContentWordsPresent(value, sentence)) {
            addIssue({ kind: 'uncertain_presented_as_fact', value, field, sentence });
          }
        }

        if (!hasLocalNegation(sentence)) {
          const sentenceTokens = new Set(contentTokens(sentence));
          for (const signature of negatedSignatures) {
            if (signature.every((tok) => sentenceTokens.has(tok))) {
              addIssue({
                kind: 'negated_fact_reversed',
                value: signature.join(' '),
                field,
                sentence,
              });
              break;
            }
          }
        }
      }

      if (field === 'body') {
        const tokens = contentTokens(sentence).filter((t) => !objectTokens.has(t));
        if (tokens.length >= 4) {
          const supported = tokens.filter((t) => corpusTokens.has(t)).length;
          if (supported / tokens.length <= 0.5) {
            addIssue({
              kind: 'low_evidence_sentence',
              value: sentence.length > 80 ? `${sentence.slice(0, 77)}…` : sentence,
              field,
              sentence,
            });
          }
        }
      }
    }
  }

  return {
    passed: issues.length === 0,
    issues,
    sentencesChecked,
    verifiedAt: new Date().toISOString(),
  };
}

/** Short, human-readable summary of issues for model feedback or UI. */
export function describeVerificationIssues(result: StoryVerificationResult, limit = 8): string[] {
  const labels: Record<StoryVerificationIssue['kind'], string> = {
    unsupported_number: 'number or year the owner never mentioned',
    unsupported_place: 'place the owner never mentioned',
    unsupported_proper_noun: 'name the owner never mentioned',
    unsupported_relationship: 'relationship the owner never mentioned',
    unsupported_emotion: 'emotion the owner never expressed',
    uncertain_presented_as_fact: 'uncertain detail stated as fact',
    superseded_detail: 'detail the owner corrected',
    negated_fact_reversed: 'statement reverses a detail the owner explicitly negated',
    low_evidence_sentence: 'sentence with no clear source in the conversation',
    user_excluded_detail: 'detail the owner chose to leave out of the story',
  };
  return result.issues.slice(0, limit).map((i) => `"${i.value}" — ${labels[i.kind]}`);
}
