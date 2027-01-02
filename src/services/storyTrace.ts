/**
 * Sentence-level provenance: which of the owner's words stand behind a story sentence.
 *
 * The unit of proof is one statement the owner made. A story sentence counts as "said" only
 * when each statement in it is carried whole by one statement of the owner's: same people,
 * same action, same details, same links between events (see statements.ts). Words that merely
 * occur somewhere in the conversation prove nothing.
 *
 * No model is involved, and traces are worked out again each time a card is shown. When in
 * doubt the answer is "unsupported": a missing link is harmless, a wrong one is a false promise.
 */

import type {
  ConfirmedMemoryRecord,
  ConversationMessage,
  KeepsakeStory,
  PhotoObservation,
  StorySentenceTrace,
  UserCorrection,
} from '../types/keepsake';
import { knownPlacesIn } from './evidence';
import { extractConfirmedMemoryRecord, extractPlacesFromText } from './memoryExtractor';
import { splitStorySentences } from './sentenceSplitter';
import {
  Lexicon,
  OBJECT,
  findMentions,
  isDenialOnly,
  isDoubtOnly,
  provesStatement,
  readSourceWords,
  readStatements,
  withoutNegation,
  type CompareOptions,
  type Mention,
  type SourceWord,
  type Statement,
  type Token,
  type TokenPair,
} from './statements';
import { verifyStoryAgainstRecord } from './storyVerifier';

export type TraceReason =
  /** Some words of the sentence are nowhere in the owner's messages. */
  | 'not-found'
  /** The words occur, but no single statement of the owner's says this. */
  | 'different'
  /** The owner said it with doubt; the story states it as fact. */
  | 'uncertain'
  /** The owner corrected or took back this detail. */
  | 'corrected'
  /** Only the object's name: there is nothing to look up. */
  | 'object-name';

export interface QuotePart {
  text: string;
  highlighted: boolean;
}

export interface TraceQuote {
  messageId: string;
  /** The owner's exact words: the whole message, or whole sentences of a long one. */
  parts: QuotePart[];
  /** Set when the owner later corrected a detail in this message. */
  correctedLater?: { from: string; to: string };
  isCorrection?: boolean;
  isUncertain?: boolean;
}

export interface TracedSentence {
  trace: StorySentenceTrace;
  quotes: TraceQuote[];
  photos: PhotoObservation[];
  reason?: TraceReason;
  /** Words of the sentence that were not found, as written in the story. */
  missingWords: string[];
  /** For an unsupported sentence: the nearest thing the owner said. It is not a source. */
  closest?: TraceQuote;
}

interface OwnerSentence {
  message: ConversationMessage;
  messageOrder: number;
  text: string;
  start: number;
  /** As the owner later corrected them. */
  words: SourceWord[];
  isQuestion: boolean;
  isDoubted: boolean;
  isWithdrawn: boolean;
  /** The correction applied to this sentence, if any. */
  correction?: AppliedCorrection;
}

interface AppliedCorrection {
  from: string;
  to: string;
  sentence: OwnerSentence;
  isHedged: boolean;
}

interface OwnerStatement {
  statement: Statement;
  sentence: OwnerSentence;
  order: number;
  isWithdrawn: boolean;
}

interface Hit {
  sentence: OwnerSentence;
  words: SourceWord[];
  isHedged: boolean;
}

interface StorySentence {
  text: string;
  words: SourceWord[];
  statements: Statement[];
  tokens: Token[];
}

const withoutDeterminer = (words: SourceWord[]) =>
  words.filter((w, i) => !(i === 0 && /^(?:my|our|the|a|an|this)$/.test(w.norm)));

function findSequence(words: SourceWord[], sequence: string[]): number {
  if (sequence.length === 0) return -1;
  return words.findIndex((_, i) => sequence.every((norm, k) => words[i + k]?.norm === norm));
}

class StoryTracer {
  private readonly messages: ConversationMessage[];
  private readonly photos: PhotoObservation[];
  private readonly objectName: string;
  private readonly record: ConfirmedMemoryRecord;
  private readonly lexicon: Lexicon;
  private readonly sentences: OwnerSentence[] = [];
  private readonly statements: OwnerStatement[] = [];
  /** Everyone named by the owner or the object, in order. */
  private readonly mentions: Mention[] = [];
  private readonly knownWords = new Set<string>();

