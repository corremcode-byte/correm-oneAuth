import type { ApiClient, RequestOptions } from '../lib/api-client';
import { isSessionEnded } from '../lib/errors';
import type { AdminSessionInfo } from '../api/types';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Calls that never end a session on 401 (they run before there is one). */
const PUBLIC_PATHS = /^\/admin\/auth\/(login|challenge-status)/;
/** Calls that do not extend the idle timeout on the server. */
const PEEK_PATHS = /^\/admin\/auth\/(session|reauth\/)/;

/**
 * In-memory session helpers (never stored in the browser): the CSRF token
 * and the local idle deadline. The session itself is the HttpOnly cookie.
 */
export class SessionStore {
  private csrf: string | null = null;
  private idleWindowMs = 15 * 60_000;
  private deadline = 0;
  private absolute = 0;
  private onEnded: () => void = () => undefined;

  /** Registers the "session ended" handler; returns an unsubscribe function. */
  subscribe(handler: () => void): () => void {
    this.onEnded = handler;
    return () => {
      if (this.onEnded === handler) this.onEnded = () => undefined;
    };
  }

  start(info: AdminSessionInfo, now = Date.now()): void {
    this.csrf = info.csrfToken;
    this.applyTiming(info.session, now);
  }

  applyTiming(
    session: Pick<AdminSessionInfo['session'], 'idleExpiresAt' | 'absoluteExpiresAt'>,
    now = Date.now(),
  ): void {
    const idleAt = Date.parse(session.idleExpiresAt);
    this.absolute = Date.parse(session.absoluteExpiresAt);
    this.idleWindowMs = Math.max(60_000, idleAt - now);
    this.deadline = idleAt;
  }

  clear(): void {
    this.csrf = null;
    this.deadline = 0;
  }

  idleDeadline(): number {
    return this.deadline;
  }

  /** Wraps the base client: CSRF header on unsafe methods, idle tracking, 401 handling. */
  client(base: ApiClient): ApiClient {
    return {
      request: async <T>(path: string, options: RequestOptions = {}) => {
        const method = options.method ?? 'GET';
        const headers = {
          ...(options.headers ?? {}),
          ...(UNSAFE.has(method) && this.csrf ? { 'X-CSRF-Token': this.csrf } : {}),
        };
        try {
          const res = await base.request<T>(path, { ...options, headers });
          if (!PUBLIC_PATHS.test(path) && !PEEK_PATHS.test(path) && this.deadline > 0) {
            this.deadline = Math.min(Date.now() + this.idleWindowMs, this.absolute);
          }
          return res;
        } catch (error) {
          if (!PUBLIC_PATHS.test(path) && isSessionEnded(error)) this.onEnded();
          throw error;
        }
      },
    };
  }
}
