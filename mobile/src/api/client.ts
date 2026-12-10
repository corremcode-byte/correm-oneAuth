import type { z } from 'zod';
import { logger } from '../security/logger';
import {
  isDeviceKeyError,
  type DeviceKeyError,
} from '../security/deviceKeyErrors';
import {
  ApiError,
  ErrorCode,
  errorBodySchema,
  parseRetryAfter,
} from './errors';
import { tokenPairSchema, type TokenPair } from './schemas';
import {
  buildSignatureHeaders,
  newRequestNonce,
  SIGNATURE_HEADERS,
  unixSeconds,
  utf8ToBase64,
  type MessageSigner,
} from './signing';

/**
 * The ONE place that talks to the backend (doc 7.3):
 * - access token in memory only; refresh token via TokenStore (secure storage);
 * - single-flight refresh on 401 (concurrent 401s share one refresh);
 * - refresh and sensitive calls are device-signed (doc 7.4);
 * - app version / platform headers on every call (force update, 426);
 * - typed errors (ApiError), per-request timeout, offline detection;
 * - retries ONLY idempotent GETs on network errors / timeouts / 502-504;
 * - responses validated with zod (extra fields tolerated);
 * - certificate pinning extension point (`pinning`).
 * Never logs bodies, tokens or headers.
 */

export interface TokenStore {
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
}

export interface DeviceIdentity {
  getDeviceId(): Promise<string | null>;
}

export interface Connectivity {
  /** false = definitely offline (request is not sent). */
  isOnline(): boolean | Promise<boolean>;
}

/**
 * Extension point for TLS certificate pinning (Phase 7). JS cannot see the
 * server certificate with `fetch`, so real pinning is native: Android
 * network_security_config pin-set / iOS NSPinnedDomains, or a pinning fetch
 * implementation passed as `fetch`. This hook can block requests to hosts
 * that are not pinned (throw to refuse).
 */
export interface CertificatePinning {
  assertAllowed(url: string): void | Promise<void>;
}

export type SessionEndReason =
  /** Refresh refused: device removed/revoked, token family revoked, user disabled. */
  | 'revoked'
  /** Device key invalidated (biometric enrolment changed). */
  | 'key_invalidated'
  /** Nothing to refresh with (no refresh token / device id). */
  | 'signed_out'
  /**
   * Phase 5: the server says THIS phone was removed (401 DEVICE_REVOKED,
   * details.wipe). The app erases its local data (doc 4.8 wipe-on-reconnect).
   */
  | 'device_revoked';

export interface ApiClientEvents {
  onSessionEnded?(reason: SessionEndReason, error: Error): void;
  onUpdateRequired?(error: ApiError): void;
  onTokens?(tokens: TokenPair): void;
}