  constructor(story: KeepsakeStory) {
    const conversation = (story.conversation ?? []).filter((m) => m?.text?.trim());
    this.messages = conversation.filter((m) => m.sender === 'person');
    this.photos = (story.photoObservations ?? []).filter((p) => p.status !== 'dismissed' && p.detail?.trim());
    this.objectName = story.textBeforeEdits?.objectName || story.objectName || '';
    this.record = { ...extractConfirmedMemoryRecord(this.messages), uncertainDetails: [] };

    const storyText = [story.introduction, story.body, ...(story.provenanceLines ?? []).map((l) => l.text)];
    const texts = [...conversation.map((m) => m.text), ...storyText.filter((t): t is string => Boolean(t))];
    this.lexicon = new Lexicon(
      this.objectName,
      texts.flatMap((text) => splitStorySentences(text, { casualPunctuation: true }).map((s) => s.text)),
      texts.flatMap((text) => [...knownPlacesIn(text), ...extractPlacesFromText(text)])
    );

    this.messages.forEach((message, messageOrder) => {
      for (const span of splitStorySentences(message.text, { casualPunctuation: true })) {
        this.sentences.push({
          message,
          messageOrder,
          text: span.text,
          start: span.start,
          words: readSourceWords(span.text),
          isQuestion: /\?["'\u201d\u2019)\]]*$/.test(span.text),
          isDoubted: false,
          isWithdrawn: false,
        });
      }
    });
    for (const { words } of this.sentences) for (const word of words) this.knownWords.add(word.norm);
    this.applyDoubtAndDenial();
    this.applyCorrections(story.memoryRecord?.userCorrections ?? []);
    this.readOwnerStatements(conversation);
    this.withdrawContradicted();
  }

  // --- what the owner said --------------------------------------------------

  /** "I'm not sure, though." and "That's not true." reach back over what was just said. */
  private applyDoubtAndDenial(): void {
    this.sentences.forEach((sentence, i) => {
      const previous = this.sentences[i - 1];
      if (!previous) return;
      const sameMessage = previous.message === sentence.message;
      const doubts = isDoubtOnly(sentence.text, sameMessage);
      const denies = isDenialOnly(sentence.text);
      if (!doubts && !denies) return;
      for (const earlier of this.sentences.slice(0, i)) {
        if (earlier.message !== previous.message) continue;
        if (denies) earlier.isWithdrawn = true;
        else earlier.isDoubted = true;
      }
    });
  }

  private read(text: string, words: SourceWord[], context: Partial<Parameters<typeof readStatements>[2]> = {}) {
    return readStatements(text, words, {
      lexicon: this.lexicon,
      earlier: [],
      sourceId: '',
      itIsUnclear: false,
      ...context,
    });
  }

  private typeOfFact(words: SourceWord[]): 'place' | 'number' | 'person' | null {
    const [first] = withoutDeterminer(words);
    if (!first) return null;
    if (/^\d/.test(first.norm)) return 'number';
    if (words.some((w) => this.lexicon.isPlace(w.norm))) return 'place';
    return words.some((_, i) => this.lexicon.readPerson(words, i) !== null) ? 'person' : null;
  }

  private applyCorrections(saved: UserCorrection[]): void {
    const known = [...this.record.userCorrections, ...saved].filter((c) => c?.replacedValue && c.correctedValue);
    this.sentences.forEach((sentence, order) => {
      if (sentence.isQuestion) return;
      const fromPattern = this.readCorrection(sentence);
      const fromRecord = known
        .filter((c) => c.sourceMessageId === sentence.message.id)
        .map((c) => ({
          from: withoutDeterminer(readSourceWords(c.replacedValue ?? '')),
          to: withoutDeterminer(readSourceWords(c.correctedValue)),
        }))
        .filter((c) => findSequence(sentence.words, c.to.map((w) => w.norm)) >= 0);
      const correction = fromPattern ?? fromRecord[0];
      if (correction) this.applyCorrection(sentence, order, correction.from, correction.to);
      else this.applyWithdrawal(sentence, order);
    });
  }

  /** "Seattle, not Portland" and "not Portland but Seattle", for names, places, numbers and people. */
  private readCorrection(sentence: OwnerSentence): { from: SourceWord[]; to: SourceWord[] } | null {
    const { words } = sentence;
    const not = words.findIndex((w, i) => w.norm === 'not' && w.raw.toLowerCase() === 'not' && i > 0);
    const factAt = (start: number): SourceWord[] => {
      let i = start;
      while (words[i] && /^(?:in|from|at|by|to|with|my|our|the|a|an|it|was|is)$/.test(words[i].norm)) i++;
      const person = words[i] ? this.lexicon.readPerson(words, i) : null;
      if (person) return words.slice(i, i + person.length);
      let end = i;
      while (words[end] && (end === i || !words[end].breakBefore) && (this.lexicon.isPlace(words[end].norm) || /^\d/.test(words[end].norm))) end++;
      return words.slice(i, end);
    };
    if (not < 0) return null;
    const from = factAt(not + 1);
    if (from.length === 0) return null;
    const type = this.typeOfFact(from);
    const butAt = words.findIndex((w, i) => i > not && w.norm === 'but');
    if (butAt > 0) {
      const to = factAt(butAt + 1);
      return to.length > 0 && this.typeOfFact(to) === type ? { from, to } : null;
    }
    for (let start = not - 1; start >= 0; start--) {
      const to = factAt(start).filter((w) => words.indexOf(w) < not);
      if (to.length > 0 && this.typeOfFact(to) === type) {
        // Take the whole name: "New York", not "York".
        while (start > 0 && type === 'place' && this.lexicon.isPlace(words[start - 1].norm)) to.unshift(words[--start]);
        return { from, to };
      }
    }
    return null;
  }

  private applyCorrection(sentence: OwnerSentence, order: number, from: SourceWord[], to: SourceWord[]): void {
    const old = from.map((w) => w.norm);
    const at = sentence.words.findIndex((w, i) => w.norm === 'not' && findSequence(sentence.words.slice(i, i + 5 + old.length), old) >= 0);
    if (at >= 0) {
      // Read "I sold it in Seattle, not Portland" as "I sold it in Seattle".
      const end = at + findSequence(sentence.words.slice(at), old) + old.length;
      sentence.words = [...sentence.words.slice(0, at), ...sentence.words.slice(end)];
    }
    const [statement] = this.read(sentence.text, sentence.words).statements;
    const isHedged = statement?.isHedged || sentence.isDoubted;
    const verb = statement ? eventOf(statement) : null;
    const earlier = this.sentences.slice(0, order).filter((s) => !s.isQuestion && findSequence(s.words, old) >= 0);

    if (verb) {
      // It names the event, so only an earlier account of that event is replaced.
      for (const other of earlier) {
        if (this.read(other.text, other.words).statements.some((s) => eventOf(s) === verb)) other.isWithdrawn = true;
      }
      return;
    }
    if (earlier.length !== 1) {
      // Two places it could belong to: neither can be relied on any more.
      for (const other of earlier) other.isWithdrawn = true;
      return;
    }
    const [target] = earlier;
    const start = findSequence(target.words, old);
    const replaced = target.words.slice(start, start + old.length);
    target.words = [
      ...target.words.slice(0, start),
      ...to.map((w, i) => ({
        ...w,
        start: replaced[0].start,
        end: replaced[replaced.length - 1].end,
        breakBefore: i === 0 && replaced[0].breakBefore,
        isPossessive: i === to.length - 1 && replaced[replaced.length - 1].isPossessive,
        isCorrected: true,
      })),
      ...target.words.slice(start + old.length),
    ];
    target.correction = {
      from: from.map((w) => w.raw).join(' '),
      to: to.map((w) => w.raw).join(' '),
      sentence,
      isHedged,
    };
    if (isHedged) target.isDoubted = true;
  }

  /** "It wasn't in Portland." or "Actually, it was Seattle." leaves the earlier place without support. */
  private applyWithdrawal(sentence: OwnerSentence, order: number): void {
    const [statement] = this.read(sentence.text, sentence.words).statements;
    if (!statement || eventOf(statement) !== null) return;
    const not = sentence.words.findIndex((w) => w.norm === 'not');
    const opensLikeCorrection = /^(?:actually|no|wait|sorry|oh|correction|i\s+mean)\b/i.test(sentence.text);
    const earlier = this.sentences.slice(0, order).filter((s) => !s.isQuestion);
    const facts = sentence.words.filter((w, i) => this.typeOfFact([w]) !== null && (not < 0 || i > not));
    if (not >= 0) {
      for (const fact of facts) {
        for (const other of earlier) if (findSequence(other.words, [fact.norm]) >= 0) other.isWithdrawn = true;
      }
    } else if (opensLikeCorrection && facts.length > 0) {
      const type = this.typeOfFact([facts[0]]);
      const other = earlier.reverse().find((s) => s.words.some((w) => this.typeOfFact([w]) === type));
      if (other && findSequence(other.words, [facts[0].norm]) < 0) other.isWithdrawn = true;
    }
  }

  private readOwnerStatements(conversation: ConversationMessage[]): void {
    let questionIsAboutOther = false;
    for (const message of conversation) {
      if (message.sender !== 'person') {
        const words = readSourceWords(message.text);
        // Not a source, but "he" may mean someone the object just asked about.
        this.mentions.push(...findMentions(words, this.lexicon, ''));
        const question = splitStorySentences(message.text).filter((s) => s.text.endsWith('?')).pop()?.text ?? '';
        questionIsAboutOther =
          !/\b(?:i|i'm|me|my|mine)\b/i.test(question) && this.read(question, readSourceWords(question)).introducesThing;
        continue;
      }
      let itIsUnclear = questionIsAboutOther;
      for (const sentence of this.sentences.filter((s) => s.message === message)) {
        const { statements, introducesThing } = this.read(sentence.text, sentence.words, {
          earlier: [...this.mentions],
          sourceId: message.id,
          itIsUnclear,
        });
        this.mentions.push(...findMentions(sentence.words, this.lexicon, message.id));
        itIsUnclear ||= introducesThing;
        if (sentence.isQuestion) continue;
        const add = (statement: Statement) => {
          this.statements.push({ statement, sentence, order: this.statements.length, isWithdrawn: sentence.isWithdrawn });
        };
        for (const statement of statements) {
          add(statement);
          // "Mom was sad so Dad sold it" also says that Dad sold it.
          for (const { link, statement: linked } of statement.linked) {
            if (/^(?:so|because|when|while|after|where|although|though)$/.test(link)) add(linked);
          }
        }
      }
    }
  }

  /** "Mom didn't buy it" takes back an earlier "Mom bought it in Paris". */
  private withdrawContradicted(): void {
    for (const later of this.statements) {
      const opposite = withoutNegation(later.statement);
      if (!opposite) continue;
      for (const earlier of this.statements.slice(0, later.order)) {
        if (provesStatement(opposite, earlier.statement, { samePerson: () => false, ignoreDoubt: true })) {
          earlier.isWithdrawn = true;
        }
      }
    }
  }

  // --- the story ------------------------------------------------------------

  readStorySentence(text: string, previous: StorySentence[]): StorySentence {
    const words = readSourceWords(text);
    const earlier = previous.flatMap((s) => findMentions(s.words, this.lexicon, 'story'));
    const before = previous[previous.length - 1];
    const itIsUnclear = before !== undefined && this.read(before.text, before.words).introducesThing;
    const { statements, tokens } = this.read(text, words, { earlier, sourceId: 'story', itIsUnclear });
    return { text, words, statements, tokens };
  }

  /** People of this gender, or of unknown gender, that were mentioned anywhere in the conversation. */
  private peopleWhoFit(pronoun: Token['pronoun']): Set<string> {
    const gender = pronoun === 'he' ? 'male' : 'female';
    return new Set(this.mentions.filter((m) => !m.gender || m.gender === gender).map((m) => m.key));
  }

  private compareOptions(isNextStatement: boolean, ignoreDoubt = false): CompareOptions {
    return {
      ignoreDoubt,
      samePerson: (story, source) => {
        // The story follows the owner from one statement to the next, so the pronoun still means the same.
        if (isNextStatement && story.pronoun && story.pronoun === source.pronoun) return true;
        if (story.value === source.value && story.value.endsWith('-here')) return true;
        if (!story.pronoun || story.referent !== 'none') return false;
        // The story never says who "he" is: fine if the conversation has only one candidate.
        const people = this.peopleWhoFit(story.pronoun);
        const named = source.value.replace(/'s$/, '');
        if (named.startsWith('@')) return people.size === 1 && people.has(named);
        if (people.size > 0) return false;
        return named === OBJECT || (source.referent === 'none' && story.pronoun === source.pronoun);
      },
    };
  }

  private findProof(
    statement: Statement,
    previous: OwnerStatement | null,
    options?: { citedMessageId?: string; ignoreDoubt?: boolean }
  ): { source: OwnerStatement; pairs: TokenPair[] } | null {
    const isNext = (s: OwnerStatement) =>
      previous !== null && s.order === previous.order + 1 && s.sentence.message === previous.sentence.message;
    const candidates = [...this.statements].sort((a, b) => Number(isNext(b)) - Number(isNext(a)));
    for (const source of candidates) {
      if (source.isWithdrawn) continue;
      if (options?.citedMessageId && source.sentence.message.id !== options.citedMessageId) continue;
      if (source.sentence.isDoubted && !statement.isHedged && !options?.ignoreDoubt) continue;
      const pairs = provesStatement(statement, source.statement, this.compareOptions(isNext(source), options?.ignoreDoubt));
      if (pairs) return { source, pairs };
    }
    return null;
  }

  private toHits({ source, pairs }: { source: OwnerStatement; pairs: TokenPair[] }): Hit[] {
    const { sentence, statement } = source;
    const isHedged = statement.isHedged || sentence.isDoubted;
    const hits: Hit[] = [{ sentence, words: pairs.flatMap((p) => p.source.words), isHedged }];
    for (const { story, source: token } of pairs) {
      // The story names someone the owner only called "he" or "Rose" here: show where they were introduced.
      if (!token.value.startsWith('@') || story.pronoun) continue;
      const wanted = withoutDeterminer(story.words).map((w) => w.norm);
      if (!token.pronoun && wanted.every((norm) => token.words.some((w) => w.norm === norm))) continue;
      const mention = this.mentions.find((m) => m.sourceId && m.key === token.value.replace(/'s$/, '') &&
        (token.pronoun || wanted.some((norm) => m.words.some((w) => w.norm === norm))));
      const introduced = mention && this.sentences.find((s) => s.message.id === mention.sourceId && mention.words.every((w) => s.words.includes(w)));
      if (introduced && mention) hits.push({ sentence: introduced, words: mention.words, isHedged: false });
    }
    return hits;
  }

  /** "Remembered with my dad and my best friend.", "Tied to Seattle.", "In 2019.": things the owner named. */
  private matchList(sentence: StorySentence): Hit[] | null {
    const lead = sentence.text.match(/^(?:remembered\s+with|tied\s+to|(?=(?:in|around)\s+\d))\s*/i);
    if (!lead) return null;
    const items: SourceWord[][] = [[]];
    for (const word of readSourceWords(sentence.text.slice(lead[0].length))) {
      if (word.norm === 'and' || word.breakBefore) items.push([]);
      if (word.norm !== 'and') items[items.length - 1].push(word);
    }
    const hits: Hit[] = [];
    for (const item of items.filter((i) => i.length > 0)) {
      const wanted = item.filter((w) => !/^(?:my|our|the|a|an|in|around)$/.test(w.norm)).map((w) => w.norm);
      if (wanted.length === 0 || this.typeOfFact(item.filter((w) => !/^(?:in|around)$/.test(w.norm))) === null) return null;
      const found = this.statements
        .filter((s) => !s.isWithdrawn && !s.sentence.isDoubted && !s.statement.isHedged && !withoutNegation(s.statement))
        .map((s) => ({ s, at: findSequence(s.statement.words, wanted) }))
        .filter(({ at }) => at >= 0)
        .sort((a, b) => Number(Boolean(a.s.sentence.correction)) - Number(Boolean(b.s.sentence.correction)))[0];
      if (!found) return null;
      hits.push({ sentence: found.s.sentence, words: found.s.statement.words.slice(found.at, found.at + wanted.length), isHedged: false });
    }
    return hits.length > 0 ? hits : null;
  }

  // --- the photo ------------------------------------------------------------

  private matchPhoto(statement: Statement): PhotoObservation | null {
    if (statement.linked.length > 0) return null;
    return this.photos.find((photo) => this.showsInPhoto(statement, photo.detail)) ?? null;
  }

  private showsInPhoto(statement: Statement, detail: string): boolean {
    const shown = this.read(detail, readSourceWords(detail));
    if (shown.statements.some((s) => provesStatement(statement, s, { samePerson: () => false }))) return true;

    const values = (tokens: Token[]) => tokens.map((t) => t.value).filter((v) => v !== `${OBJECT}'s`);
    const whole = values(shown.tokens);
    const items: string[][] = [[]];
    shown.tokens.forEach((token) => {
      if (token.breakBefore || token.value === 'and') items.push([]);
      if (token.value !== 'and') items[items.length - 1].push(...values([token]));
    });
    const same = (a: string[], b: string[]) => a.length > 0 && a.length === b.length && a.every((v, i) => v === b[i]);

    const details = statement.details.filter((d) => !/^in (?:photo|picture|image)$/.test(values(d.tokens).join(' ')));
    const core = values(statement.core);
    const attached = details.flatMap((d) => values(d.tokens));
    const isShown = (rest: string[]) => same(rest, whole) || items.some((item) => same(rest, item));

    // "There is a cracked strap", "You can see a cracked strap", "A cracked strap."
    const opening = [['there', 'be'], [OBJECT, 'have'], [OBJECT, 'can', 'see'], ['i', 'can', 'see'], ['we', 'can', 'see'], []]
      .find((words) => words.every((w, i) => core[i] === w)) ?? [];
    if (isShown([...core.slice(opening.length), ...attached])) return true;

    const be = core.indexOf('be');
    if (be < 1) return false;
    // "Initials are engraved on the back" from "Initials engraved on the back"
    const subject = core.slice(0, be);
    const said = core.slice(be + 1);
    if (said.length === 0) return false;
    if (isShown([...subject, ...said, ...attached])) return true;
    // "The strap is cracked" from "A cracked leather strap": the word must describe that very noun.
    return said.length === 1 && items.some((item) => {
      const end = item.findIndex((v) => /^(?:on|in|at|with|near|beside|under|over|across|along|from|of)$/.test(v));
      const noun = end < 0 ? item : item.slice(0, end);
      const extra = end < 0 ? [] : item.slice(end);
      return (
        noun.length > subject.length &&
        same(noun.slice(-subject.length), subject) &&
        noun.slice(0, -subject.length).includes(said[0]) &&
        (attached.length === 0 || same(attached, extra))
      );
    });
  }

  // --- result ---------------------------------------------------------------

  trace(
    sentence: StorySentence,
    previous: OwnerStatement | null = null,
    citedMessageId?: string
  ): { result: TracedSentence; last: OwnerStatement | null } {
    const { text } = sentence;
    const unsupported = (reason: TraceReason) => ({ result: this.unsupported(sentence, reason), last: null });

    const name = (words: SourceWord[]) => withoutDeterminer(words).map((w) => w.norm).join(' ');
    if (sentence.words.length === 0) return unsupported('not-found');
    if (name(sentence.words) === name(readSourceWords(this.objectName))) return unsupported('object-name');
    if (/\?["'\u201d\u2019)\]]*$/.test(text)) return unsupported('different');

    const hits: Hit[] = [];
    const photos = new Set<PhotoObservation>();
    let last: OwnerStatement | null = previous;
    const listed = this.matchList(sentence);
    if (listed) {
      hits.push(...listed);
      last = null;
    } else {
      const isForeign = sentence.words.some((w) => /^\p{Ll}/u.test(w.raw) && /[^\p{ASCII}'\u2019]/u.test(w.raw));
      const isWhole = (source: OwnerStatement) =>
        source.sentence.words.map((w) => w.norm).join(' ') === sentence.words.map((w) => w.norm).join(' ');
      for (const statement of sentence.statements) {
        const proof = this.findProof(statement, last, { citedMessageId });
        // These rules only know English. Any other language has to match word for word.
        if (proof && (!isForeign || isWhole(proof.source))) {
          hits.push(...this.toHits(proof));
          last = proof.source;
          continue;
        }
        const photo = citedMessageId ? null : this.matchPhoto(statement);
        if (!photo) return unsupported(this.explain(sentence, statement));
        photos.add(photo);
        last = null;
      }
      if (sentence.statements.length === 0) return unsupported('not-found');
    }

    const verification = verifyStoryAgainstRecord(
      { title: '', introduction: '', body: text },
      this.record,
      this.objectName,
      { extraUserText: this.photos.map((p) => p.detail).join('\n') }
    );
    if (!verification.passed) {
      return unsupported(verification.issues.some((i) => i.kind === 'superseded_detail') ? 'corrected' : 'different');
    }

    const quotes = this.buildQuotes(hits);
    return {
      last,
      result: {
        trace: {
          sentence: text,
          sourceMessageIds: quotes.map((q) => q.messageId),
          photoObservationIds: Array.from(photos, (p) => p.id),
          kind: photos.size > 0 ? 'photo' : 'said',
        },
        quotes,
        photos: Array.from(photos),
        missingWords: [],
      },
    };
  }

  private explain(sentence: StorySentence, statement: Statement): TraceReason {
    const replaced = this.sentences.flatMap((s) => (s.correction ? [readSourceWords(s.correction.from).map((w) => w.norm)] : []));
    if (replaced.some((value) => findSequence(sentence.words, value) >= 0)) return 'corrected';
    const withdrawn = this.statements.some(
      (s) => s.isWithdrawn && provesStatement(statement, s.statement, this.compareOptions(false, true))
    );
    if (withdrawn) return 'corrected';
    if (this.findProof(statement, null, { ignoreDoubt: true })) return 'uncertain';
    return this.missingWords(sentence).length > 0 ? 'not-found' : 'different';
  }

  private missingWords(sentence: StorySentence): string[] {
    const known = (token: Token) =>
      token.value === OBJECT || token.value.startsWith('<') || token.pronoun !== undefined ||
      token.words.every((w) => this.knownWords.has(w.norm)) ||
      (token.value.startsWith('@') && this.mentions.some((m) => m.key === token.value.replace(/'s$/, '')));
    const small = /^(?:i|we|me|us|my|our|be|was|have|had|do|did|in|on|at|to|of|for|with|from|by|and|but|that|this|as|so|not|there|who|which)$/;
    return Array.from(
      new Set(sentence.tokens.filter((t) => t.words.length > 0 && !small.test(t.value) && !known(t)).map((t) => t.words.map((w) => w.raw).join(' ')))
    );
  }

  private unsupported(sentence: StorySentence, reason: TraceReason): TracedSentence {
    return {
      trace: { sentence: sentence.text, sourceMessageIds: [], photoObservationIds: [], kind: 'unsupported' },
      quotes: [],
      photos: [],
      reason,
      missingWords: reason === 'not-found' ? this.missingWords(sentence) : [],
      closest: reason === 'object-name' ? undefined : this.findClosest(sentence),
    };
  }

  /** The owner's sentence that shares most words with this one, if it shares enough to be of use. */
  private findClosest(sentence: StorySentence): TraceQuote | undefined {
    const small = /^(?:i|we|he|she|it|you|they|me|us|him|her|them|my|our|his|its|your|the|a|an|be|is|was|were|have|had|has|do|did|in|on|at|to|of|for|with|from|by|and|but|that|this|as|so|not|there|when|who)$/;
    const wanted = new Set(sentence.words.map((w) => w.norm).filter((w) => !small.test(w)));
    let best: { sentence: OwnerSentence; shared: number } | null = null;
    for (const candidate of this.sentences) {
      const shared = new Set(candidate.words.map((w) => w.norm).filter((w) => wanted.has(w))).size;
      if (shared >= 2 && shared * 3 >= wanted.size && (!best || shared > best.shared)) best = { sentence: candidate, shared };
    }
    if (!best) return undefined;
    return { messageId: best.sentence.message.id, parts: [{ text: best.sentence.text, highlighted: false }] };
  }

  private buildQuotes(hits: Hit[]): TraceQuote[] {
    interface Entry { ranges: Array<{ start: number; end: number }>; correction?: AppliedCorrection; isCorrection?: boolean; isHedged?: boolean }
    const byMessage = new Map<ConversationMessage, Entry>();
    const entry = (message: ConversationMessage): Entry => {
      const found = byMessage.get(message) ?? { ranges: [] };
      byMessage.set(message, found);
      return found;
    };
    for (const { sentence, words, isHedged } of hits) {
      const target = entry(sentence.message);
      target.ranges.push(...highlightRanges(sentence, words.filter((w) => !w.isCorrected)));
      target.isHedged ||= isHedged;
      const { correction } = sentence;
      if (!correction || !words.some((w) => w.isCorrected)) continue;
      target.correction = correction;
      const source = entry(correction.sentence.message);
      const to = readSourceWords(correction.to).map((w) => w.norm);
      const at = findSequence(correction.sentence.words, to);
      if (at >= 0) source.ranges.push(...highlightRanges(correction.sentence, correction.sentence.words.slice(at, at + to.length)));
      source.isCorrection = true;
    }
    return this.messages.flatMap((message) => {
      const found = byMessage.get(message);
      if (!found) return [];
      const { correction } = found;
      return [
        {
          messageId: message.id,
          parts: quoteParts(message.text, found.ranges),
          correctedLater:
            correction && correction.sentence.message !== message ? { from: correction.from, to: correction.to } : undefined,
          isCorrection: found.isCorrection,
          isUncertain: found.isHedged || undefined,
        },
      ];
    });
  }
}

/** The verb of a statement that tells an event, or null for "It was Seattle" and bare answers. */
function eventOf(statement: Statement): string | null {
  const [subject, verb] = [statement.core[0]?.value ?? '', statement.core.find((t) => t.value !== 'not' && t.isVerb)?.value];
  if (!verb) return null;
  if (/^(?:was|be|mean|meant)$/.test(verb) && /^(?:<object>|\?it|that|this|i)$/.test(subject)) return null;
  return verb;
}

/** Joins matched words that stand next to each other into readable stretches. */
function highlightRanges(sentence: OwnerSentence, matched: SourceWord[]): Array<{ start: number; end: number }> {
  const starts = new Set(matched.map((w) => w.start));
  const ranges: Array<{ start: number; end: number }> = [];
  let run: { start: number; end: number } | null = null;
  let leading: number | null = null;
  for (const word of sentence.words) {
    if (starts.has(word.start) && !word.isCorrected) {
      if (!run) {
        run = { start: leading ?? word.start, end: word.end };
        ranges.push(run);
      }
      run.end = word.end;
      leading = null;
    } else if (/^(?:a|an|the|my|our|now|maybe|perhaps|probably)$/.test(word.norm) && !word.isCorrected) {
      leading ??= word.start;
    } else {
      run = null;
      leading = null;
    }
  }
  return ranges.map((r) => ({ start: sentence.start + r.start, end: sentence.start + r.end }));
}

const LONG_MESSAGE = 320;

/** Cuts a message into highlighted and plain parts, dropping unrelated sentences of a long one. */
function quoteParts(text: string, ranges: Array<{ start: number; end: number }>): QuotePart[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let from = 0;
  let to = text.length;
  if (text.length > LONG_MESSAGE && sorted.length > 0) {
    const used = splitStorySentences(text, { casualPunctuation: true }).filter((s) =>
      sorted.some((r) => r.start < s.end && r.end > s.start)
    );
    from = used[0]?.start ?? 0;
    to = used[used.length - 1]?.end ?? text.length;
  }
  const parts: QuotePart[] = [];
  const push = (value: string, highlighted: boolean) => {
    if (value) parts.push({ text: value, highlighted });
  };
  if (from > 0) push('\u2026 ', false);
  let position = from;
  for (const range of sorted) {
    if (range.end <= position) continue;
    push(text.slice(position, Math.max(position, range.start)), false);
    push(text.slice(Math.max(position, range.start), range.end), true);
    position = range.end;
  }
  push(text.slice(position, to), false);
  if (to < text.length) push(' \u2026', false);
  return parts;
}

// ---------------------------------------------------------------------------
// Whole stories
// ---------------------------------------------------------------------------

/** Traces single sentences without the rest of the story around them. */
export function createSentenceTracer(
  story: KeepsakeStory
): (sentence: string, citedMessageId?: string) => TracedSentence {
  const tracer = new StoryTracer(story);
  return (sentence, citedMessageId) => tracer.trace(tracer.readStorySentence(sentence, []), null, citedMessageId).result;
}

export interface TracedBlock {
  kind: 'introduction' | 'paragraph';
  sentences: TracedSentence[];
}

export interface TracedStory {
  blocks: TracedBlock[];
  saidCount: number;
  photoCount: number;
  editedCount: number;
  /** Sentences that should be reviewed, because nothing the owner said was found behind them. */
  unsupportedCount: number;
  hasConversation: boolean;
  /** The card was edited before Keepsake kept the earlier text, so those edits cannot be told apart. */
  hasUnknownEdits: boolean;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

const allSentences = (...texts: Array<string | undefined>) =>
  texts.flatMap((text) => splitStorySentences(text ?? '').map((s) => s.text));

/** Pairs up sentences that kept their place: index in the current text -> index in the original. */
function alignSentences(original: string[], current: string[]): Map<number, number> {
  const same = (i: number, j: number) => squash(original[i]) === squash(current[j]);
  const length = Array.from({ length: original.length + 1 }, () => new Array<number>(current.length + 1).fill(0));
  for (let i = original.length - 1; i >= 0; i--) {
    for (let j = current.length - 1; j >= 0; j--) {
      length[i][j] = same(i, j) ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
    }
  }
  const pairs = new Map<number, number>();
  for (let i = 0, j = 0; i < original.length && j < current.length; ) {
    if (same(i, j)) pairs.set(j++, i++);
    else if (length[i + 1][j] >= length[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** Finds sentences the owner changed, moved or repeated, or whose "she" now means someone else. */
function findEdited(tracer: StoryTracer, original: string[], current: string[]): Set<number> {
  const pairs = alignSentences(original, current);
  const read = (sentences: string[]) =>
    sentences.reduce<StorySentence[]>((all, text) => [...all, tracer.readStorySentence(text, all)], []);
  const before = read(original);
  const now = read(current);
  const edited = new Set<number>();
  current.forEach((_, j) => {
    const i = pairs.get(j);
    if (i === undefined) {
      edited.add(j);
      return;
    }
    const meaning = (s: StorySentence) => s.tokens.map((t) => t.value).join(' ');
    const isUnclear = now[j].tokens.some((t) => t.value.startsWith('?'));
    const followsSame = squash(current[j - 1] ?? '') === squash(original[i - 1] ?? '') && !edited.has(j - 1);
    if (meaning(before[i]) !== meaning(now[j]) || (isUnclear && !followsSame)) edited.add(j);
  });
  return edited;
}

/** Traces the introduction and every paragraph of a card, in reading order. */
export function traceStory(story: KeepsakeStory): TracedStory {
  const tracer = new StoryTracer(story);
  const introduction = story.introduction ?? '';
  const texts: Array<{ kind: TracedBlock['kind']; text: string; citedMessageId?: string }> = [];
  if (introduction.trim()) texts.push({ kind: 'introduction', text: introduction });
  if (!story.hasManualEdits && story.provenanceLines?.length) {
    for (const line of story.provenanceLines) {
      texts.push({ kind: 'paragraph', text: line.text, citedMessageId: line.sourceMessageId });
    }
  } else {
    for (const paragraph of (story.body ?? '').split(/\n{2,}/)) {
      if (paragraph.trim()) texts.push({ kind: 'paragraph', text: paragraph });
    }
  }

  const before = story.textBeforeEdits;
  const edited = before
    ? findEdited(tracer, allSentences(before.introduction, before.body), texts.flatMap((t) => allSentences(t.text)))
    : new Set<number>();

  const readSoFar: StorySentence[] = [];
  let last: OwnerStatement | null = null;
  const blocks = texts.map(({ kind, text, citedMessageId }): TracedBlock => ({
    kind,
    sentences: allSentences(text).map((sentence) => {
      const read = tracer.readStorySentence(sentence, readSoFar);
      const isEdited = edited.has(readSoFar.length);
      readSoFar.push(read);
      if (isEdited) {
        last = null;
        return {
          trace: { sentence, sourceMessageIds: [], photoObservationIds: [], kind: 'edited' },
          quotes: [],
          photos: [],
          missingWords: [],
        };
      }
      const traced = tracer.trace(read, last, citedMessageId);
      last = traced.last;
      return traced.result;
    }),
  }));

  const all = blocks.flatMap((block) => block.sentences);
  const count = (kind: StorySentenceTrace['kind']) =>
    all.filter((s) => s.trace.kind === kind && s.reason !== 'object-name').length;
  return {
    blocks,
    saidCount: all.filter((s) => s.quotes.length > 0).length,
    photoCount: count('photo'),
    editedCount: count('edited'),
    unsupportedCount: count('unsupported'),
    hasConversation: (story.conversation ?? []).some((m) => m.sender === 'person'),
    hasUnknownEdits: Boolean(story.hasManualEdits && (!before || before.hadEarlierEdits)),
  };
}

/** Keeps the text from before the first edit, so edited sentences can be recognised later. */
export function rememberTextBeforeEdits(story: KeepsakeStory): KeepsakeStory['textBeforeEdits'] {
  if (story.textBeforeEdits) return story.textBeforeEdits;
  return {
    objectName: story.objectName ?? '',
    introduction: story.introduction ?? '',
    body: story.body ?? '',
    ...(story.hasManualEdits ? { hadEarlierEdits: true } : {}),
  };
}
