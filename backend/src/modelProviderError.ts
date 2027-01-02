export type ModelFailureReason =
  | 'content_blocked'
  | 'truncated'
  | 'empty_answer'
  | 'stopped_early'
  | 'malformed'
  | 'rate_limited'
  | 'quota_used_up'
  | 'daily_limit_reached'
  | 'visitor_limit_reached'
  | 'limit_unavailable'
  | 'provider_unavailable'
  | 'key_or_billing'
  | 'request_rejected'
  | 'timeout'
  | 'network';

/**
 * Why a model call gave no usable answer. Holds only our own reason code and the HTTP
 * status, so it is safe to log: no prompt, answer, provider message, or key.
 */
export class ModelProviderError extends Error {
  readonly reason: ModelFailureReason;
  readonly status?: number;

  constructor(reason: ModelFailureReason, status?: number) {
    super(`Model call failed: ${reason}${status ? ` (${status})` : ''}`);
    this.name = 'ModelProviderError';
    this.reason = reason;
    this.status = status;
  }
}
