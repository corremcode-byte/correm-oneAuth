import { readFileSync } from 'node:fs';
import { importPKCS8, SignJWT } from 'jose';
import { z } from 'zod';
import {
  ANDROID_APPROVAL_CHANNEL,
  type ApprovalPush,
  parseRetryAfter,
  PUSH_BODY,
  PUSH_TITLE,
  type PushGateway,
  type PushResult,
} from './push.types.js';

/**
 * FCM HTTP v1 (verified against firebase.google.com docs, Phase 4):
 * - POST https://fcm.googleapis.com/v1/projects/{project}/messages:send
 * - OAuth2 bearer token, scope https://www.googleapis.com/auth/firebase.messaging,
 *   obtained with a service-account RS256 JWT (jwt-bearer grant, exp <= 1 h)
 * - android.priority HIGH, android.ttl "<seconds>s", data values are strings
 * - UNREGISTERED (404) = token no longer valid -> delete it
 * - 429 / 500 / 503 -> retry with backoff (honour Retry-After)
 */
export const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DEFAULT_FCM_BASE_URL = 'https://fcm.googleapis.com';
const REQUEST_TIMEOUT_MS = 10_000;

export const serviceAccountSchema = z.object({
  type: z.literal('service_account').optional(),
  project_id: z.string().min(1).optional(),
  client_email: z.email(),
  private_key: z.string().includes('PRIVATE KEY'),
  private_key_id: z.string().optional(),
  token_uri: z.url().optional(),
});
export type ServiceAccount = z.output<typeof serviceAccountSchema>;

/** Reads + validates the service-account JSON. Errors never include the key. */
export function loadServiceAccount(path: string): ServiceAccount {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error('FCM service-account file cannot be read');
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('FCM service-account file is not valid JSON');
  }
  const parsed = serviceAccountSchema.safeParse(json);
  if (!parsed.success)
    throw new Error(
      `FCM service-account file is invalid (${parsed.error.issues.map((i) => i.path.join('.')).join(', ')})`,
    );
  return parsed.data;
}

export interface FcmGatewayOptions {
  projectId: string;
  serviceAccount: ServiceAccount;
  fetch?: typeof fetch;
  /** Tests: fake FCM server. */
  baseUrl?: string;
  /** Tests: fake token endpoint (default: service account token_uri). */
  tokenUri?: string;
  now?: () => number;
}

interface FcmErrorBody {
  error?: {
    code?: number;
    status?: string;
    message?: string;
    details?: { '@type'?: string; errorCode?: string }[];
  };
}

/** FCM-specific error code (FcmError detail) or the generic status. */
export function fcmErrorCode(body: unknown): string | undefined {
  const error = (body as FcmErrorBody | null)?.error;
  const detail = error?.details?.find(
    (d) =>
      typeof d?.errorCode === 'string' &&
      (d['@type'] ?? '').endsWith('google.firebase.fcm.v1.FcmError'),
  );
  return detail?.errorCode ?? error?.status;
}

/** Message body: challenge id + generic text only (doc 7.5). */
export function buildFcmMessage(
  token: string,
  push: ApprovalPush,
  now: number,
): unknown {
  const ttlSeconds = Math.max(1, Math.ceil((push.expiresAt - now) / 1000));
  return {
    message: {
      token,
      notification: { title: PUSH_TITLE, body: PUSH_BODY },
      data: { kind: 'approval', challengeId: push.challengeId },
      android: {
        priority: 'HIGH',
        ttl: `${ttlSeconds}s`,
        notification: { channel_id: ANDROID_APPROVAL_CHANNEL },
      },
    },
  };
}

export class FcmGateway implements PushGateway {
  readonly provider = 'fcm' as const;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly tokenUri: string;
  private readonly now: () => number;
  private accessToken: { value: string; expiresAt: number } | null = null;
  private pendingToken: Promise<string> | null = null;

  constructor(private readonly options: FcmGatewayOptions) {
    this.fetchFn = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl ?? DEFAULT_FCM_BASE_URL;
    this.tokenUri =
      options.tokenUri ?? options.serviceAccount.token_uri ?? DEFAULT_TOKEN_URI;
    this.now = options.now ?? Date.now;
  }

  /** Cached OAuth access token (refreshed 60 s before it expires). */
  async getAccessToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt - 60_000 > this.now())
      return this.accessToken.value;
    // One token request at a time, even with concurrent sends.
    this.pendingToken ??= this.fetchAccessToken().finally(() => {
      this.pendingToken = null;
    });
    return this.pendingToken;
  }

  private async fetchAccessToken(): Promise<string> {
    const sa = this.options.serviceAccount;
    const issuedAt = Math.floor(this.now() / 1000);
    const key = await importPKCS8(sa.private_key, 'RS256');
    const assertion = await new SignJWT({ scope: FCM_SCOPE })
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

  async send(token: string, push: ApprovalPush): Promise<PushResult> {
    let accessToken: string;
    try {
      accessToken = await this.getAccessToken();
    } catch (error) {
      return {
        kind: 'retryable',
        reason: `oauth: ${error instanceof Error ? error.message : 'error'}`,
      };
    }
    let res: Response;
    try {
      res = await this.fetchFn(
        `${this.baseUrl}/v1/projects/${encodeURIComponent(this.options.projectId)}/messages:send`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${accessToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(buildFcmMessage(token, push, this.now())),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
    } catch (error) {
      return {
        kind: 'retryable',
        reason: `network: ${error instanceof Error ? error.name : 'error'}`,
      };
    }
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { name?: unknown };
      return {
        kind: 'ok',
        providerMessageId:
          typeof body.name === 'string' ? body.name : undefined,
      };
    }
    const body: unknown = await res.json().catch(() => null);
    const code = fcmErrorCode(body) ?? `HTTP_${res.status}`;
    const retryAfterSeconds = parseRetryAfter(res.headers.get('retry-after'));
    if (code === 'UNREGISTERED' || res.status === 404)
      return { kind: 'invalid_token', reason: code };
    if (res.status === 401) {
      // Access token expired / revoked: fetch a new one on the next attempt.
      this.accessToken = null;
      return { kind: 'retryable', reason: code };
    }
    if (res.status === 429 || res.status >= 500)
      return { kind: 'retryable', reason: code, retryAfterSeconds };
    // 400 INVALID_ARGUMENT can also be a payload problem, 403 SENDER_ID_MISMATCH
    // a configuration problem: do not delete tokens on those, do not retry.
    return { kind: 'fatal', reason: code };
  }
}
