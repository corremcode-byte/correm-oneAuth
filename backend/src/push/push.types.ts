/**
 * Push gateway contract (B7). A push carries ONLY the challenge id and a
 * generic text (doc 7.5): no user data, no number, no location.
 */
export type PushProviderName = 'fcm' | 'apns';

export interface ApprovalPush {
  challengeId: string;
  /** Epoch ms; the push is useless afterwards (used for TTL / apns-expiration). */
  expiresAt: number;
}

export const PUSH_TITLE = 'OneAuth';
export const PUSH_BODY = 'Approve sign-in request';
/** Android notification channel created by the app (high importance). */
export const ANDROID_APPROVAL_CHANNEL = 'approvals';

/**
 * ok            - accepted by FCM / APNs
 * invalid_token - the token will never work again: clear it from the device
 * retryable     - temporary problem (5xx, 429, network, expired auth)
 * fatal         - configuration / payload problem: retrying will not help
 */
export type PushResult =
  | { kind: 'ok'; providerMessageId?: string }
  | { kind: 'invalid_token'; reason: string }
  | { kind: 'retryable'; reason: string; retryAfterSeconds?: number }
  | { kind: 'fatal'; reason: string };

export interface PushGateway {
  readonly provider: PushProviderName;
  send(token: string, push: ApprovalPush): Promise<PushResult>;
  close?(): Promise<void>;
}

/** Retry-After header: seconds or an HTTP date. */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}
