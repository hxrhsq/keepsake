import { useEffect, useState } from 'react';
import { describeLocalAi } from '../services/localAi';

interface LocalAiBarProps {
  apiBaseUrl: string;
  /** For filming: the line moves to the browser tab's title, which stays in view. */
  isRecording: boolean;
}

/** Only rendered by the development server that npm run local:ai starts; see docs/LOCAL_AI.md. */
export function LocalAiBar({ apiBaseUrl, isRecording }: LocalAiBarProps) {
  const [callsToday, setCallsToday] = useState<number | null>(null);
  const line = describeLocalAi(callsToday);

  useEffect(() => {
    const refresh = async () => {
      try {
        const response = await fetch(`${apiBaseUrl}/local-ai`);
        const body = (await response.json()) as { callsToday?: number };
        setCallsToday(typeof body.callsToday === 'number' ? body.callsToday : null);
      } catch {
        setCallsToday(null);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [apiBaseUrl]);

  useEffect(() => {
    if (!isRecording) return;
    const title = document.title;
    document.title = line;
    return () => {
      document.title = title;
    };
  }, [isRecording, line]);

  if (isRecording) return null;
  return (
    <p className="local-ai-bar" id="local-ai-bar">
      {line} Calls made elsewhere with the same key are not counted.
    </p>
  );
}
