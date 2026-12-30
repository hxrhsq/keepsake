/**
 * Optional cloud persistence for Keepsake.
 *
 * - Stories are stored in DynamoDB (partition key `clientId`, sort key `storyId`).
 * - Object photos are uploaded by the browser directly to a private S3 bucket
 *   through short-lived presigned PUT URLs; reads use short-lived presigned GET URLs.
 *
 * Both are only active when STORIES_TABLE_NAME / PHOTOS_BUCKET_NAME are set
 * (see template.yaml, EnableCloudPersistence=true). AWS SDK v3 modules are
 * statically imported so esbuild bundles the exact lockfile versions into
 * dist/handler.mjs (no reliance on Lambda runtime SDK minor versions).
 *
 * S3 client sets `requestChecksumCalculation: 'WHEN_REQUIRED'` so presigned PUT
 * URLs do not embed an empty-body CRC32 query parameter that breaks uploads on
 * S3-compatible test stacks or strict clients.
 *
 * NOTE: `clientId` is an anonymous, browser-generated identifier — not
 * authentication. It scopes data per device; it does not protect it from
 * someone who learns the identifier. DynamoDB items carry an `expiresAt` TTL
 * attribute (default 180 days, refreshed on save) so anonymous data is bounded.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface StoredStoryItem {
  clientId: string;
  storyId: string;
  story: Record<string, unknown>;
  updatedAt: string;
  /** Epoch seconds for DynamoDB TTL attribute `expiresAt`. */
  expiresAt?: number;
}

export interface StoryStore {
  putStory(item: StoredStoryItem): Promise<void>;
  listStories(clientId: string): Promise<StoredStoryItem[]>;
  deleteStory(clientId: string, storyId: string): Promise<void>;
  /** Optional lookup used to clean up S3 photo orphans on overwrite/delete. */
  getStory?(clientId: string, storyId: string): Promise<StoredStoryItem | null>;
}

export interface PhotoStore {
  createUploadUrl(
    clientId: string,
    contentType: string,
    contentLength: number
  ): Promise<{ uploadUrl: string; objectKey: string; expiresInSeconds: number }>;
  createReadUrl(objectKey: string): Promise<string>;
  /** Optional object deletion used to clean up replaced or deleted story photos. */
  deleteObject?(objectKey: string): Promise<void>;
}

export interface CloudStorage {
  stories: StoryStore;
  photos: PhotoStore;
}

export const ALLOWED_PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const DEFAULT_STORY_RETENTION_DAYS = 180;
const MAX_QUERY_PAGES = 50;
const UPLOAD_URL_TTL_SECONDS = 300;
const READ_URL_TTL_SECONDS = 3600;

function randomId(): string {
  return globalThis.crypto.randomUUID();
}

function resolveRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.STORY_RETENTION_DAYS);
  if (Number.isFinite(raw) && raw >= 7 && raw <= 3650) return Math.floor(raw);
  return DEFAULT_STORY_RETENTION_DAYS;
}

interface DocumentClientLike {
  send(command: unknown): Promise<{
    Items?: Array<Record<string, unknown>>;
    Item?: Record<string, unknown>;
    LastEvaluatedKey?: Record<string, unknown>;
  }>;
}

interface S3ClientLike {
  send(command: unknown): Promise<unknown>;
}

export class DynamoStoryStore implements StoryStore {
  private readonly tableName: string;
  private readonly retentionDays: number;
  private readonly docClient: DocumentClientLike;

  constructor(
    tableName: string,
    region: string,
    options?: { documentClient?: DocumentClientLike; retentionDays?: number }
  ) {
    this.tableName = tableName;
    this.retentionDays = options?.retentionDays ?? resolveRetentionDays();
    this.docClient =
      options?.documentClient ??
      (DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
        marshallOptions: { removeUndefinedValues: true },
      }) as unknown as DocumentClientLike);
  }

  async putStory(item: StoredStoryItem): Promise<void> {
    const expiresAt =
      item.expiresAt ??
      Math.floor(Date.now() / 1000) + this.retentionDays * 24 * 60 * 60;
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...item, expiresAt },
      })
    );
  }

  async getStory(clientId: string, storyId: string): Promise<StoredStoryItem | null> {
    const result = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { clientId, storyId },
        ConsistentRead: true,
      })
    );
    return result.Item ? (result.Item as unknown as StoredStoryItem) : null;
  }

  async listStories(clientId: string): Promise<StoredStoryItem[]> {
    const items: StoredStoryItem[] = [];
    let lastEvaluatedKey: Record<string, unknown> | undefined;
    let pages = 0;

    do {
      const result = await this.docClient.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'clientId = :c',
          ExpressionAttributeValues: { ':c': clientId },
          ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
        })
      );
      items.push(...((result.Items ?? []) as unknown as StoredStoryItem[]));
      lastEvaluatedKey =
        result.LastEvaluatedKey && Object.keys(result.LastEvaluatedKey).length > 0
          ? result.LastEvaluatedKey
          : undefined;
      pages += 1;
    } while (lastEvaluatedKey && pages < MAX_QUERY_PAGES);

    return items;
  }

  async deleteStory(clientId: string, storyId: string): Promise<void> {
    await this.docClient.send(
      new DeleteCommand({ TableName: this.tableName, Key: { clientId, storyId } })
    );
  }
}

export class S3PhotoStore implements PhotoStore {
  private readonly bucket: string;
  private readonly client: S3ClientLike;
  private readonly presign: typeof getSignedUrl;

  constructor(
    bucket: string,
    region: string,
    options?: { client?: S3ClientLike; presign?: typeof getSignedUrl }
  ) {
    this.bucket = bucket;
    this.client =
      options?.client ??
      new S3Client({
        region,
        // Do not attach a default empty-body CRC32 checksum to presigned PUT URLs.
        requestChecksumCalculation: 'WHEN_REQUIRED',
      });
    this.presign = options?.presign ?? getSignedUrl;
  }

  async createUploadUrl(clientId: string, contentType: string, contentLength: number) {
    const ext = ALLOWED_PHOTO_TYPES[contentType];
    const objectKey = `photos/${clientId}/${randomId()}.${ext}`;
    const uploadUrl = await this.presign(
      this.client as never,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
        ContentType: contentType,
        ContentLength: contentLength,
      }),
      { expiresIn: UPLOAD_URL_TTL_SECONDS }
    );
    return { uploadUrl, objectKey, expiresInSeconds: UPLOAD_URL_TTL_SECONDS };
  }

  async createReadUrl(objectKey: string): Promise<string> {
    return this.presign(
      this.client as never,
      new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }),
      { expiresIn: READ_URL_TTL_SECONDS }
    );
  }

  async deleteObject(objectKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: objectKey })
    );
  }
}

/** Returns configured cloud storage, or null when persistence is not enabled. */
export function createCloudStorageFromEnv(env: NodeJS.ProcessEnv = process.env): CloudStorage | null {
  const table = env.STORIES_TABLE_NAME?.trim();
  const bucket = env.PHOTOS_BUCKET_NAME?.trim();
  if (!table || !bucket) return null;
  const region = env.AWS_REGION || 'us-east-1';
  return {
    stories: new DynamoStoryStore(table, region),
    photos: new S3PhotoStore(bucket, region),
  };
}
