/**
 * Optional cloud persistence for Keepsake.
 *
 * - Stories are stored in DynamoDB (partition key `clientId`, sort key `storyId`).
 * - Object photos are uploaded by the browser directly to a private S3 bucket
 *   through short-lived presigned PUT URLs; reads use short-lived presigned GET URLs.
 *
 * Both are only active when STORIES_TABLE_NAME / PHOTOS_BUCKET_NAME are set
 * (see template.yaml, EnableCloudPersistence=true). AWS SDK modules are loaded
 * dynamically so the core AI routes work without them.
 *
 * NOTE: `clientId` is an anonymous, browser-generated identifier — not
 * authentication. It scopes data per device; it does not protect it from
 * someone who learns the identifier.
 */

export interface StoredStoryItem {
  clientId: string;
  storyId: string;
  story: Record<string, unknown>;
  updatedAt: string;
}

export interface StoryStore {
  putStory(item: StoredStoryItem): Promise<void>;
  listStories(clientId: string): Promise<StoredStoryItem[]>;
  deleteStory(clientId: string, storyId: string): Promise<void>;
}

export interface PhotoStore {
  createUploadUrl(
    clientId: string,
    contentType: string,
    contentLength: number
  ): Promise<{ uploadUrl: string; objectKey: string; expiresInSeconds: number }>;
  createReadUrl(objectKey: string): Promise<string>;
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
const UPLOAD_URL_TTL_SECONDS = 300;
const READ_URL_TTL_SECONDS = 3600;

function randomId(): string {
  return globalThis.crypto.randomUUID();
}

export async function loadModule<T>(name: string): Promise<T> {
  return (await import(/* @vite-ignore */ name)) as T;
}

export class DynamoStoryStore implements StoryStore {
  private readonly tableName: string;
  private readonly region: string;
  private docClientPromise: Promise<{
    send: (cmd: unknown) => Promise<{ Items?: Array<Record<string, unknown>> }>;
  }> | null = null;
  private lib: Record<string, new (input: unknown) => unknown> | null = null;

  constructor(tableName: string, region: string) {
    this.tableName = tableName;
    this.region = region;
  }

  private async client() {
    if (!this.docClientPromise) {
      this.docClientPromise = (async () => {
        const ddb = await loadModule<{ DynamoDBClient: new (cfg: { region: string }) => unknown }>(
          '@aws-sdk/client-dynamodb'
        );
        const lib = await loadModule<{
          DynamoDBDocumentClient: { from: (c: unknown, opts?: unknown) => { send: (cmd: unknown) => Promise<{ Items?: Array<Record<string, unknown>> }> } };
          PutCommand: new (input: unknown) => unknown;
          QueryCommand: new (input: unknown) => unknown;
          DeleteCommand: new (input: unknown) => unknown;
        }>('@aws-sdk/lib-dynamodb');
        this.lib = {
          PutCommand: lib.PutCommand,
          QueryCommand: lib.QueryCommand,
          DeleteCommand: lib.DeleteCommand,
        };
        return lib.DynamoDBDocumentClient.from(new ddb.DynamoDBClient({ region: this.region }), {
          marshallOptions: { removeUndefinedValues: true },
        });
      })();
    }
    const client = await this.docClientPromise;
    return { client, lib: this.lib as Record<string, new (input: unknown) => unknown> };
  }

  async putStory(item: StoredStoryItem): Promise<void> {
    const { client, lib } = await this.client();
    await client.send(new lib.PutCommand({ TableName: this.tableName, Item: item }));
  }

  async listStories(clientId: string): Promise<StoredStoryItem[]> {
    const { client, lib } = await this.client();
    const result = await client.send(
      new lib.QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'clientId = :c',
        ExpressionAttributeValues: { ':c': clientId },
        Limit: 200,
      })
    );
    return (result.Items ?? []) as unknown as StoredStoryItem[];
  }

  async deleteStory(clientId: string, storyId: string): Promise<void> {
    const { client, lib } = await this.client();
    await client.send(new lib.DeleteCommand({ TableName: this.tableName, Key: { clientId, storyId } }));
  }
}

export class S3PhotoStore implements PhotoStore {
  private readonly bucket: string;
  private readonly region: string;
  private sdkPromise: Promise<{
    client: unknown;
    PutObjectCommand: new (input: unknown) => unknown;
    GetObjectCommand: new (input: unknown) => unknown;
    getSignedUrl: (client: unknown, cmd: unknown, opts: { expiresIn: number }) => Promise<string>;
  }> | null = null;

  constructor(bucket: string, region: string) {
    this.bucket = bucket;
    this.region = region;
  }

  private sdk() {
    if (!this.sdkPromise) {
      this.sdkPromise = (async () => {
        const s3 = await loadModule<{
          S3Client: new (cfg: { region: string }) => unknown;
          PutObjectCommand: new (input: unknown) => unknown;
          GetObjectCommand: new (input: unknown) => unknown;
        }>('@aws-sdk/client-s3');
        const presigner = await loadModule<{
          getSignedUrl: (client: unknown, cmd: unknown, opts: { expiresIn: number }) => Promise<string>;
        }>('@aws-sdk/s3-request-presigner');
        return {
          client: new s3.S3Client({ region: this.region }),
          PutObjectCommand: s3.PutObjectCommand,
          GetObjectCommand: s3.GetObjectCommand,
          getSignedUrl: presigner.getSignedUrl,
        };
      })();
    }
    return this.sdkPromise;
  }

  async createUploadUrl(clientId: string, contentType: string, contentLength: number) {
    const ext = ALLOWED_PHOTO_TYPES[contentType];
    const objectKey = `photos/${clientId}/${randomId()}.${ext}`;
    const sdk = await this.sdk();
    const uploadUrl = await sdk.getSignedUrl(
      sdk.client,
      new sdk.PutObjectCommand({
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
    const sdk = await this.sdk();
    return sdk.getSignedUrl(sdk.client, new sdk.GetObjectCommand({ Bucket: this.bucket, Key: objectKey }), {
      expiresIn: READ_URL_TTL_SECONDS,
    });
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
