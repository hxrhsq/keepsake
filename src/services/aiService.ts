/** The external service that receives what the user types, and the photo if it can see. */
export interface AiServiceInfo {
  name: string;
  /** What the provider does with the data: how long it keeps it, and for what. */
  dataNotice: string;
  seesPhotos: boolean;
  /** Only on the operator's own computer; see docs/LOCAL_AI.md. */
  freeTier?: true;
}

/**
 * What the backend says about its AI: who it uses, "off" when it has none, or null when it
 * did not name the service this app was written for. Null means the same as "off", except
 * that the app may ask again. An older backend has no such route and may use another
 * provider, so silence must never count as permission to send anything.
 */
export type AiServiceStatus = AiServiceInfo | 'off' | null;

/** The one service the app's notices, docs and terms are about. */
const EXPECTED_NAME = 'Google Gemini';

/**
 * A service on Gemini's free tier is refused, unless this is the local AI mode: there Google may
 * read what is sent, and the public site promises the opposite.
 */
export function parseAiServiceStatus(
  raw: unknown,
  { allowFreeTier = false } = {}
): AiServiceStatus {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (rec.available === false) return 'off';
  const dataNotice = typeof rec.dataNotice === 'string' ? rec.dataNotice.trim().slice(0, 300) : '';
  if (rec.available !== true || rec.name !== EXPECTED_NAME || !dataNotice) return null;
  const isFreeTier = rec.freeTier !== undefined && rec.freeTier !== false;
  if (isFreeTier && !allowFreeTier) return null;
  return {
    name: EXPECTED_NAME,
    dataNotice,
    seesPhotos: rec.seesPhotos === true,
    ...(isFreeTier ? { freeTier: true as const } : {}),
  };
}

export function isNamedService(status: AiServiceStatus | undefined): status is AiServiceInfo {
  return Boolean(status) && status !== 'off';
}

export function canSeePhotos(status: AiServiceStatus | undefined): status is AiServiceInfo {
  return isNamedService(status) && status.seesPhotos;
}

export function describeAiService(service: AiServiceInfo): string {
  return `${service.name}, an external AI service`;
}
