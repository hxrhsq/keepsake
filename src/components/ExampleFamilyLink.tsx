import { Users } from 'lucide-react';
import { openExampleFamily } from '../services/familyRoute';

/** The way into the example family story. It needs no account and no backend, so it always shows. */
export function ExampleFamilyLink() {
  return (
    <button type="button" className="btn-secondary example-family-link" onClick={openExampleFamily}>
      <Users size={16} aria-hidden="true" />
      <span>See how a family remembers it</span>
    </button>
  );
}
