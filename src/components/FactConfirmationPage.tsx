import { useMemo, useState } from 'react';
import { ArrowLeft, Check, Feather, ShieldQuestion } from 'lucide-react';
import type { FactConfirmationItem } from '../services/factConfirmation';
import { normalizeFactValue } from '../services/factConfirmation';
import type { FactCategory, FactDecisions, KeepsakeObject } from '../types/keepsake';

interface FactConfirmationPageProps {
  object: KeepsakeObject;
  items: FactConfirmationItem[];
  droppedUnverified: string[];
  demotedToUncertain: string[];
  isCompiling: boolean;
  notice: string | null;
  onConfirm: (decisions: FactDecisions) => void;
  onBackToConversation: () => void;
}

const CATEGORY_LABELS: Record<FactCategory, string> = {
  person: 'People',
  relationship: 'Relationships',
  place: 'Places',
  event: 'Moments',
  date: 'Dates',
  uncertain: 'Uncertain details',
  'user-confirmed': 'Marked certain by you',
};

const CATEGORY_ORDER: FactCategory[] = [
  'person',
  'relationship',
  'place',
  'event',
  'date',
  'user-confirmed',
  'uncertain',
];

export function FactConfirmationPage({
  object,
  items,
  droppedUnverified,
  demotedToUncertain,
  isCompiling,
  notice,
  onConfirm,
  onBackToConversation,
}: FactConfirmationPageProps) {
  const [excluded, setExcluded] = useState<string[]>(() =>
    items.filter((item) => !item.included).map((item) => normalizeFactValue(item.value))
  );
  const [upgraded, setUpgraded] = useState<string[]>(() =>
    items.filter((item) => item.upgradedByUser).map((item) => normalizeFactValue(item.value))
  );

  const grouped = useMemo(() => {
    const map = new Map<FactCategory, FactConfirmationItem[]>();
    for (const item of items) {
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return CATEGORY_ORDER.filter((category) => (map.get(category)?.length ?? 0) > 0).map(
      (category) => ({ category, items: map.get(category) as FactConfirmationItem[] })
    );
  }, [items]);

  const excludedSet = useMemo(() => new Set(excluded), [excluded]);
  const upgradedSet = useMemo(() => new Set(upgraded), [upgraded]);
  const includedCount = items.filter(
    (item) => !excludedSet.has(normalizeFactValue(item.value))
  ).length;

  const toggleInclude = (value: string) => {
    const norm = normalizeFactValue(value);
    setExcluded((prev) => (prev.includes(norm) ? prev.filter((v) => v !== norm) : [...prev, norm]));
  };

  const toggleCertain = (value: string) => {
    const norm = normalizeFactValue(value);
    setUpgraded((prev) => (prev.includes(norm) ? prev.filter((v) => v !== norm) : [...prev, norm]));
  };

  const handleConfirmClick = () => {
    onConfirm({ excluded, upgraded });
  };

  return (
    <main className="fact-gate-container page-transition">
      <header className="fact-gate-header">
        <p className="eyebrow">Before we write</p>
        <h1 className="page-title">The facts we will put on your card</h1>
        <p className="page-subtitle">
          Every line below comes from something you said about {object.name}. Untick anything you
          want left out, or mark an uncertain detail as certain—then we write the story from what
          is left.
        </p>
      </header>

      {notice && (
        <div className="calm-notice-banner" role="status">
          <span>{notice}</span>
        </div>
      )}

      {grouped.length === 0 ? (
        <section className="fact-gate-empty">
          <p>
            We could not find any confirmed details in this conversation yet. You can still compile
            a card, but it will only say that nothing was confirmed.
          </p>
        </section>
      ) : (
        grouped.map((group) => (
          <section key={group.category} className="fact-gate-group">
            <h2 className="fact-gate-group-title">{CATEGORY_LABELS[group.category]}</h2>
            <ul className="fact-gate-list">
              {group.items.map((item) => {
                const norm = normalizeFactValue(item.value);
                const isIncluded = !excludedSet.has(norm);
                const isCertain = upgradedSet.has(norm) || item.category === 'user-confirmed';
                return (
                  <li
                    key={item.key}
                    className={`fact-gate-row ${isIncluded ? '' : 'is-excluded'}`}
                  >
                    <label className="fact-gate-check">
                      <input
                        type="checkbox"
                        checked={isIncluded}
                        onChange={() => toggleInclude(item.value)}
                      />
                      <span className="fact-gate-value">{item.value}</span>
                    </label>

                    <p className="fact-gate-excerpt">
                      You said: “{item.excerpt}”
                      {item.turnNumber !== null && (
                        <span className="fact-gate-turn"> · your answer #{item.turnNumber}</span>
                      )}
                    </p>

                    <div className="fact-gate-badges">
                      {isCertain ? (
                        <span className="fact-badge is-certain">Marked certain by you</span>
                      ) : (
                        item.confidence === 'uncertain' && (
                          <>
                            <span className="fact-badge is-uncertain">Uncertain</span>
                            <button
                              type="button"
                              className="btn-ghost fact-upgrade-btn"
                              onClick={() => toggleCertain(item.value)}
                            >
                              <ShieldQuestion size={13} />
                              <span>Mark as certain</span>
                            </button>
                          </>
                        )
                      )}
                      {!isIncluded && <span className="fact-badge is-excluded">Left out</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}

      {(droppedUnverified.length > 0 || demotedToUncertain.length > 0) && (
        <section className="fact-gate-group fact-gate-automatic">
          <h2 className="fact-gate-group-title">Left out automatically</h2>
          <ul className="fact-gate-list">
            {droppedUnverified.map((value) => (
              <li key={`dropped-${value}`} className="fact-gate-row is-excluded">
                <span className="fact-gate-value">{value}</span>
                <p className="fact-gate-excerpt">
                  We could not find this in your own words, so it will not be written.
                </p>
              </li>
            ))}
            {demotedToUncertain.map((value) => (
              <li key={`demoted-${value}`} className="fact-gate-row">
                <span className="fact-gate-value">{value}</span>
                <p className="fact-gate-excerpt">
                  You sounded unsure, so it is treated as uncertain rather than fact.
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="fact-gate-actions">
        <button
          id="confirm-facts-btn"
          type="button"
          className="btn-terracotta"
          disabled={isCompiling}
          onClick={handleConfirmClick}
        >
          <Feather size={15} />
          <span>
            {isCompiling
              ? 'Writing your card...'
              : includedCount === 0
                ? 'Write card with no details'
                : 'These are correct — write my story'}
          </span>
        </button>

        <button
          id="back-to-conversation-btn"
          type="button"
          className="btn-secondary"
          disabled={isCompiling}
          onClick={onBackToConversation}
        >
          <ArrowLeft size={15} />
          <span>Back to conversation</span>
        </button>

        {includedCount > 0 && (
          <span className="fact-gate-count">
            <Check size={14} />
            <span>
              {includedCount} detail{includedCount === 1 ? '' : 's'} will be used
            </span>
          </span>
        )}
      </div>
    </main>
  );
}
