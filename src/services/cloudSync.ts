import type { KeepsakeStory } from '../types/keepsake';

const CLIENT_ID_STORAGE_KEY = 'keepsake.client_id.v1';

export type CloudSyncErrorKind = 'none' | 'transient' | 'disabled';

/**
 * Returns a persistent anonymous per-browser identifier used to scope optional
 * DynamoDB/S3 persistence. This is NOT user authentication; cloud storage here
 * acts as a per-browser backup, not cross-device sync (Cognito needed for that).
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

/** Cheap deterministic signature of an inline data URL to detect photo replacement. */
export function imageDataSignature(dataUrl: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dataUrl.length; i++) {
    hash ^= dataUrl.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${dataUrl.length.toString(16)}-${(hash >>> 0).toString(16)}`;
}

function timeMs(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isStrictlyNewer(a?: string, b?: string): boolean {
  const ta = timeMs(a);
  const tb = timeMs(b);
  if (ta !== tb) return ta > tb;
  if (ta === 0) return String(a || '') > String(b || '');
  return false;
}

export interface StoryMergeResult {
  stories: KeepsakeStory[];
  toUpload: KeepsakeStory[];
  toRedeleteIds: string[];
}

/**
 * Pure last-write-wins merge for startup cloud sync:
 * - `updatedAt` decides content winner (remote newer -> remote; local newer -> local & queued to push).
 * - Tombstones suppress resurrection of remotely-still-present stale deletions and queue remote re-delete.
 * - A matching `cloudImageKey` always refreshes the short-lived presigned `imageUrl` from remote.
 */
export function mergeRemoteStories(
  localStories: KeepsakeStory[],
  remoteStories: KeepsakeStory[],
  tombstones: Record<string, string>
): StoryMergeResult {
  const localById = new Map<string, KeepsakeStory>();
  for (const s of localStories) {
    if (s && typeof s.id === 'string' && s.id) localById.set(s.id, s);
  }
  const remoteById = new Map<string, KeepsakeStory>();
  for (const s of remoteStories) {
    if (s && typeof s.id === 'string' && s.id) remoteById.set(s.id, s);
  }

  const blockedIds = new Set<string>();
  const toRedeleteIds: string[] = [];
  const validTombstones = Object.entries(tombstones).filter(
    ([id, iso]) => id && timeMs(iso) > 0
  );

  for (const [id, deletedAtIso] of validTombstones) {
    const remote = remoteById.get(id);
    if (remote) {
      if (!isStrictlyNewer(remote.updatedAt, deletedAtIso)) {
        blockedIds.add(id);
        toRedeleteIds.push(id);
      } else {
        // Re-created after deletion: tombstone is obsolete, allow remote version.
      }
    }
    const local = localById.get(id);
    if (local && !isStrictlyNewer(local.updatedAt, deletedAtIso)) {
      localById.delete(id);
    }
  }

  const merged = new Map<string, KeepsakeStory>();
  const toUpload: KeepsakeStory[] = [];

  const allIds = new Set<string>([...localById.keys(), ...remoteById.keys()]);
  for (const id of allIds) {
    const local = localById.get(id);
    const remote = remoteById.get(id);
    if (blockedIds.has(id)) continue;

    if (remote && !local) {
      merged.set(id, remote);
    } else if (local && !remote) {
      merged.set(id, local);
    } else if (local && remote) {
      if (isStrictlyNewer(remote.updatedAt, local.updatedAt)) {
        const signature =
          remote.cloudImageDataSignature ??
          (remote.cloudImageKey && remote.cloudImageKey === local.cloudImageKey
            ? local.cloudImageDataSignature
            : undefined);
        merged.set(id, {
          ...remote,
          ...(signature ? { cloudImageDataSignature: signature } : {}),
        });
      } else {
        const canRefreshUrl =
          Boolean(remote.cloudImageKey) &&
          remote.cloudImageKey === local.cloudImageKey &&
          Boolean(remote.imageUrl) &&
          !/^data:/.test(remote.imageUrl) &&
          remote.imageUrl !== local.imageUrl;
        const winner = canRefreshUrl ? { ...local, imageUrl: remote.imageUrl } : local;
        merged.set(id, winner);
        if (isStrictlyNewer(local.updatedAt, remote.updatedAt)) {
          toUpload.push(winner);
        }
      }
    }
  }

  const stories = Array.from(merged.values()).sort((a, b) => {
    const diff = timeMs(b.updatedAt) - timeMs(a.updatedAt);
    if (diff !== 0) return diff;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });

  return { stories, toUpload: toUpload.slice(0, 5), toRedeleteIds };
}

export interface CloudSaveResult {
  synced: boolean;
  cloudImageKey?: string;
  cloudImageDataSignature?: string;
  cloudSyncedAt?: string;
}

/**
 * Optional S3 + DynamoDB backup client (per-browser backup, not cross-device sync).
 * - Local storage remains the primary store.
 * - Only 503 (cloud disabled), 404, 401 or 403 disable sync for the session.
 * - Transient network failures/timeouts NEVER disable the session; they set
 *   lastErrorKind='transient' and are retried with exponential backoff.
 */
export class CloudStorySync {
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clientId: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private disabledForSession: boolean;
  private lastErrorState: CloudSyncErrorKind = 'none';

  constructor(options?: {
    apiBaseUrl?: string;
    fetchImpl?: typeof fetch;
    clientId?: string;
    timeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
  }) {
    this.apiBaseUrl = (options?.apiBaseUrl ?? '').trim().replace(/\/+$/, '');
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args));
    this.clientId = options?.clientId ?? getOrCreateClientId();
    this.timeoutMs = options?.timeoutMs ?? 12_000;
    this.maxRetries = Math.max(0, Math.floor(options?.maxRetries ?? 2));
    this.retryBaseDelayMs = Math.max(0, options?.retryBaseDelayMs ?? 600);
    this.disabledForSession = !this.apiBaseUrl;
  }

  get isEnabled(): boolean {
    return !this.disabledForSession;
  }

  get lastErrorKind(): CloudSyncErrorKind {
    return this.lastErrorState;
  }

  private shouldRetry(): boolean {
    return !this.disabledForSession && this.lastErrorState === 'transient';
  }

  private async withRetries<T>(
    operation: () => Promise<T>,
    isOk: (value: T) => boolean
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const result = await operation();
      if (isOk(result) || attempt >= this.maxRetries || !this.shouldRetry()) {
        return result;
      }
      const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt);
      if (delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  private async postJsonOnce<T>(path: string, payload: unknown): Promise<T | null> {
    if (this.disabledForSession) {
      this.lastErrorState = 'disabled';
      return null;
    }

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

      if (
        response.status === 503 ||
        response.status === 404 ||
        response.status === 401 ||
        response.status === 403
      ) {
        this.disabledForSession = true;
        this.lastErrorState = 'disabled';
        return null;
      }
      if (!response.ok) {
        this.lastErrorState = 'transient';
        return null;
      }
      const data = (await response.json()) as T;
      this.lastErrorState = 'none';
      return data;
    } catch {
      // Offline / network blip / timeout: transient, keep session enabled.
      this.lastErrorState = 'transient';
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async uploadDataUrlPhoto(dataUrl: string): Promise<string | null> {
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return null;

    const presigned = await this.postJsonOnce<{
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
      if (!uploadRes.ok) {
        if (this.lastErrorState !== 'disabled') this.lastErrorState = 'transient';
        return null;
      }
      return presigned.objectKey;
    } catch {
      if (this.lastErrorState !== 'disabled') this.lastErrorState = 'transient';
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async saveStoryOnce(story: KeepsakeStory): Promise<CloudSaveResult> {
    if (this.disabledForSession) {
      this.lastErrorState = 'disabled';
      return { synced: false };
    }

    let cloudImageKey = story.cloudImageKey;
    let cloudImageDataSignature = story.cloudImageDataSignature;
    let payloadImageUrl = story.imageUrl;

    if (/^data:image\//i.test(story.imageUrl)) {
      const signature = imageDataSignature(story.imageUrl);
      // Re-upload whenever there is no cloud key OR the inline photo changed.
      if (!cloudImageKey || cloudImageDataSignature !== signature) {
        const uploadedKey = await this.uploadDataUrlPhoto(story.imageUrl);
        if (!uploadedKey || this.disabledForSession) {
          return { synced: false };
        }
        cloudImageKey = uploadedKey;
      }
      cloudImageDataSignature = signature;
      // Never send inline base64 data URLs to DynamoDB
      payloadImageUrl = '';
    } else {
      // Switched back to a bundled/local photo: detach old cloudImageKey so the
      // backend cleans up the replaced S3 object instead of resurrecting it on list.
      cloudImageKey = undefined;
      cloudImageDataSignature = undefined;
    }

    const response = await this.postJsonOnce<{ storyId: string; cloudSyncedAt: string }>(
      '/stories/save',
      {
        clientId: this.clientId,
        story: {
          ...story,
          imageUrl: payloadImageUrl,
          cloudImageKey,
          cloudImageDataSignature,
        },
      }
    );

    if (!response?.cloudSyncedAt) {
      return { synced: false };
    }
    this.lastErrorState = 'none';
    return {
      synced: true,
      ...(cloudImageKey ? { cloudImageKey } : {}),
      ...(cloudImageDataSignature ? { cloudImageDataSignature } : {}),
      cloudSyncedAt: response.cloudSyncedAt,
    };
  }

  async saveStory(story: KeepsakeStory): Promise<CloudSaveResult> {
    return this.withRetries(
      () => this.saveStoryOnce(story),
      (r) => r.synced
    );
  }

  private async listStoriesOnce(): Promise<KeepsakeStory[] | null> {
    if (this.disabledForSession) {
      this.lastErrorState = 'disabled';
      return null;
    }
    const response = await this.postJsonOnce<{ stories?: KeepsakeStory[] }>('/stories/list', {
      clientId: this.clientId,
    });
    if (!response || !Array.isArray(response.stories)) {
      if (!this.disabledForSession) this.lastErrorState = 'transient';
      return null;
    }
    return response.stories;
  }

  async listStories(): Promise<KeepsakeStory[] | null> {
    return this.withRetries(
      () => this.listStoriesOnce(),
      (r) => r !== null
    );
  }

  async deleteStory(storyId: string, cloudImageKey?: string): Promise<boolean> {
    const result = await this.withRetries(
      () =>
        this.postJsonOnce<{ deleted?: boolean }>('/stories/delete', {
          clientId: this.clientId,
          storyId,
          ...(cloudImageKey ? { cloudImageKey } : {}),
        }),
      (r) => r?.deleted === true
    );
    return result?.deleted === true;
  }
}

export function createCloudStorySync(overrides?: {
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  clientId?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}): CloudStorySync {
  const configuredApiBaseUrl =
    overrides?.apiBaseUrl ??
    ((import.meta.env.VITE_KEEPSAKE_API_BASE_URL as string | undefined) || '');
  return new CloudStorySync({
    apiBaseUrl: configuredApiBaseUrl,
    fetchImpl: overrides?.fetchImpl,
    clientId: overrides?.clientId,
    timeoutMs: overrides?.timeoutMs,
    maxRetries: overrides?.maxRetries,
    retryBaseDelayMs: overrides?.retryBaseDelayMs,
  });
}

export const cloudStorySync: CloudStorySync = createCloudStorySync();
