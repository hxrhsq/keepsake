import { useState } from 'react';
import type { ProvenanceFact } from '../services/provenance';
import { segmentTextWithProvenance } from '../services/provenance';

interface ProvenanceTextProps {
  text: string;
  facts: ProvenanceFact[];
}

/**
 * Renders story text with traceable facts underlined. Clicking a mark reveals the
 * owner's own words (excerpt) and which answer it came from.
 */
export function ProvenanceText({ text, facts }: ProvenanceTextProps) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const segments = segmentTextWithProvenance(text, facts);

  return (
    <>
      {segments.map((segment, idx) => {
        if (!segment.fact) return <span key={idx}>{segment.text}</span>;

        const fact = segment.fact;
        const key = `${idx}:${fact.value}`;
        const isOpen = openKey === key;

        return (
          <span key={key} className="provenance-wrap">
            <button
              type="button"
              className={`provenance-mark ${isOpen ? 'is-open' : ''}`}
              aria-expanded={isOpen}
              onClick={() => setOpenKey(isOpen ? null : key)}
            >
              {segment.text}
            </button>
            {isOpen && (
              <span className="provenance-popover" role="note">
                <span className="provenance-popover-title">{fact.value}</span>
                <span className="provenance-popover-quote">You said: “{fact.excerpt}”</span>
                <span className="provenance-popover-meta">
                  {fact.turnNumber !== null
                    ? `Your answer #${fact.turnNumber}`
                    : 'From your conversation'}
                  {fact.confidence === 'uncertain' ? ' · marked uncertain' : ''}
                </span>
              </span>
            )}
          </span>
        );
      })}
    </>
  );
}
