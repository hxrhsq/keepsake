import { Info } from 'lucide-react';

/** The same label as on the story card, for the other pages that show a made-up example. */
export function DemoDisclosure({ text }: { text: string | null }) {
  return (
    text && (
      <p className="story-demo-disclosure">
        <Info size={15} aria-hidden="true" />
        <span>{text}</span>
      </p>
    )
  );
}
