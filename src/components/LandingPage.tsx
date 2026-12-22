import { ArrowRight } from 'lucide-react';
import { SAMPLE_OBJECTS } from '../data/sampleObjects';
import type { KeepsakeObject } from '../types/keepsake';

interface LandingPageProps {
  onStartStory: () => void;
  onQuickSelectObject: (object: KeepsakeObject) => void;
}

export function LandingPage({ onStartStory, onQuickSelectObject }: LandingPageProps) {
  const cameraObj = SAMPLE_OBJECTS[0];
  const watchObj = SAMPLE_OBJECTS[3];
  const postcardObj = SAMPLE_OBJECTS[5];

  return (
    <main className="landing-container page-transition">
      <section className="landing-hero" aria-labelledby="landing-main-heading">
        <div className="landing-copy">
          <p className="eyebrow">Every object has a story. Every story deserves to be remembered.</p>
          <h1 id="landing-main-heading" className="landing-headline">
            Some things are too meaningful to forget.
          </h1>
          <p className="landing-subheadline">
            Give an everyday object a voice, and discover the memories it holds.
          </p>

          <div className="landing-cta-group">
            <button
              id="start-story-hero-btn"
              type="button"
              className="btn-primary"
              onClick={onStartStory}
            >
              <span>Start a Story</span>
              <ArrowRight size={17} strokeWidth={1.9} />
            </button>
            <p className="landing-reassurance">
              No perfect words needed. Just bring an object and a memory.
            </p>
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
              <span>35mm SLR</span>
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
                <span>Heirloom</span>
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
                <span>Postmarked</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="landing-journey-strip" aria-label="How Keepsake works">
        <p className="eyebrow">An object speaks. A person remembers. A story comes to life.</p>
        <div className="journey-steps-grid">
          <article className="journey-step-item">
            <span className="journey-step-num">01</span>
            <h2 className="journey-step-title">Choose an everyday object</h2>
            <p className="journey-step-desc">
              Bring a worn leather jacket, a coffee mug, a concert ticket, or an old watch—either
              from your own shelf or our archival collection.
            </p>
          </article>
          <article className="journey-step-item">
            <span className="journey-step-num">02</span>
            <h2 className="journey-step-title">Have a quiet conversation</h2>
            <p className="journey-step-desc">
              Your object greets you in the first person, listening and asking one thoughtful
              question at a time—whether the memory is funny, ordinary, or bittersweet.
            </p>
          </article>
          <article className="journey-step-item">
            <span className="journey-step-num">03</span>
            <h2 className="journey-step-title">Keep the story in your words</h2>
            <p className="journey-step-desc">
              Your answers are shaped into a clean editorial story card grounded strictly in what
              you shared—never invented, and always yours to edit and save.
            </p>
          </article>
        </div>
      </section>

      <aside className="landing-object-whisper" aria-label="Sample object voice">
        <img
          src="/images/objects/leather-jacket.jpg"
          alt="Well-worn brown leather jacket draped over a wooden chair"
          className="whisper-thumb"
        />
        <div>
          <p className="whisper-quote">
            “I know every crease in my leather, and I’m pretty sure I remember a few nights you
            don’t talk about anymore. Do you remember the first time you wore me?”
          </p>
          <p className="whisper-attribution">— Leather Jacket, ready to listen</p>
        </div>
        <button
          id="landing-talk-jacket-btn"
          type="button"
          className="btn-secondary"
          onClick={() => onQuickSelectObject(SAMPLE_OBJECTS[1])}
        >
          <span>Answer It</span>
          <ArrowRight size={15} />
        </button>
      </aside>
    </main>
  );
}
