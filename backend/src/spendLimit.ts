/**
 * A daily limit on what the whole site may spend on AI, shared by all Lambda instances.
 *
 * Before a call, the most it can cost is added to the day's total, and only if the total
 * stays within the limit. Afterwards that amount is corrected to the real cost. Anything
 * that goes wrong leaves the higher amount, or stops the call, so the total can be too
 * high but not too low.
 *
 * One address may use only a part of the day's money. It is stored as a keyed hash that
 * changes every day; see "Daily limit" in docs/AWS_DEPLOYMENT.md.
 */
import { createHmac } from 'node:crypto';
import { ModelProviderError, type ModelFailureReason } from './modelProviderError';
import { loadModule } from './storage';

export interface TokenCount {
  input: number;
  /** Thinking included. */
  output: number;
}

/** US dollars per million tokens, which is also millionths of a dollar per token. */
export interface TokenPrices {
  input: number;
  output: number;
}

export interface SpendStore {
  /**
   * Adds millionths of a dollar to a total in one atomic step. With a limit, it adds
   * nothing and returns false when the total would go over it.
   */
  add(
    id: string,
    amount: number,
    options: { limit?: number; expiresAt: number }
  ): Promise<boolean>;
}

export interface Booking {
  /** Replaces the reserved amount by the real one. Never throws. */
  correct(actual: TokenCount): Promise<void>;
}

export interface CallBudget {
  /** Throws, and nothing may be sent, when there is no money left or no way to know. */
  reserve(most: TokenCount): Promise<Booking>;
}

const MICRO = 1_000_000;
const DAY_SECONDS = 24 * 60 * 60;
/** So that one address cannot use up the AI for everyone. */
export const VISITOR_SHARE = 0.2;
/** Includes loading the AWS SDK on a cold start. */
const COUNTER_TIMEOUT_MS = 3_000;
const CORRECTION_TIMEOUT_MS = 1_000;

const pacificDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The date in Pacific time, where Google's daily quotas also reset at midnight. */
export function spendingDay(now: Date): string {
  return pacificDate.format(now);
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Counter timed out')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function createCallBudget(options: {
  store: SpendStore;
  dailyLimitUsd: number;
  prices: TokenPrices;
  /** The visitor's address, and the secret that keeps its hash from being looked up. */
  visitor: { address: string; secret: string };
  now?: () => Date;
}): CallBudget {
  const { store, prices, visitor, now = () => new Date() } = options;
  const dailyLimit = Math.floor(options.dailyLimitUsd * MICRO);
  const costOf = (tokens: TokenCount) =>
    Math.ceil(tokens.input * prices.input + tokens.output * prices.output);

  return {
    async reserve(most) {
      const at = now();
      const day = spendingDay(at);
      const seconds = Math.floor(at.getTime() / 1000);
      const hash = createHmac('sha256', visitor.secret)
        .update(`visitor|${day}|${visitor.address}`)
        .digest('hex')
        .slice(0, 32);
      const reserved = costOf(most);
      const totals: Array<{ id: string; limit: number; expiresAt: number; full: ModelFailureReason }> = [
        {
          id: `visitor#${day}#${hash}`,
          limit: Math.floor(dailyLimit * VISITOR_SHARE),
          expiresAt: seconds + 2 * DAY_SECONDS,
          full: 'visitor_limit_reached',
        },
        {
          id: `day#${day}`,
          limit: dailyLimit,
          expiresAt: seconds + 30 * DAY_SECONDS,
          full: 'daily_limit_reached',
        },
      ];

      for (const { id, limit, expiresAt, full } of totals) {
        const hasRoom = await within(
          store.add(id, reserved, { limit, expiresAt }),
          COUNTER_TIMEOUT_MS
        ).catch(() => {
          throw new ModelProviderError('limit_unavailable');
        });
        if (!hasRoom) throw new ModelProviderError(full);
      }

      return {
        async correct(actual) {
          const difference = costOf(actual) - reserved;
          if (difference === 0) return;
          const corrections = totals.map(({ id, expiresAt }) =>
            store.add(id, difference, { expiresAt })
          );
          await within(Promise.allSettled(corrections), CORRECTION_TIMEOUT_MS).catch(() => {});
        },
      };
    },
  };
}

/** For local development and tests. Counts in this process only. */
export function createMemorySpendStore(): SpendStore & { totals: Map<string, number> } {
  const totals = new Map<string, number>();
  return {
    totals,
    async add(id, amount, { limit }) {
      const next = (totals.get(id) ?? 0) + amount;
      if (limit !== undefined && next > limit) return false;
      totals.set(id, next);
      return true;
    },
  };
}

interface UpdateInput {
  TableName: string;
  Key: { id: string };
  UpdateExpression: string;
  ConditionExpression?: string;
  ExpressionAttributeValues: Record<string, number>;
}

type SendUpdate = (input: UpdateInput) => Promise<unknown>;

function createDynamoUpdate(region: string): SendUpdate {
  let client: Promise<SendUpdate> | undefined;
  const connect = async (): Promise<SendUpdate> => {
    const ddb = await loadModule<{
      DynamoDBClient: new (cfg: { region: string; maxAttempts: number }) => unknown;
    }>('@aws-sdk/client-dynamodb');
    const lib = await loadModule<{
      DynamoDBDocumentClient: { from: (c: unknown) => { send: (cmd: unknown) => Promise<unknown> } };
      UpdateCommand: new (input: UpdateInput) => unknown;
    }>('@aws-sdk/lib-dynamodb');
    // No automatic retries: a correction applied twice would make the total too low.
    const documents = lib.DynamoDBDocumentClient.from(
      new ddb.DynamoDBClient({ region, maxAttempts: 1 })
    );
    return (input) => documents.send(new lib.UpdateCommand(input));
  };
  return async (input) => {
    client ??= connect().catch((err) => {
      client = undefined;
      throw err;
    });
    return (await client)(input);
  };
}

export class DynamoSpendStore implements SpendStore {
  private readonly tableName: string;
  private readonly update: SendUpdate;

  constructor(tableName: string, region: string, update?: SendUpdate) {
    this.tableName = tableName;
    this.update = update ?? createDynamoUpdate(region);
  }

  async add(
    id: string,
    amount: number,
    { limit, expiresAt }: { limit?: number; expiresAt: number }
  ): Promise<boolean> {
    if (limit !== undefined && amount > limit) return false;
    try {
      await this.update({
        TableName: this.tableName,
        Key: { id },
        UpdateExpression: 'SET expiresAt = if_not_exists(expiresAt, :expiresAt) ADD spent :amount',
        ExpressionAttributeValues: {
          ':expiresAt': expiresAt,
          ':amount': amount,
          ...(limit === undefined ? {} : { ':room': limit - amount }),
        },
        ...(limit === undefined
          ? {}
          : { ConditionExpression: 'attribute_not_exists(spent) OR spent <= :room' }),
      });
      return true;
    } catch (err) {
      if (err instanceof Error && err.name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  }
}

export function createSpendStoreFromEnv(
  env: Record<string, string | undefined>
): SpendStore | undefined {
  const tableName = env.AI_BUDGET_TABLE_NAME?.trim();
  return tableName ? new DynamoSpendStore(tableName, env.AWS_REGION || 'us-east-1') : undefined;
}
