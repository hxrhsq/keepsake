import { ArrowRight, BookOpen } from 'lucide-react';
import { EXAMPLE_OBJECT, EXAMPLE_STORY, DEMO_STORY_DISCLOSURE } from '../data/exampleStory';
import { SAMPLE_OBJECTS } from '../data/sampleObjects';
import { describeAiService, isNamedService, type AiServiceStatus } from '../services/aiService';
import { builtInOpening } from '../services/builtInInterview';
import type { KeepsakeObject } from '../types/keepsake';
import { ExampleFamilyLink } from './ExampleFamilyLink';

interface LandingPageProps {
  /** Undefined while asking. Null when the backend names nobody, and then nothing is sent to an AI. */
  aiService: AiServiceStatus | undefined;
  onStartStory: () => void;
  onQuickSelectObject: (object: KeepsakeObject) => void;
  onOpenExampleStory: () => void;
}

export function LandingPage({
  aiService,
  onStartStory,
  onQuickSelectObject,
  onOpenExampleStory,
}: LandingPageProps) {
  const cameraObj = SAMPLE_OBJECTS[0];
  const watchObj = SAMPLE_OBJECTS[3];
  const postcardObj = SAMPLE_OBJECTS[5];

  return (
    <main className="landing-container page-transition">
      <section className="landing-hero" aria-labelledby="landing-main-heading">
        <div className="landing-copy">
          <p className="eyebrow">Keepsake · Object-led memory archive</p>
          <h1 id="landing-main-heading" className="landing-headline">
            Let an old object ask the questions.
          </h1>
          <p className="landing-subheadline">
            Upload a photo of a keepsake or pick a sample. Answer a few questions from its point of
            view, and save an archival story card built from what you said.
          </p>

          <div className="landing-cta-group">
            <button
              id="start-story-hero-btn"
              type="button"
              className="btn-primary"
              onClick={onStartStory}
            >
              <span>Start Interview</span>
              <ArrowRight size={17} strokeWidth={1.9} />
            </button>
            <button
              id="see-example-story-hero-btn"
              type="button"
              className="btn-secondary"
              onClick={onOpenExampleStory}
            >
              <BookOpen size={15} />
              <span>See an Example Card</span>
            </button>
            <p className="landing-reassurance">
              For adults (18+) · No account needed · You have the last word on every card.
            </p>
            {aiService !== undefined && !isNamedService(aiService) && (
              <p className="landing-reassurance" id="landing-ai-status">
                Live AI is not switched on here right now. The object asks built-in questions, and your
                card holds your own sentences. With live AI, the object can also look at its photo and
                ask about what it sees.
              </p>
            )}
            {isNamedService(aiService) && (
              <p className="landing-reassurance" id="landing-ai-status">
                The object's questions and the card are written by {describeAiService(aiService)}.
                {aiService.seesPhotos &&
                  ' If you agree, the object also looks at its photo and asks about what it sees.'}
              </p>
            )}
          </div>
        </div>

        <div className="hero-photo-composition" aria-label="Photographs of everyday keepsakes">
          <div
            className="photo-plate"
            role="button"
            tabIndex={0}
            onClick={() => onQuickSelectObject(cameraObj)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onQuickSelectObject(cameraObj);
              }
            }}
          >
            <div className="photo-plate-image-wrap tall">
              <img
                src={cameraObj.imageUrl}
                alt="A vintage 35mm film camera with a worn leather strap resting on warm linen"
              />
            </div>
            <div className="photo-plate-caption">
              <span>{cameraObj.name}</span>
              <span>Try sample →</span>
            </div>
          </div>

          <div className="hero-photo-stack">
            <div
              className="photo-plate"
              role="button"
              tabIndex={0}
              onClick={() => onQuickSelectObject(watchObj)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onQuickSelectObject(watchObj);
                }
              }}
            >
              <div className="photo-plate-image-wrap">
                <img
                  src={watchObj.imageUrl}
                  alt="A vintage mechanical wristwatch on textured cotton paper"
                />
              </div>
              <div className="photo-plate-caption">
                <span>{watchObj.name}</span>
                <span>Try sample →</span>
              </div>
            </div>

            <div
              className="photo-plate"
              role="button"
              tabIndex={0}
              onClick={() => onQuickSelectObject(postcardObj)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onQuickSelectObject(postcardObj);
                }
              }}
            >
              <div className="photo-plate-image-wrap">
                <img
                  src={postcardObj.imageUrl}
                  alt="A handwritten European postcard resting beside an olive sprig"
                />
              </div>
              <div className="photo-plate-caption">
                <span>{postcardObj.name}</span>
                <span>Try sample →</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <aside className="landing-demo-card" aria-labelledby="landing-demo-heading">
        <div className="demo-card-thumb-wrap">
          <img
            src={EXAMPLE_OBJECT.imageUrl}
            alt="A golden teddy bear with stitched feet on a wooden windowsill beside a linen curtain"
            className="demo-card-thumb"
            loading="lazy"
          />
        </div>
        <div className="demo-card-copy">
          <p className="eyebrow">Preloaded example · one click, no account, no AI call</p>
          <h2 id="landing-demo-heading" className="demo-card-title">
            {EXAMPLE_STORY.title}
          </h2>
          <p className="demo-card-desc">
            The teddy bear Grandmother Rose bought with her first paycheck, as a finished story
            card. Open it and select any sentence to compare it with the closest thing said in
            the sample conversation.
          </p>
          <p className="demo-card-disclosure" id="landing-demo-disclosure">
            {DEMO_STORY_DISCLOSURE}
          </p>
          <button
            id="open-example-story-btn"
            type="button"
            className="btn-primary"
            onClick={onOpenExampleStory}
          >
            <span>Open Rose&apos;s Example Card</span>
            <ArrowRight size={16} strokeWidth={1.9} />
          </button>
          <ExampleFamilyLink />
        </div>
      </aside>

      <section className="landing-journey-strip" aria-label="How Keepsake works">
        <p className="eyebrow">An object asks. You answer. Your words become an archival card.</p>
        <div className="journey-steps-grid">
          <article className="journey-step-item">
            <span className="journey-step-num">01</span>
            <h2 className="journey-step-title">Choose an everyday object</h2>
            <p className="journey-step-desc">
              Upload a photo of something on your shelf—a worn jacket, a coffee mug, a concert
              ticket, or an old watch—or pick one of the samples.
            </p>
          </article>
          <article className="journey-step-item">
            <span className="journey-step-num">02</span>
            <h2 className="journey-step-title">Have a low-pressure interview</h2>
            <p className="journey-step-desc">
              The object asks one question at a time in the first person—whether the
              memory is funny, ordinary, or complicated.
            </p>
          </article>
          <article className="journey-step-item">
            <span className="journey-step-num">03</span>
            <h2 className="journey-step-title">Have the last word</h2>
            <p className="journey-step-desc">
              Before the story is written, you keep, reword or leave out each of your sentences. On
              the card, select any sentence to see the closest thing you said.
            </p>
          </article>
        </div>
      </section>

      <aside className="landing-object-whisper" aria-label="Sample object voice">
        <img
          src="/images/objects/leather-jacket.jpg"
          alt="Well-worn brown leather jacket draped over a wooden chair"
          className="whisper-thumb"
          loading="lazy"
        />
        <div>
          <p className="whisper-quote">
            “{builtInOpening('jacket').replace('Hello. ', '')}”
          </p>
          <p className="whisper-attribution">— Leather Jacket (sample object)</p>
        </div>
        <button
          id="landing-talk-jacket-btn"
          type="button"
          className="btn-secondary"
          onClick={() => onQuickSelectObject(SAMPLE_OBJECTS[1])}
        >
          <span>Interview This Jacket</span>
          <ArrowRight size={15} />
        </button>
      </aside>
    </main>
  );
}
