/**
 * Device-signature message builders. MUST match the backend byte for byte:
 * backend/src/devices/public-key.ts (`registrationMessage`,
 * `signedRequestMessage`) and device-signature.guard.ts (headers, rules).
 * test/api/signing.test.ts cross-checks this with the backend's own
 * `verifyP256Signature`.
 */

export const REGISTRATION_PREFIX = 'ONEAUTH-DEVICE-REGISTRATION-V1';
export const REQUEST_PREFIX = 'ONEAUTH-SIG-V1';

export const SIGNATURE_HEADERS = {
  deviceId: 'X-OneAuth-Device-Id',
  timestamp: 'X-OneAuth-Timestamp',
  nonce: 'X-OneAuth-Nonce',
  signature: 'X-OneAuth-Signature',
} as const;

/** Backend: /^[A-Za-z0-9_-]{16,128}$/ */
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
/** Backend: Unix SECONDS, /^\d{9,11}$/, within ±60 s. */
export const TIMESTAMP_PATTERN = /^\d{9,11}$/;

/** `ONEAUTH-DEVICE-REGISTRATION-V1\n<nonce>` (UTF-8). */
export function registrationMessage(nonce: string): string {
  return `${REGISTRATION_PREFIX}\n${nonce}`;
}

/**
 * `ONEAUTH-SIG-V1\nMETHOD\npath(+query)\ntimestamp\nnonce` (UTF-8).
 * `path` must equal what the server sees as `req.originalUrl`: the request
 * path INCLUDING the query string, e.g. `/devices/123` or `/x?a=1`.
 */
export function signedRequestMessage(
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
): string {
  return [REQUEST_PREFIX, method.toUpperCase(), path, timestamp, nonce].join(
    '\n',
  );
}

export function unixSeconds(nowMs: number): string {
  return String(Math.floor(nowMs / 1000));
}

// ---------------------------------------------------------------- base64 ----
// Self-contained (no Buffer in Hermes; atob/btoa are Latin-1 only).

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      ALPHABET[(n >> 18) & 63]! +
      ALPHABET[(n >> 12) & 63]! +
      ALPHABET[(n >> 6) & 63]! +
      ALPHABET[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + '==';
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      ALPHABET[(n >> 18) & 63]! +
      ALPHABET[(n >> 12) & 63]! +
      ALPHABET[(n >> 6) & 63]! +
      '=';
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(utf8ToBytes(text));
}

/** 24 random bytes -> 32 base64url chars (fits the backend nonce pattern). */
export function newRequestNonce(randomBytes: (n: number) => Uint8Array): string {
  return bytesToBase64Url(randomBytes(24));
}

/**
 * Something that can sign a base64 message with the DEVICE key (native module
 * in the app, node crypto in tests / smoke script).
 */
export interface MessageSigner {
  sign(base64Message: string, promptText: string): Promise<string>;
}

/** Builds the four X-OneAuth-* headers for a device-signed request. */
export async function buildSignatureHeaders(args: {
  deviceId: string;
  method: string;
  path: string;
  nowMs: number;
  randomBytes: (n: number) => Uint8Array;
  signer: MessageSigner;
  promptText: string;
}): Promise<Record<string, string>> {
  const timestamp = unixSeconds(args.nowMs);
  const nonce = newRequestNonce(args.randomBytes);
  const message = signedRequestMessage(
    args.method,
    args.path,
    timestamp,
    nonce,
  );
  const signature = await args.signer.sign(
    utf8ToBase64(message),
    args.promptText,
  );
  return {
    [SIGNATURE_HEADERS.deviceId]: args.deviceId,
    [SIGNATURE_HEADERS.timestamp]: timestamp,
    [SIGNATURE_HEADERS.nonce]: nonce,
    [SIGNATURE_HEADERS.signature]: signature,
  };
}

// ------------------------------------------------------ push approvals ----

export const CHALLENGE_PREFIX = 'ONEAUTH-CHALLENGE-V1';

export type ChallengeDecision = 'approve' | 'deny' | 'not_me';

/**
 * Body signature of POST /challenges/:id/response (Phase 4). MUST match
 * backend/src/challenges/challenge.types.ts `challengeResponseMessage`:
 * `ONEAUTH-CHALLENGE-V1\nid\ndecision\nnumber\ntimestamp\nnonce`, where
 * `number` is the typed two digits for approve and '' for deny / not_me.
 * One signature (= one biometric prompt) covers the whole answer.
 */
export function challengeResponseMessage(
  challengeId: string,
  decision: ChallengeDecision,
  number: string,
  timestamp: string,
  nonce: string,
): string {
  return [
    CHALLENGE_PREFIX,
    challengeId,
    decision,
    decision === 'approve' ? number : '',
    timestamp,
    nonce,
  ].join('\n');
}
