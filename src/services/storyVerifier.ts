import type {
  ConfirmedMemoryRecord,
  StoryVerificationIssue,
  StoryVerificationResult,
} from '../types/keepsake';
import {
  allContentWordsPresent,
  contentTokens,
  emotionStemsIn,
  hasHedge,
  knownPlacesIn,
  normalizeForEvidence,
  numbersIn,
  relationshipGroupsIn,
  splitSentences,
  stemWord,
  stripPossessive,
  textContainsPhrase,
} from './evidence';

const IGNORED_CAPITALIZED = new Set(['I', "I'm", "I've", "I'd", "I'll", 'OK', 'Okay']);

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
    record.uncertainDetails,
  ];
  for (const group of factGroups) {
    for (const fact of group) parts.push(fact.value, fact.excerpt);
  }
  for (const corr of record.userCorrections) parts.push(corr.correctedValue, corr.rawText);
  return parts.filter(Boolean).join('\n');
}

/** Capitalized words that are not the first word of the sentence or of a quotation. */
function midSentenceCapitalizedWords(sentence: string): string[] {
  const words = sentence.replace(/[\u2018\u2019]/g, "'").split(/\s+/);
  const found: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const rawWord = words[i];
    if (/^["\u201c(]/.test(rawWord)) continue; // start of a quotation
    if (/[:]$/.test(words[i - 1])) continue;
    const word = rawWord.replace(/^["'(\u201c]+|[^A-Za-z']+$/g, '').replace(/'s$/, '');
    if (!/^[A-Z][a-z']+$/.test(word) || IGNORED_CAPITALIZED.has(word)) continue;
    found.push(word);
  }
  return found;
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
    .filter((v) => v.length <= 40 && contentTokens(v).length > 0 && !confirmedNorms.has(stripPossessive(v)));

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

      if (field === 'title') continue; // Titles are short and title-cased; only hard facts above apply.

      for (const word of midSentenceCapitalizedWords(sentence)) {
        const norm = normalizeForEvidence(word);
        if (!norm || places.some((p) => textContainsPhrase(p, word))) continue;
        if (!corpusNorm.includes(` ${norm} `) && !corpusTokens.has(stemWord(norm))) {
          addIssue({ kind: 'unsupported_proper_noun', value: word, field, sentence });
        }
      }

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
      }

      if (field === 'body') {
        const tokens = contentTokens(sentence).filter((t) => !objectTokens.has(t));
        if (tokens.length >= 4) {
          const supported = tokens.filter((t) => corpusTokens.has(t)).length;
          if (supported / tokens.length < 0.5) {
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
    low_evidence_sentence: 'sentence with no clear source in the conversation',
  };
  return result.issues.slice(0, limit).map((i) => `"${i.value}" — ${labels[i.kind]}`);
}
