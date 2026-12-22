import { BookOpen, Plus } from 'lucide-react';
import type { AppView } from '../types/keepsake';

interface SiteHeaderProps {
  currentView: AppView;
  savedCount: number;
  onNavigate: (view: AppView) => void;
}

export function SiteHeader({ currentView, savedCount, onNavigate }: SiteHeaderProps) {
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <button
          id="nav-brand-home"
          type="button"
          className="brand-button"
          onClick={() => onNavigate('landing')}
          aria-label="Keepsake Home"
        >
          <span className="brand-wordmark">Keepsake</span>
          <span className="brand-tagline-inline">Every object has a story.</span>
        </button>

        <nav className="header-nav" aria-label="Primary">
          <button
            id="nav-start-story"
            type="button"
            className={`nav-link-btn ${
              currentView === 'choose-object' || currentView === 'conversation'
                ? 'active'
                : ''
            }`}
            onClick={() => onNavigate('choose-object')}
          >
            <Plus size={15} strokeWidth={2} />
            <span>New Story</span>
          </button>

          <button
            id="nav-my-keepsakes"
            type="button"
            className={`nav-link-btn ${currentView === 'collection' ? 'active' : ''}`}
            onClick={() => onNavigate('collection')}
          >
            <BookOpen size={15} strokeWidth={1.9} />
            <span>My Keepsakes</span>
            {savedCount > 0 && <span className="count-badge">{savedCount}</span>}
          </button>
        </nav>
      </div>
    </header>
  );
}
