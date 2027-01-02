/** The external service that receives what the user types, and the photo if it can see. */
export interface AiServiceInfo {
  name: string;
  /** What the provider does with the data: where, how long, and for what. */
  dataNotice?: string;
  seesPhotos: boolean;
}

/**
 * What the backend says about its AI: who it uses, "off" when it has none, or null when
 * it did not say (an older backend, or no answer).
 */
export type AiServiceStatus = AiServiceInfo | 'off' | null;

export function parseAiServiceStatus(raw: unknown): AiServiceStatus {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (rec.available === false) return 'off';
  const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 80) : '';
  const dataNotice = typeof rec.dataNotice === 'string' ? rec.dataNotice.trim().slice(0, 300) : '';
  return name
    ? { name, ...(dataNotice ? { dataNotice } : {}), seesPhotos: rec.seesPhotos === true }
    : null;
}

export function canSeePhotos(status: AiServiceStatus | undefined): status is AiServiceInfo {
  return Boolean(status) && status !== 'off' && (status as AiServiceInfo).seesPhotos;
}

/** For disclosure copy. Truthful, if vague, when the backend did not say who it uses. */
export function describeAiService(status: AiServiceStatus | undefined): string {
  return status && status !== 'off'
    ? `${status.name}, an external AI service`
    : 'an external AI service';
}

export function dataNoticeOf(status: AiServiceStatus | undefined): string {
  return status && status !== 'off' ? (status.dataNotice ?? '') : '';
}
