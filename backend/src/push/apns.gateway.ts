import {
  type ClientHttp2Session,
  connect,
  constants as h2,
  type IncomingHttpHeaders,
} from 'node:http2';
import { readFileSync } from 'node:fs';
import { importPKCS8, SignJWT } from 'jose';
import {
  type ApprovalPush,
  parseRetryAfter,
  PUSH_BODY,
  PUSH_TITLE,
  type PushGateway,
  type PushResult,
} from './push.types.js';

/**
 * APNs provider API, token-based auth over HTTP/2 (verified against
 * developer.apple.com docs, Phase 4):
 * - api.push.apple.com / api.sandbox.push.apple.com :443, POST /3/device/<token>
 * - provider JWT: ES256, kid = Key ID, iss = Team ID, iat; refresh between
 *   20 and 60 minutes (we refresh after 40)
 * - apns-push-type alert, apns-priority 10 (immediate), apns-expiration epoch s
 * - aps.interruption-level "time-sensitive"
 * - 410 Unregistered / 400 BadDeviceToken -> token is dead; 429 / 5xx retry
 */
export const APNS_ORIGINS = {
  production: 'https://api.push.apple.com',
  development: 'https://api.sandbox.push.apple.com',
} as const;

const JWT_REFRESH_MS = 40 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const DEAD_TOKEN_REASONS = new Set([
  'Unregistered',
  'BadDeviceToken',
  'DeviceTokenNotForTopic',
]);

export interface ApnsGatewayOptions {
  keyId: string;
  teamId: string;
  /** Contents of the .p8 auth key (PKCS#8 PEM). */
  privateKeyPem: string;
  bundleId: string;
  env: 'development' | 'production';
  /** Tests: plain-HTTP/2 fake server (e.g. http://127.0.0.1:port). */
  origin?: string;
  now?: () => number;
}

export function readApnsKey(path: string): string {
  try {
    const pem = readFileSync(path, 'utf8');
    if (!pem.includes('PRIVATE KEY')) throw new Error('not a key');
    return pem;
  } catch {
    throw new Error('APNs auth key file cannot be read or is not a .p8 key');
  }
}

export function buildApnsPayload(push: ApprovalPush): Record<string, unknown> {
  return {
    aps: {
      alert: { title: PUSH_TITLE, body: PUSH_BODY },
      sound: 'default',
      'interruption-level': 'time-sensitive',
    },
    kind: 'approval',
    challengeId: push.challengeId,
  };
}

interface ApnsResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export class ApnsGateway implements PushGateway {
  readonly provider = 'apns' as const;
  private readonly origin: string;
  private readonly now: () => number;
  private session: ClientHttp2Session | null = null;
  private jwt: { value: string; issuedAt: number } | null = null;

  constructor(private readonly options: ApnsGatewayOptions) {
    this.origin = options.origin ?? APNS_ORIGINS[options.env];
    this.now = options.now ?? Date.now;
  }

  async providerToken(): Promise<string> {
    if (this.jwt && this.now() - this.jwt.issuedAt < JWT_REFRESH_MS)
      return this.jwt.value;
    const key = await importPKCS8(this.options.privateKeyPem, 'ES256');
    const issuedAt = this.now();
    const value = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: this.options.keyId })
      .setIssuer(this.options.teamId)
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .sign(key);
    this.jwt = { value, issuedAt };
    return value;
  }

  private getSession(): ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed)
      return this.session;
    const session = connect(this.origin);
    session.on('error', () => {
      // Reconnect on the next send; the failed request reports "retryable".
      if (this.session === session) this.session = null;
    });
    session.on('close', () => {
      if (this.session === session) this.session = null;
    });
    session.unref();
    this.session = session;
    return session;
  }

  private request(
    token: string,
    jwt: string,
    push: ApprovalPush,
  ): Promise<ApnsResponse> {
    return new Promise((resolve, reject) => {
      const session = this.getSession();
      const req = session.request({
        [h2.HTTP2_HEADER_METHOD]: 'POST',
        [h2.HTTP2_HEADER_PATH]: `/3/device/${encodeURIComponent(token)}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': this.options.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(push.expiresAt / 1000)),
        'content-type': 'application/json',
      });
      req.setTimeout(REQUEST_TIMEOUT_MS, () => req.close(h2.NGHTTP2_CANCEL));
      let headers: IncomingHttpHeaders = {};
      let body = '';
      req.setEncoding('utf8');
      req.on('response', (h) => {
        headers = h;
      });
      req.on('data', (chunk: string) => {
        body += chunk;
      });
      req.on('end', () =>
        resolve({
          status: Number(headers[h2.HTTP2_HEADER_STATUS] ?? 0),
          headers,
          body,
        }),
      );
      req.on('error', reject);
      req.end(JSON.stringify(buildApnsPayload(push)));
    });
  }

  async send(token: string, push: ApprovalPush): Promise<PushResult> {
    let jwt: string;
    try {
      jwt = await this.providerToken();
    } catch {
      return { kind: 'fatal', reason: 'provider_token_signing_failed' };
    }
    let res: ApnsResponse;
    try {
      res = await this.request(token, jwt, push);
    } catch (error) {
      return {
        kind: 'retryable',
        reason: `network: ${error instanceof Error ? error.name : 'error'}`,
      };
    }
    if (res.status === 0) return { kind: 'retryable', reason: 'no_response' };
    if (res.status === 200) {
      const id = res.headers['apns-id'];
      return {
        kind: 'ok',
        providerMessageId: typeof id === 'string' ? id : undefined,
      };
    }
    let reason = `HTTP_${res.status}`;
    try {
      const parsed = JSON.parse(res.body) as { reason?: unknown };
      if (typeof parsed.reason === 'string') reason = parsed.reason;
    } catch {
      // keep HTTP_<status>
    }
    if (res.status === 410 || DEAD_TOKEN_REASONS.has(reason))
      return { kind: 'invalid_token', reason };
    if (reason === 'ExpiredProviderToken') {
      this.jwt = null;
      return { kind: 'retryable', reason };
    }
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = res.headers['retry-after'];
      return {
        kind: 'retryable',
        reason,
        retryAfterSeconds: parseRetryAfter(
          typeof retryAfter === 'string' ? retryAfter : undefined,
        ),
      };
    }
    return { kind: 'fatal', reason };
  }

  async close(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (session && !session.closed)
      await new Promise<void>((resolve) => session.close(() => resolve()));
  }
}