export interface ApiClientOptions {
  baseUrl: string;
  timeoutMs: number;
  appVersion: string;
  platform: string;
  tokenStore: TokenStore;
  device: DeviceIdentity;
  signer: MessageSigner;
  randomBytes: (n: number) => Uint8Array;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  connectivity?: Connectivity;
  pinning?: CertificatePinning;
  events?: ApiClientEvents;
  /** Extra attempts for idempotent GETs (default 2). */
  maxGetRetries?: number;
  /** Prompt shown by the OS when the device key signs a refresh. */
  refreshPrompt?: string;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions<S extends z.ZodType> {
  method: HttpMethod;
  /** Path + query, starting with "/". This exact string is signed. */
  path: string;
  body?: unknown;
  auth?: 'none' | 'bearer';
  /** Add X-OneAuth-* device signature headers. */
  signed?: boolean;
  /** Text of the biometric prompt for signed requests. */
  signPrompt?: string;
  schema: S;
  /** Allow retries (only honoured for GET). Default true. */
  retry?: boolean;
  /** Extra request headers (e.g. X-OneAuth-Challenge-Token). Never logged. */
  headers?: Record<string, string>;
  /**
   * Body-signed request (POST /challenges/:id/response): the device key signs
   * `message(timestamp, nonce)` ONCE and the signature goes into
   * `body[field]`; X-OneAuth-Device-Id / -Timestamp / -Nonce are sent as
   * headers, X-OneAuth-Signature is not. One signature = one biometric
   * prompt. `body` must be a plain object. Do not combine with `signed`.
   */
  signedBody?: {
    field: string;
    message: (timestamp: string, nonce: string) => string;
  };
}

const RETRYABLE_STATUS = new Set([502, 503, 504]);
const REFRESH_CODES = new Set<string>([
  ErrorCode.ACCESS_TOKEN_EXPIRED,
  ErrorCode.UNAUTHENTICATED,
]);
const SESSION_ENDING_REFRESH_CODES = new Set<string>([
  ErrorCode.INVALID_GRANT,
  ErrorCode.DEVICE_SIGNATURE_INVALID,
  ErrorCode.UNAUTHENTICATED,
]);
/** Refresh 30 s before the access token expires (clock skew margin). */
const EXPIRY_MARGIN_MS = 30_000;

export class ApiClient {
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;
  private refreshing: Promise<void> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: ApiClientOptions) {
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  // ------------------------------------------------------------ session ----

  /** After device registration / refresh: keep the access token in memory. */
  async acceptTokens(tokens: TokenPair): Promise<void> {
    await this.options.tokenStore.setRefreshToken(tokens.refreshToken);
    this.accessToken = tokens.accessToken;
    this.accessTokenExpiresAt = this.now() + tokens.expiresIn * 1000;
    this.options.events?.onTokens?.(tokens);
  }

  /** Forget the in-memory access token (sign-out / wipe). */
  clearAccessToken(): void {
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
  }

  hasAccessToken(): boolean {
    return this.accessToken !== null;
  }

  /** Single-flight refresh: concurrent callers share one network call. */
  refreshSession(): Promise<void> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    const [refreshToken, deviceId] = await Promise.all([
      this.options.tokenStore.getRefreshToken(),
      this.options.device.getDeviceId(),
    ]);
    if (!refreshToken || !deviceId) {
      const error = notSignedIn();
      this.endSession('signed_out', error);
      throw error;
    }
    try {
      const tokens = await this.send(
        {
          method: 'POST',
          path: '/auth/refresh',
          body: { refreshToken },
          auth: 'none',
          signed: true,
          signPrompt: this.options.refreshPrompt ?? 'Confirm it is you',
          schema: tokenPairSchema,
          retry: false,
        },
        { allowRefresh: false },
      );
      await this.acceptTokens(tokens);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 401 &&
        error.code !== null &&
        SESSION_ENDING_REFRESH_CODES.has(error.code)
      ) {
        this.endSession('revoked', error);
      }
      throw error;
    }
  }

  private endSession(reason: SessionEndReason, error: Error): void {
    this.clearAccessToken();
    this.options.events?.onSessionEnded?.(reason, error);
  }

  // ------------------------------------------------------------ request ----

  request<S extends z.ZodType>(options: RequestOptions<S>): Promise<z.output<S>> {
    return this.send(options, { allowRefresh: true });
  }

  private async send<S extends z.ZodType>(
    options: RequestOptions<S>,
    state: { allowRefresh: boolean },
  ): Promise<z.output<S>> {
    const canRetry = options.method === 'GET' && options.retry !== false;
    const maxRetries = canRetry ? (this.options.maxGetRetries ?? 2) : 0;

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.sendOnce(options, state);
      } catch (error) {
        const retryable =
          error instanceof ApiError &&
          (error.kind === 'network' ||
            error.kind === 'timeout' ||
            (error.kind === 'http' &&
              error.status !== null &&
              RETRYABLE_STATUS.has(error.status)));
        if (!retryable || attempt >= maxRetries) throw error;
        await this.sleep(300 * 2 ** attempt);
      }
    }
  }

  private async sendOnce<S extends z.ZodType>(
    options: RequestOptions<S>,
    state: { allowRefresh: boolean },
  ): Promise<z.output<S>> {
    if (this.options.connectivity) {
      const online = await this.options.connectivity.isOnline();
      if (!online) {
        throw new ApiError({
          kind: 'offline',
          message: 'You are offline. Check your connection and try again.',
        });
      }
    }

    const auth = options.auth ?? 'none';
    if (auth === 'bearer' && state.allowRefresh && this.accessTokenStale()) {
      await this.refreshSession();
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-App-Version': this.options.appVersion,
      'X-App-Platform': this.options.platform,
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.headers) Object.assign(headers, options.headers);
    if (auth === 'bearer') {
      if (!this.accessToken) throw notSignedIn();
      headers.Authorization = `Bearer ${this.accessToken}`;
    }
    if (options.signed) {
      Object.assign(headers, await this.signatureHeaders(options));
    }
    let body = options.body;
    if (options.signedBody) {
      const signedBody = await this.signBody(options);
      Object.assign(headers, signedBody.headers);
      body = signedBody.body;
    }

    const url = `${this.options.baseUrl}${options.path}`;
    await this.options.pinning?.assertAllowed(url);

    const response = await this.fetchWithTimeout(url, {
      method: options.method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (response.ok) return this.parseSuccess(response, options);

    const error = await toHttpError(response, this.now());
    if (error.status === 401 && error.code === ErrorCode.DEVICE_REVOKED) {
      // Any call (bearer or signed refresh) can learn that the phone was removed.
      this.endSession('device_revoked', error);
      throw error;
    }
    if (error.status === 426 || error.code === ErrorCode.APP_UPDATE_REQUIRED) {
      this.options.events?.onUpdateRequired?.(error);
    }
    if (
      auth === 'bearer' &&
      state.allowRefresh &&
      error.status === 401 &&
      error.code !== null &&
      REFRESH_CODES.has(error.code)
    ) {
      this.clearAccessToken();
      await this.refreshSession();
      return this.sendOnce(options, { allowRefresh: false });
    }
    throw error;
  }

  private accessTokenStale(): boolean {
    return (
      this.accessToken === null ||
      this.now() >= this.accessTokenExpiresAt - EXPIRY_MARGIN_MS
    );
  }

  private async signatureHeaders(
    options: RequestOptions<z.ZodType>,
  ): Promise<Record<string, string>> {
    const deviceId = await this.options.device.getDeviceId();
    if (!deviceId) throw notSignedIn();
    try {
      return await buildSignatureHeaders({
        deviceId,
        method: options.method,
        path: options.path,
        nowMs: this.now(),
        randomBytes: this.options.randomBytes,
        signer: this.options.signer,
        promptText: options.signPrompt ?? 'Confirm it is you',
      });
    } catch (error) {
      if (isDeviceKeyError(error)) {
        const keyError: DeviceKeyError = error;
        if (keyError.kind === 'invalidated' || keyError.kind === 'not_found') {
          this.endSession('key_invalidated', keyError);
        }
      }
      throw error;
    }
  }

  /** One device-key signature over the caller's message, put in the body. */
  private async signBody(
    options: RequestOptions<z.ZodType>,
  ): Promise<{ headers: Record<string, string>; body: Record<string, unknown> }> {
    const spec = options.signedBody!;
    const deviceId = await this.options.device.getDeviceId();
    if (!deviceId) throw notSignedIn();
    const timestamp = unixSeconds(this.now());
    const nonce = newRequestNonce(this.options.randomBytes);
    let signature: string;
    try {
      signature = await this.options.signer.sign(
        utf8ToBase64(spec.message(timestamp, nonce)),
        options.signPrompt ?? 'Confirm it is you',
      );
    } catch (error) {
      if (isDeviceKeyError(error)) {
        const keyError: DeviceKeyError = error;
        if (keyError.kind === 'invalidated' || keyError.kind === 'not_found') {
          this.endSession('key_invalidated', keyError);
        }
      }
      throw error;
    }
    return {
      headers: {
        [SIGNATURE_HEADERS.deviceId]: deviceId,
        [SIGNATURE_HEADERS.timestamp]: timestamp,
        [SIGNATURE_HEADERS.nonce]: nonce,
      },
      body: {
        ...((options.body ?? {}) as Record<string, unknown>),
        [spec.field]: signature,
      },
    };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (timedOut) {
        throw new ApiError({
          kind: 'timeout',
          message: 'The server took too long to answer. Try again.',
        });
      }
      logger.warn('Network request failed', {
        path: safePath(url),
        error: error instanceof Error ? error.name : 'unknown',
      });
      throw new ApiError({
        kind: 'network',
        message: 'Cannot reach the server. Check your connection and try again.',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async parseSuccess<S extends z.ZodType>(
    response: Response,
    options: RequestOptions<S>,
  ): Promise<z.output<S>> {
    const text = response.status === 204 ? '' : await response.text();
    let body: unknown = undefined;
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        throw invalidResponse(response.status);
      }
    }
    const parsed = options.schema.safeParse(body);
    if (!parsed.success) {
      logger.warn('Unexpected response shape', {
        path: options.path.split('?')[0],
        status: response.status,
        issues: parsed.error.issues.map((i) => i.path.join('.')),
      });
      throw invalidResponse(response.status);
    }
    return parsed.data;
  }
}

function notSignedIn(): ApiError {
  return new ApiError({
    kind: 'http',
    status: 401,
    code: ErrorCode.UNAUTHENTICATED,
    message: 'You are not signed in.',
  });
}

function invalidResponse(status: number): ApiError {
  return new ApiError({
    kind: 'invalid_response',
    status,
    message: 'The server sent an unexpected answer. Try again later.',
  });
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return '[invalid url]';
  }
}

async function toHttpError(response: Response, now: number): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfter(
    response.headers.get('Retry-After'),
    now,
  );
  let raw: unknown = undefined;
  try {
    const text = await response.text();
    raw = text ? JSON.parse(text) : undefined;
  } catch {
    raw = undefined;
  }
  const parsed = errorBodySchema.safeParse(raw);
  if (parsed.success) {
    return new ApiError({
      kind: 'http',
      status: response.status,
      code: parsed.data.error.code,
      message: parsed.data.error.message,
      details: parsed.data.error.details,
      requestId:
        parsed.data.requestId ?? response.headers.get('X-Request-Id') ?? null,
      retryAfterSeconds,
    });
  }
  return new ApiError({
    kind: 'http',
    status: response.status,
    code: null,
    message:
      response.status >= 500
        ? 'The server had a problem. Try again later.'
        : 'The request failed.',
    requestId: response.headers.get('X-Request-Id'),
    retryAfterSeconds,
  });
}
