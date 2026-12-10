import { ApiClient, type ApiClientEvents } from '../../src/api/client';
import { expoAead } from '../../src/vault/aead';
import type { VaultFileStore } from '../../src/vault/fileStore';
import { VaultService } from '../../src/vault/VaultService';
import { createAuthApi } from '../../src/api/endpoints';
import type { TokenPair } from '../../src/api/schemas';
import { SecureStorage, type KeyValueBackend } from '../../src/security/secureStorage';
import type { AppServices } from '../../src/services/app';
import { SoftwareDeviceKey } from '../fakes/softwareDeviceKey';
import { randomBytes } from 'node:crypto';

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Reply = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

type Handler = (req: RecordedRequest) => Reply | Promise<Reply>;

/**
 * A scriptable fake `fetch`: route handlers by "METHOD /path", every request
 * recorded (headers lower-cased). Unmatched routes answer 404.
 */
export class FakeBackend {
  readonly requests: RecordedRequest[] = [];
  private readonly routes = new Map<string, Handler[]>();
  readonly baseUrl = 'http://192.0.2.10:4710';

  /** Queue a handler; the last one stays for further calls. */
  on(route: string, handler: Handler | Reply): this {
    const list = this.routes.get(route) ?? [];
    list.push(typeof handler === 'function' ? handler : () => handler);
    this.routes.set(route, list);
    return this;
  }

  /** Replace every handler of a route (instead of queueing after them). */
  set(route: string, handler: Handler | Reply): this {
    this.routes.delete(route);
    return this.on(route, handler);
  }

  calls(route: string): RecordedRequest[] {
    const [method, path] = route.split(' ');
    return this.requests.filter((r) => r.method === method && r.path === path);
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[k.toLowerCase()] = v;
    }
    const req: RecordedRequest = {
      method: init?.method ?? 'GET',
      path: url.pathname + url.search,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    this.requests.push(req);
    const list = this.routes.get(`${req.method} ${url.pathname}`);
    if (!list || list.length === 0) {
      return jsonResponse({ status: 404, body: errorBody(404, 'NOT_FOUND', 'Not found.') });
    }
    const handler = list.length > 1 ? list.shift()! : list[0]!;
    return jsonResponse(await handler(req));
  };
}

/** Minimal Response (ok/status/headers.get/text) — independent of the test env. */
export function jsonResponse(reply: Reply): Response {
  const text =
    reply.status === 204 || reply.body === undefined
      ? ''
      : typeof reply.body === 'string'
        ? reply.body
        : JSON.stringify(reply.body);
  const headers = new Map<string, string>(
    Object.entries({
      ...(text ? { 'content-type': 'application/json' } : {}),
      'x-request-id': 'req-test-1',
      ...Object.fromEntries(
        Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      ),
    }),
  );
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    text: async () => text,
  } as unknown as Response;
}

export function errorBody(statusCode: number, code: string, message: string, details?: unknown) {
  return {
    statusCode,
    error: { code, message, ...(details === undefined ? {} : { details }) },
    requestId: 'req-test-1',
  };
}

export function tokenPair(n = 1): TokenPair {
  return {
    tokenType: 'Bearer',
    accessToken: `eyJhbGciOiJFUzI1NiJ9.access-${n}-xxxxxxxxxxxxxxxx.sig`,
    expiresIn: 600,
    refreshToken: `refresh-token-${n}-${'x'.repeat(30)}`,
    refreshTokenExpiresAt: '2027-06-01T00:00:00.000Z',
  };
}

export const DEVICE_ID = '0193f0a0-0000-7000-8000-000000000001';

export function deviceView(overrides: Record<string, unknown> = {}) {
  return {
    id: DEVICE_ID,
    platform: 'android',
    model: 'Test Phone',
    osVersion: '16',
    appVersion: '0.1.0',
    displayName: 'Test Phone',
    keyHardwareLevel: 'strongbox',
    attestationStatus: 'not_checked',
    status: 'active',
    lastSeenAt: '2026-12-07T10:00:00.000Z',
    createdAt: '2026-12-07T10:00:00.000Z',
    revokedAt: null,
    ...overrides,
  };
}

export function meView(overrides: Record<string, unknown> = {}) {
  return {
    id: '0193f0a0-0000-7000-8000-0000000000aa',
    email: 'alice@example.com',
    name: 'Alice',
    role: 'user',
    status: 'active',
    emailVerifiedAt: '2026-12-01T00:00:00.000Z',
    passwordChangedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    currentDeviceId: DEVICE_ID,
    unusedRecoveryCodes: 10,
    ...overrides,
  };
}

export function memoryBackend(): KeyValueBackend & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItemAsync: async (k) => data.get(k) ?? null,
    setItemAsync: async (k, v) => {
      data.set(k, v);
    },
    deleteItemAsync: async (k) => {
      data.delete(k);
    },
  };
}

/** Full AppServices over the fake backend + software key (no native code). */
/** Per-test in-memory vault file (no shared global state). */
export function memoryFileStore(): VaultFileStore & { contents: () => string | null } {
  let value: string | null = null;
  return {
    contents: () => value,
    read: async () => value,
    write: async (c) => {
      value = c;
    },
    delete: async () => {
      value = null;
    },
  };
}

export function makeServices(
  options: {
    backend?: FakeBackend;
    keys?: SoftwareDeviceKey;
    events?: ApiClientEvents;
    online?: () => boolean;
    now?: () => number;
  } = {},
) {
  const backend = options.backend ?? new FakeBackend();
  const keys = options.keys ?? new SoftwareDeviceKey('strongbox');
  const kv = memoryBackend();
  const storage = new SecureStorage(kv);
  const client = new ApiClient({
    baseUrl: backend.baseUrl,
    timeoutMs: 2_000,
    appVersion: '0.1.0',
    platform: 'android',
    tokenStore: storage,
    device: storage,
    signer: keys,
    randomBytes: (n) => Uint8Array.from(randomBytes(n)),
    fetch: backend.fetch,
    sleep: async () => undefined,
    now: options.now,
    connectivity: options.online ? { isOnline: options.online } : undefined,
    events: options.events,
  });
  const services: AppServices = {
    client,
    api: createAuthApi(client),
    storage,
    keys,
    deviceInfo: {
      platform: 'android',
      appVersion: '0.1.0',
      model: 'Test Phone',
      osVersion: '16',
      displayName: 'Test Phone',
    },
    vault: new VaultService({
      keys: storage,
      files: memoryFileStore(),
      aead: expoAead,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      now: options.now,
    }),
  };
  return { backend, keys, kv, storage, client, services, vault: services.vault };
}
