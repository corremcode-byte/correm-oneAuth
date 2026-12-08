/**
 * Push approval challenges (research doc 4.6 / B4). Live state lives only in
 * Valkey (TTL); the outcome is written to audit_logs. No database table.
 */
export const CHALLENGE_TYPES = [
  'login_admin',
  'device_registration',
  'generic',
] as const;
export type ChallengeType = (typeof CHALLENGE_TYPES)[number];

export const CHALLENGE_DECISIONS = ['approve', 'deny', 'not_me'] as const;
export type ChallengeDecision = (typeof CHALLENGE_DECISIONS)[number];

/**
 * pending   - waiting for an answer
 * approved  - right number + valid signature
 * denied    - "Deny"
 * not_me    - "This wasn't me" (alert + temporary lock)
 * failed    - wrong number too many times (dead)
 * expired   - not answered in time
 * cancelled - requester cancelled / account disabled / not-me on another one
 */
export type ChallengeStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'not_me'
  | 'failed'
  | 'expired'
  | 'cancelled';

/** Default requesting application (doc 4.6 / section 10). */
export const DEFAULT_REQUESTING_APPLICATION = 'oneauth-admin';

export interface ChallengeContext {
  ip: string | null;
  /** Best-effort city from the IP; "Unknown location" when not resolvable. */
  location: string;
  userAgent: string | null;
  /** e.g. "Chrome on Windows" / "OneAuth app on Android (Pixel 9)". */
  browser: string;
}

export interface Challenge {
  id: string;
  userId: string;
  type: ChallengeType;
  requestingApplication: string;
  /** Two digits, 10-99. Shown on the requesting screen, typed on the phone. */
  number: string;
  context: ChallengeContext;
  status: ChallengeStatus;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  maxAttempts: number;
  answeredByDeviceId: string | null;
  answeredAt: number | null;
  /** device_registration only: the registration ticket was handed out. */
  ticketIssued: boolean;
}

/** What the approving phone sees. Never contains the number. */
export interface ChallengeView {
  id: string;
  type: ChallengeType;
  requestingApplication: string;
  status: ChallengeStatus;
  context: { ip: string | null; location: string; browser: string };
  createdAt: string;
  expiresAt: string;
  expiresIn: number;
  remainingAttempts: number;
}

export function effectiveStatus(
  challenge: Pick<Challenge, 'status' | 'expiresAt'>,
  now = Date.now(),
): ChallengeStatus {
  if (challenge.status === 'pending' && now >= challenge.expiresAt)
    return 'expired';
  return challenge.status;
}

export function toView(challenge: Challenge, now = Date.now()): ChallengeView {
  return {
    id: challenge.id,
    type: challenge.type,
    requestingApplication: challenge.requestingApplication,
    status: effectiveStatus(challenge, now),
    context: {
      ip: challenge.context.ip,
      location: challenge.context.location,
      browser: challenge.context.browser,
    },
    createdAt: new Date(challenge.createdAt).toISOString(),
    expiresAt: new Date(challenge.expiresAt).toISOString(),
    expiresIn: Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)),
    remainingAttempts: Math.max(0, challenge.maxAttempts - challenge.attempts),
  };
}

/**
 * Message the phone signs for POST /challenges/:id/response (doc 4.6 / 9.x):
 * challenge id + decision + number + timestamp + nonce. timestamp and nonce
 * are the ones of the device-signed request headers (nonce single use).
 * For deny / not_me the number is an empty string.
 */
export function challengeResponseMessage(
  challengeId: string,
  decision: ChallengeDecision,
  number: string,
  timestamp: string,
  nonce: string,
): Buffer {
  return Buffer.from(
    [
      'ONEAUTH-CHALLENGE-V1',
      challengeId,
      decision,
      number,
      timestamp,
      nonce,
    ].join('\n'),
    'utf8',
  );
}
