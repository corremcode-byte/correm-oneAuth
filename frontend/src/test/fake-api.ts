import type {
  AdminSessionInfo,
  AdminStats,
  AdminUser,
  Device,
  SecurityPolicies,
} from '../api/types';
import { ApiError, type ApiClient, type RequestOptions } from '../lib/api-client';

export interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

type Reply = { status?: number; data?: unknown } | ApiError;
type Handler = (call: RecordedCall) => Reply | Promise<Reply>;

/** Backend-shaped error (same body as the API). */
export function httpError(
  status: number,
  code: string,
  message = code,
  details?: unknown,
): ApiError {
  return new ApiError('http', `Request failed with HTTP ${status}.`, status, {
    statusCode: status,
    error: { code, message, ...(details === undefined ? {} : { details }) },
    requestId: 'req-test',
  });
}

/**
 * Scriptable fake API for component tests: handlers by "METHOD /path"
 * (query string ignored unless the route includes it), every call recorded.
 * Unknown routes answer 404.
 */
export class FakeApi {
  readonly calls: RecordedCall[] = [];
  private readonly routes = new Map<string, Handler>();

  /** A function handler (gets the recorded call) or a fixed answer / error. */
  on(route: string, handler: Handler): this;
  on(route: string, reply: ApiError | object | string | number | boolean | null): this;
  on(route: string, handler: unknown): this {
    this.routes.set(
      route,
      typeof handler === 'function'
        ? (handler as Handler)
        : handler instanceof ApiError
          ? () => handler
          : () => ({ status: 200, data: handler }),
    );
    return this;
  }

  callsTo(route: string): RecordedCall[] {
    const [method, path] = route.split(' ');
    return this.calls.filter(
      (c) => c.method === method && (c.path === path || c.path.split('?')[0] === path),
    );
  }

  client: ApiClient = {
    request: async <T>(path: string, options: RequestOptions = {}) => {
      const method = options.method ?? 'GET';
      const call: RecordedCall = {
        method,
        path,
        body: options.body,
        headers: options.headers ?? {},
      };
      this.calls.push(call);
      const handler =
        this.routes.get(`${method} ${path}`) ??
        this.routes.get(`${method} ${path.split('?')[0] ?? path}`);
      if (options.signal?.aborted) throw new ApiError('aborted', 'The request was cancelled.');
      if (!handler) throw httpError(404, 'NOT_FOUND', 'Not found.');
      const reply = await handler(call);
      if (reply instanceof ApiError) throw reply;
      return { status: reply.status ?? 200, data: reply.data as T, headers: new Headers() };
    },
  };
}

export const ADMIN_ID = '0193f0a0-0000-7000-8000-0000000000aa';

export function sessionInfo(
  overrides: Partial<AdminSessionInfo['session']> = {},
): AdminSessionInfo {
  const now = Date.now();
  return {
    user: { id: ADMIN_ID, email: 'root@correm.com', name: 'Elena Rostova', role: 'superadmin' },
    session: {
      id: 'sess-1',
      authMethod: 'push',
      createdAt: new Date(now).toISOString(),
      idleExpiresAt: new Date(now + 15 * 60_000).toISOString(),
      absoluteExpiresAt: new Date(now + 12 * 3_600_000).toISOString(),
      reauthUntil: null,
      ...overrides,
    },
    csrfToken: 'csrf-token-1',
  };
}

export function user(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    id: '0193f0a0-0000-7000-8000-000000000001',
    email: 'marcus.vance@correm.com',
    name: 'Marcus Vance',
    role: 'user',
    status: 'active',
    emailVerifiedAt: '2026-12-01T00:00:00.000Z',
    lastLoginAt: '2026-12-08T14:31:00.000Z',
    lockedUntil: null,
    failedLoginCount: 0,
    activeDevices: 1,
    createdAt: '2026-03-12T00:00:00.000Z',
    ...overrides,
  };
}

export function device(overrides: Partial<Device> = {}): Device {
  return {
    id: '0193f0a0-0000-7000-8000-0000000000d1',
    platform: 'android',
    model: 'Pixel 9 Pro',
    osVersion: '15',
    appVersion: '1.0.0',
    displayName: 'Pixel 9 Pro',
    keyHardwareLevel: 'strongbox',
    attestationStatus: 'passed',
    status: 'active',
    lastSeenAt: '2026-12-08T14:31:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    revokedAt: null,
    isCurrent: false,
    revokeReason: null,
    ...overrides,
  };
}

export function stats(overrides: Partial<AdminStats> = {}): AdminStats {
  const series = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 10 + i)).toISOString().slice(0, 10),
    approvals: i % 5,
    denials: i % 3 === 0 ? 1 : 0,
  }));
  return {
    generatedAt: '2026-12-09T10:00:00.000Z',
    users: { total: 12, active: 9, invited: 2, locked: 0, disabled: 1 },
    devices: { active: 10, attested: 8 },
    today: { approvals: 4812, denials: 27, failedLogins: 64 },
    pendingRecovery: 4,
    series,
    alerts: [
      {
        kind: 'token_reuse',
        occurredAt: '2026-12-09T09:58:00.000Z',
        userId: '0193f0a0-0000-7000-8000-000000000002',
        email: 'david.chen@correm.com',
        ip: '185.220.101.44',
        targetId: null,
      },
    ],
    ...overrides,
  };
}

export function policies(overrides: Partial<SecurityPolicies> = {}): SecurityPolicies {
  return {
    id: 'pol-1',
    selfSignup: false,
    allowedEmailDomains: ['correm.com'],
    maxDevices: 3,
    attestationMode: 'monitor',
    passwordPolicy: { minLength: 12, maxLength: 128, blocklist: true },
    lockoutPolicy: {
      maxFailedAttempts: 5,
      baseLockSeconds: 60,
      maxLockSeconds: 900,
      ipMaxFailedAttempts: 20,
      ipWindowSeconds: 900,
      approvalMaxDenials: 3,
      approvalDenialWindowSeconds: 900,
      approvalLockSeconds: 900,
      notMeLockSeconds: 1800,
    },
    sessionPolicy: {
      refreshIdleDays: 30,
      refreshAbsoluteDays: 180,
      refreshReuseGraceSeconds: 10,
      adminIdleMinutes: 15,
      adminAbsoluteHours: 12,
    },
    minAppVersion: { android: '1.0.0', ios: '1.0.0' },
    recoveryPolicy: { assistedDelayHours: 24, requestTtlHours: 168, ticketTtlHours: 48 },
    riskPolicy: {
      enabled: true,
      denialAlertThreshold: 5,
      denialWindowMinutes: 60,
      deviceBurstThreshold: 3,
      deviceBurstWindowMinutes: 1440,
      impossibleTravelEnabled: true,
      impossibleTravelWindowMinutes: 60,
      stuffingAccountsPerIp: 10,
      stuffingIpsPerAccount: 10,
      stuffingWindowMinutes: 15,
      stuffingLockMinutes: 30,
      alertEmailEnabled: true,
      alertEmailIntervalMinutes: 30,
    },
    ...overrides,
  };
}

/** A signed-in console with an empty dashboard / health (override per test). */
export function signedInApi(): FakeApi {
  return new FakeApi()
    .on('GET /admin/me', sessionInfo())
    .on('GET /admin/stats', stats())
    .on('GET /admin/audit', { items: [], nextCursor: null })
    .on('GET /health', {
      status: 'ok',
      checks: { database: { status: 'up', latencyMs: 1 }, redis: { status: 'up', latencyMs: 1 } },
      uptimeSeconds: 1,
      timestamp: '2026-12-09T10:00:00.000Z',
    });
}
