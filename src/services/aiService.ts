/** The external service that receives what the user types, and the photo if it can see. */
export interface AiServiceInfo {
  name: string;
  /** Where its servers are, when the provider is sure of it. */
  location?: string;
  seesPhotos: boolean;
}

const shortText = (value: unknown): string =>
  typeof value === 'string' ? value.trim().slice(0, 80) : '';

export function parseAiServiceInfo(raw: unknown): AiServiceInfo | null {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const name = shortText(rec.name);
  if (!name) return null;
  const location = shortText(rec.location);
  return { name, ...(location ? { location } : {}), seesPhotos: rec.seesPhotos === true };
}

/** For disclosure copy. Stays truthful, if vague, when the backend did not say who it uses. */
export function describeAiService(service: AiServiceInfo | null | undefined): string {
  if (!service) return 'an external AI service';
  const place = service.location ? ` on servers in ${service.location}` : '';
  return `${service.name}, an external AI service${place}`;
}
