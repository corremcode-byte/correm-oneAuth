import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import {
  type ChallengeDecision,
  challengeResponseMessage,
} from '../challenges/challenge.types.js';
import { randomToken, sha256 } from '../common/crypto.js';
import { uuidv7 } from '../common/uuid.js';
import { signedRequestMessage } from '../devices/public-key.js';

/**
 * DEVELOPMENT ONLY: a "phone" made of a software P-256 key so a developer can
 * approve web admin sign-ins (and re-approvals) without a real phone
 * (`npm run dev:approve`). It talks to the running API over HTTP exactly
 * like the app (signed refresh, body-signed challenge answer), so every
 * server check still runs. Refuses anything but NODE_ENV=development.
 */

export const DEV_DEVICE_NAME = 'Dev software key (dev-approve)';

export class DevApproveError extends Error {}

export function assertDevelopment(nodeEnv: string | undefined): void {
  if (nodeEnv !== 'development') {
    throw new DevApproveError(
      `dev-approve only runs with NODE_ENV=development (current: ${nodeEnv ?? 'unset'}). It is refused in test and production.`,
    );
  }
}

export interface DevDeviceState {
  email: string;
  userId: string;
  deviceId: string;
  /** PKCS#8 PEM of the software key (never leaves the dev machine). */
  privateKeyPem: string;
  /** Current refresh token of the dev device (rotates on every use). */
  refreshToken: string;
  apiBaseUrl: string;
}

export function newSoftwareKey(): { privateKeyPem: string; spki: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  return {
    privateKeyPem: privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

function signWith(privateKeyPem: string, message: Buffer): string {
  return sign('sha256', message, {
    key: createPrivateKey(privateKeyPem),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
}

/** Headers of a device-signed request (DeviceSignatureGuard). */
export function signedRequestHeaders(
  state: Pick<DevDeviceState, 'deviceId' | 'privateKeyPem'>,
  method: string,
  path: string,
  now = Date.now(),
): Record<string, string> {
  const timestamp = String(Math.floor(now / 1000));
  const nonce = randomBytes(16).toString('base64url');
  return {
    'X-OneAuth-Device-Id': state.deviceId,
    'X-OneAuth-Timestamp': timestamp,
    'X-OneAuth-Nonce': nonce,
    'X-OneAuth-Signature': signWith(
      state.privateKeyPem,
      signedRequestMessage(method, path, timestamp, nonce),
    ),
  };
}

/** Headers + body of POST /challenges/:id/response (one body signature). */
export function challengeAnswer(
  state: Pick<DevDeviceState, 'deviceId' | 'privateKeyPem'>,
  challengeId: string,
  decision: ChallengeDecision,
  number: string,
  now = Date.now(),
): { headers: Record<string, string>; body: Record<string, string> } {
  const timestamp = String(Math.floor(now / 1000));
  const nonce = randomBytes(16).toString('base64url');
  const signed = decision === 'approve' ? number : '';
  return {
    headers: {
      'X-OneAuth-Device-Id': state.deviceId,
      'X-OneAuth-Timestamp': timestamp,
      'X-OneAuth-Nonce': nonce,
    },
    body: {
      decision,
      ...(decision === 'approve' ? { number } : {}),
      signature: signWith(
        state.privateKeyPem,
        challengeResponseMessage(
          challengeId,
          decision,
          signed,
          timestamp,
          nonce,
        ),
      ),
    },
  };
}

/** Rows the enroll step writes (device + first refresh token). */
export function enrollmentRows(input: {
  userId: string;
  spki: string;
  now?: number;
}): {
  device: Record<string, unknown>;
  refreshToken: string;
  refresh: Record<string, unknown>;
} {
  const now = input.now ?? Date.now();
  const deviceId = uuidv7(now);
  const refreshToken = randomToken(32);
  return {
    device: {
      id: deviceId,
      userId: input.userId,
      platform: 'android',
      model: 'Software key',
      osVersion: 'dev',
      appVersion: 'dev-approve',
      displayName: DEV_DEVICE_NAME,
      publicKey: input.spki,
      keyHardwareLevel: 'software',
      lastSeenAt: new Date(now),
    },
    refreshToken,
    refresh: {
      tokenHash: sha256(refreshToken),
      familyId: uuidv7(now),
      userId: input.userId,
      deviceId,
      expiresAt: new Date(now + 30 * 86_400_000),
      absoluteExpiresAt: new Date(now + 180 * 86_400_000),
    },
  };
}

export interface PendingChallenge {
  id: string;
  type: string;
  requestingApplication: string;
  createdAt: string;
  expiresIn: number;
  context: { browser: string; ip: string | null };
}

/** The newest request still waiting (or the one with the given id). */
export function pickChallenge(
  list: PendingChallenge[],
  id?: string,
): PendingChallenge {
  const candidates = id ? list.filter((c) => c.id === id) : list;
  const newest = [...candidates].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  )[0];
  if (!newest) {
    throw new DevApproveError(
      id
        ? `No pending request with id ${id}.`
        : 'No pending request. Sign in on the admin console first (or start a re-approval).',
    );
  }
  return newest;
}

export function parseArgs(argv: string[]): {
  command: string;
  options: Record<string, string | true>;
} {
  const [command = 'help', ...rest] = argv;
  const options: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      options[key] = next;
      i += 1;
    } else {
      options[key] = true;
    }
  }
  return { command, options };
}

export function decisionFrom(
  options: Record<string, string | true>,
): ChallengeDecision {
  if (options['not-me']) return 'not_me';
  if (options.deny) return 'deny';
  return 'approve';
}

export function validNumber(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{2}$/.test(value.trim())) {
    throw new DevApproveError(
      'The number must be the 2 digits shown in the browser.',
    );
  }
  return value.trim();
}
