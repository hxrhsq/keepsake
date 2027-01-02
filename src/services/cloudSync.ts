import type { KeepsakeStory } from '../types/keepsake';
import { storyEngine } from './aiEngine';
import { settledCopyOf } from './beforeWeWrite';
import { labelKnownDemo } from './demoLabel';

const CLIENT_ID_STORAGE_KEY = 'keepsake.client_id.v1';

/**
 * Returns a persistent anonymous per-browser identifier used to scope optional
 * DynamoDB/S3 persistence. This is NOT user authentication.
 */
export function getOrCreateClientId(storage: Storage | undefined = globalThis.localStorage): string {
  try {
    const existing = storage?.getItem(CLIENT_ID_STORAGE_KEY)?.trim();
    if (existing && /^[a-zA-Z0-9-]{16,64}$/.test(existing)) {
      return existing;
    }
    const generated =
      typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `ks-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 10)}`;
    storage?.setItem(CLIENT_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `ks-${Date.now().toString(36)}-ephemeral-session`;
  }
}

function parseDataUrl(dataUrl: string): { contentType: string; bytes: Uint8Array } | null {
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const contentType = match[1].toLowerCase();
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { contentType, bytes };
}

export interface CloudSaveResult {
  synced: boolean;
  cloudImageKey?: string;
  cloudSyncedAt?: string;
}

/**
 * Optional S3 + DynamoDB persistence client.
 * Local storage remains the source of truth; if cloud storage is not configured
 * or returns 503, this client disables itself for the rest of the session so
 * offline / local-simulation usage stays quiet and fast.
 */
export class CloudStorySync {
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clientId: string;
  private readonly timeoutMs: number;
  private readonly keepsChoices: () => Promise<boolean>;
  private disabledForSession: boolean;

  constructor(options?: {
    apiBaseUrl?: string;
    fetchImpl?: typeof fetch;
    clientId?: string;
    timeoutMs?: number;
    /** Does the backend store the owner's choices? Until it says so, it gets settledCopyOf. */
    keepsChoices?: () => Promise<boolean>;
  }) {
    this.apiBaseUrl = (options?.apiBaseUrl ?? '').trim().replace(/\/+$/, '');
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args));
    this.clientId = options?.clientId ?? getOrCreateClientId();
    this.timeoutMs = options?.timeoutMs ?? 12_000;
    this.keepsChoices = options?.keepsChoices ?? (async () => false);
    this.disabledForSession = !this.apiBaseUrl;
  }

  /** False only without a backend. Stays true when the cloud could not be reached this visit. */
  get isConfigured(): boolean {
    return this.apiBaseUrl !== '';
  }

  get isEnabled(): boolean {
    return !this.disabledForSession;
  }

  private async postJson<T>(path: string, payload: unknown): Promise<T | null> {
    if (this.disabledForSession) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (response.status === 503 || response.status === 404) {
        this.disabledForSession = true;
        return null;
      }
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as T;
    } catch {
      this.disabledForSession = true;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async uploadDataUrlPhoto(dataUrl: string): Promise<string | null> {
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return null;

    const presigned = await this.postJson<{
      uploadUrl: string;
      objectKey: string;
    }>('/photos/upload-url', {
      clientId: this.clientId,
      contentType: parsed.contentType,
      contentLength: parsed.bytes.byteLength,
    });
    if (!presigned?.uploadUrl || !presigned?.objectKey) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const uploadRes = await this.fetchImpl(presigned.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': parsed.contentType },
        body: parsed.bytes as unknown as BodyInit,
        signal: controller.signal,
      });
      if (!uploadRes.ok) return null;
      return presigned.objectKey;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async saveStory(complete: KeepsakeStory): Promise<CloudSaveResult> {
    if (this.disabledForSession) return { synced: false };

    const settled = settledCopyOf(complete);
    const mayHaveAll = settled === complete || (await this.keepsChoices().catch(() => false));
    const story = mayHaveAll ? complete : settled;

    let cloudImageKey = story.cloudImageKey;
    let payloadImageUrl = story.imageUrl;

    if (/^data:image\//i.test(story.imageUrl)) {
      if (!cloudImageKey) {
        const uploadedKey = await this.uploadDataUrlPhoto(story.imageUrl);
        if (!uploadedKey) {
          return { synced: false };
        }
        cloudImageKey = uploadedKey;
      }
      // Never send inline base64 data URLs to DynamoDB
      payloadImageUrl = '';
    }

    const response = await this.postJson<{ storyId: string; cloudSyncedAt: string }>(
      '/stories/save',
      {
        clientId: this.clientId,
        story: {
          ...story,
          imageUrl: payloadImageUrl,
          cloudImageKey,
        },
      }
    );

    if (!response?.cloudSyncedAt) {
      return { synced: false };
    }
    return {
      synced: true,
      cloudImageKey,
      cloudSyncedAt: response.cloudSyncedAt,
    };
  }

  async listStories(): Promise<KeepsakeStory[] | null> {
    if (this.disabledForSession) return null;
    const response = await this.postJson<{ stories?: KeepsakeStory[] }>('/stories/list', {
      clientId: this.clientId,
    });
    if (!response || !Array.isArray(response.stories)) {
      return null;
    }
    return response.stories.map(labelKnownDemo);
  }

  async deleteStory(storyId: string): Promise<boolean> {
    if (this.disabledForSession) return false;
    const response = await this.postJson<{ deleted?: boolean }>('/stories/delete', {
      clientId: this.clientId,
      storyId,
    });
    return response?.deleted === true;
  }
}

export function createCloudStorySync(overrides?: {
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  clientId?: string;
  timeoutMs?: number;
}): CloudStorySync {
  const configuredApiBaseUrl =
    overrides?.apiBaseUrl ??
    ((import.meta.env.VITE_KEEPSAKE_API_BASE_URL as string | undefined) || '');
  return new CloudStorySync({
    apiBaseUrl: configuredApiBaseUrl,
    fetchImpl: overrides?.fetchImpl,
    clientId: overrides?.clientId,
    timeoutMs: overrides?.timeoutMs,
    // A backend that answers /ai-service in the expected form is new enough to keep them.
    keepsChoices: async () => (await storyEngine.getAiService()) !== null,
  });
}

export const cloudStorySync: CloudStorySync = createCloudStorySync();
