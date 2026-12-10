import { importPKCS8, SignJWT } from 'jose';
import type { ServiceAccount } from '../push/fcm.gateway.js';
import { playIntegrityRequestHash } from './integrity-messages.js';

/**
 * Google Play Integrity standard/classic verdict decoding (Phase 7, doc 9.5 / [R64]).
 * Verified 2026-12-09:
 * - https://playintegrity.googleapis.com/$discovery/rest?version=v1
 *   POST https://playintegrity.googleapis.com/v1/{packageName}:decodeIntegrityToken
 *   body { integrityToken }, scope https://www.googleapis.com/auth/playintegrity
 *   response { tokenPayloadExternal: { requestDetails, appIntegrity, deviceIntegrity, ... } }
 * - https://developer.android.com/google/play/integrity/verdict
 *   appRecognitionVerdict PLAY_RECOGNIZED; deviceRecognitionVerdict contains
 *   MEETS_DEVICE_INTEGRITY (MEETS_STRONG_INTEGRITY implies it).
 * The token is decrypted by Google; our server only evaluates the verdict.
 */
export const PLAY_INTEGRITY_SCOPE =
  'https://www.googleapis.com/auth/playintegrity';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DEFAULT_BASE_URL = 'https://playintegrity.googleapis.com';
const REQUEST_TIMEOUT_MS = 10_000;
/** Verdicts older than this are refused (replay window). */
export const PLAY_INTEGRITY_MAX_AGE_MS = 5 * 60_000;

export interface PlayIntegrityPayload {
  requestDetails?: {
    requestPackageName?: string;
    requestHash?: string;
    nonce?: string;
    timestampMillis?: string | number;
  };
  appIntegrity?: {
    appRecognitionVerdict?: string;
    packageName?: string;
    certificateSha256Digest?: string[];
    versionCode?: string | number;
  };
  deviceIntegrity?: {
    deviceRecognitionVerdict?: string[];
  };
  accountDetails?: { appLicensingVerdict?: string };
}

export interface PlayVerdictResult {
  ok: boolean;
  reasons: string[];
  deviceVerdicts: string[];
  appVerdict?: string;
}

/** Pure verdict evaluation (unit-tested without network). */
export function evaluatePlayIntegrityVerdict(
  payload: PlayIntegrityPayload,
  expected: {
    packageName: string;
    nonce: string;
    now: number;
    maxAgeMs?: number;
  },
): PlayVerdictResult {
  const reasons: string[] = [];
  const details = payload.requestDetails ?? {};
  if (details.requestPackageName !== expected.packageName)
    reasons.push('request_package_mismatch');
  if (details.requestHash !== playIntegrityRequestHash(expected.nonce))
    reasons.push('request_hash_mismatch');
  const timestamp = Number(details.timestampMillis);
  const maxAge = expected.maxAgeMs ?? PLAY_INTEGRITY_MAX_AGE_MS;
  // Small allowance for clock skew in the future direction.
  if (
    !Number.isFinite(timestamp) ||
    expected.now - timestamp > maxAge ||
    timestamp - expected.now > 60_000
  ) {
    reasons.push('verdict_stale');
  }
  const app = payload.appIntegrity ?? {};
  if (app.packageName !== undefined && app.packageName !== expected.packageName)
    reasons.push('app_package_mismatch');
  if (app.appRecognitionVerdict !== 'PLAY_RECOGNIZED')
    reasons.push('app_not_play_recognized');
  const deviceVerdicts =
    payload.deviceIntegrity?.deviceRecognitionVerdict ?? [];
  if (
    !deviceVerdicts.includes('MEETS_DEVICE_INTEGRITY') &&
    !deviceVerdicts.includes('MEETS_STRONG_INTEGRITY')
  ) {
    reasons.push('device_integrity_not_met');
  }
  return {
    ok: reasons.length === 0,
    reasons,
    deviceVerdicts,
    ...(app.appRecognitionVerdict
      ? { appVerdict: app.appRecognitionVerdict }
      : {}),
  };
}

/** 400 = the token itself is malformed / not ours (a failed check); others are outages. */
export class PlayIntegrityHttpError extends Error {
  constructor(readonly status: number) {
    super(`decodeIntegrityToken failed (${status})`);
  }
  get invalidToken(): boolean {
    return this.status === 400;
  }
}

export interface PlayIntegrityClientOptions {
  packageName: string;
  serviceAccount: ServiceAccount;
  fetch?: typeof fetch;
  baseUrl?: string;
  tokenUri?: string;
  now?: () => number;
}

/** Calls Google's decodeIntegrityToken with a service-account OAuth token. */
export class PlayIntegrityClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly tokenUri: string;
  private readonly now: () => number;
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(private readonly options: PlayIntegrityClientOptions) {
    this.fetchFn = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.tokenUri =
      options.tokenUri ?? options.serviceAccount.token_uri ?? DEFAULT_TOKEN_URI;
    this.now = options.now ?? Date.now;
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt - 60_000 > this.now())
      return this.accessToken.value;
    const sa = this.options.serviceAccount;
    const issuedAt = Math.floor(this.now() / 1000);
    const key = await importPKCS8(sa.private_key, 'RS256');
    const assertion = await new SignJWT({ scope: PLAY_INTEGRITY_SCOPE })
      .setProtectedHeader({
        alg: 'RS256',
        typ: 'JWT',
        ...(sa.private_key_id ? { kid: sa.private_key_id } : {}),
      })
      .setIssuer(sa.client_email)
      .setAudience(this.tokenUri)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 3600)
      .sign(key);
    const res = await this.fetchFn(this.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`oauth token request failed (${res.status})`);
    const body = (await res.json()) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (typeof body.access_token !== 'string')
      throw new Error('oauth token response has no access_token');
    const expiresIn =
      typeof body.expires_in === 'number' ? body.expires_in : 3600;
    this.accessToken = {
      value: body.access_token,
      expiresAt: this.now() + expiresIn * 1000,
    };
    return body.access_token;
  }

  /** Throws on network / HTTP errors (the caller maps them to 'unverified'). */
  async decode(integrityToken: string): Promise<PlayIntegrityPayload> {
    const accessToken = await this.getAccessToken();
    const res = await this.fetchFn(
      `${this.baseUrl}/v1/${encodeURIComponent(this.options.packageName)}:decodeIntegrityToken`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ integrityToken }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (res.status === 401) this.accessToken = null;
    if (!res.ok) throw new PlayIntegrityHttpError(res.status);
    const body = (await res.json()) as {
      tokenPayloadExternal?: PlayIntegrityPayload;
    };
    if (!body.tokenPayloadExternal)
      throw new Error('decodeIntegrityToken response has no payload');
    return body.tokenPayloadExternal;
  }
}
