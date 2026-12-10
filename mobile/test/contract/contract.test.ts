/**
 * @jest-environment node
 *
 * Contract test: the app's REAL ApiClient + endpoints talk over HTTP to a mock
 * server that enforces the BACKEND's own rules:
 * - request bodies are parsed with the backend's strict zod schemas
 *   (backend/src/accounts/auth.schemas.ts, devices/devices.schemas.ts);
 * - device signatures are checked with backend/src/devices/public-key.ts
 *   exactly like DeviceSignatureGuard (headers, seconds, skew, nonce reuse);
 * - every endpoint the app calls must exist in the backend OpenAPI document
 *   (snapshot of GET /docs-json in openapi.snapshot.json).
 * Phase 4: challenge bodies use backend challengeResponseSchema /
 * pushTokenSchema, and the ONE body signature of POST
 * /challenges/:id/response is verified with the backend's own
 * challengeResponseMessage (like ChallengeResponseSignatureGuard).
 * Phase 5: backup upload/download/delete, device rename, recovery codes
 * status, assisted-recovery request / ticket use / cancel use the backend's
 * uploadBackupSchema, renameDeviceSchema, recoveryRequestSchema and
 * recoveryUseSchema; signed routes are checked like DeviceSignatureGuard.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicKey, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ZodType } from 'zod';
import {
  inviteAcceptSchema,
  loginSchema,
  passwordChangeSchema,
  passwordForgotSchema,
  passwordResetSchema,
  recoveryUseSchema,
  refreshSchema,
  resendOtpSchema,
  verifyOtpSchema,
} from '../../../backend/src/accounts/auth.schemas';
import { challengeResponseMessage as backendChallengeMessage } from '../../../backend/src/challenges/challenge.types';
import {
  challengeResponseSchema,
  challengeTokenSchema,
} from '../../../backend/src/challenges/challenges.schemas';
import { uploadBackupSchema } from '../../../backend/src/backups/backups.schemas';
import {
  pushTokenSchema,
  registerDeviceSchema,
  renameDeviceSchema,
} from '../../../backend/src/devices/devices.schemas';
import { recoveryRequestSchema } from '../../../backend/src/recovery/assisted-recovery.schemas';
import {
  registrationMessage,
  signedRequestMessage,
  verifyP256Signature,
} from '../../../backend/src/devices/public-key';
import { ApiClient } from '../../src/api/client';
import { createAuthApi } from '../../src/api/endpoints';
import { BackupService } from '../../src/backup/BackupService';
import { expoAead } from '../../src/vault/aead';
import { VaultService } from '../../src/vault/VaultService';
import { registerThisDevice } from '../../src/features/auth/deviceRegistration';
import { SecureStorage } from '../../src/security/secureStorage';
import { SoftwareDeviceKey } from '../fakes/softwareDeviceKey';
import { fastDerive, PASS } from '../helpers/backupServer';
import { deviceView, meView, memoryBackend, memoryFileStore } from '../helpers/fakeBackend';
import { account, addAccount, secretFor } from '../helpers/vault';
import { nodeFetch } from '../helpers/nodeFetch';

interface Route {
  body?: ZodType;
  bearer?: boolean;
  signed?: boolean;
  /** Phase 4: device signature in body.signature (not X-OneAuth-Signature). */
  bodySigned?: boolean;
  handle(ctx: {
    body: unknown;
    url: string;
    headers: IncomingMessage['headers'];
  }): { status: number; body?: unknown };
}

const SKEW = 60;

class ContractServer {
  server!: Server;
  baseUrl = '';
  readonly seen: string[] = [];
  readonly violations: string[] = [];
  private deviceKeySpki: string | null = null;
  private readonly nonces = new Set<string>();
  private registrationNonce = randomBytes(32).toString('base64url');
  private accessToken = `at-${randomUUID()}`;
  private refreshToken = randomBytes(32).toString('base64url');
  private readonly deviceId = deviceView().id;
  /** Phase 4 knobs. */
  loginAnswer: 'otp' | 'approval' = 'otp';
  readonly challengeId = randomUUID();
  readonly challengeToken = randomBytes(32).toString('base64url');
  private statusPolls = 0;
  readonly answers: { decision: string; number?: string }[] = [];
  readonly pushTokens: unknown[] = [];
  /** Phase 5 state. */
  readonly backups: { version: number; body: Record<string, unknown> }[] = [];
  readonly renamed: unknown[] = [];
  readonly recoveryRequests: unknown[] = [];
  readonly cancelledRequests: string[] = [];
  readonly restored: string[] = [];

  private backupView(b: { version: number; body: Record<string, unknown> }) {
    return {
      version: b.version,
      formatVersion: b.body.formatVersion,
      cipher: b.body.cipher,
      kdf: b.body.kdf,
      wrappedVaultKey: b.body.wrappedVaultKey,
      ciphertext: b.body.ciphertext,
      sizeBytes: 100,
      createdAt: new Date().toISOString(),
      createdByDeviceId: this.deviceId,
    };
  }

  private challengeView() {
    const now = Date.now();
    return {
      id: this.challengeId,
      type: 'login_admin',
      requestingApplication: 'oneauth-admin',
      status: 'pending',
      context: { ip: '203.0.113.7', location: 'Unknown location', browser: 'Chrome on Windows' },
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 120_000).toISOString(),
      expiresIn: 120,
      remainingAttempts: 3,
    };
  }

  private challengeTokenOk(headers: IncomingMessage['headers']): boolean {
    const raw = headers['x-oneauth-challenge-token'];
    return challengeTokenSchema.safeParse(raw).success && raw === this.challengeToken;
  }

  private tokens() {
    this.accessToken = `at-${randomUUID()}`;
    this.refreshToken = randomBytes(32).toString('base64url');
    return {
      tokenType: 'Bearer',
      accessToken: this.accessToken,
      expiresIn: 600,
      refreshToken: this.refreshToken,
      refreshTokenExpiresAt: '2027-06-01T00:00:00.000Z',
    };
  }

  routes: Record<string, Route> = {
    'POST /auth/login': {
      body: loginSchema,
      handle: () =>
        this.loginAnswer === 'otp'
          ? { status: 200, body: { status: 'otp_required', otpId: 'otp_'.padEnd(22, 'x'), expiresIn: 300 } }
          : {
              status: 200,
              body: {
                status: 'approval_required',
                challengeId: this.challengeId,
                challengeToken: this.challengeToken,
                number: '47',
                expiresIn: 120,
                expiresAt: new Date(Date.now() + 120_000).toISOString(),
                fallback: 'recovery_code',
              },
            },
    },
    'GET /auth/challenge-status': {
      handle: ({ headers }) => {
        if (!this.challengeTokenOk(headers)) return { status: 404, body: err(404, 'CHALLENGE_NOT_FOUND') };
        this.statusPolls += 1;
        return this.statusPolls === 1
          ? {
              status: 200,
              body: {
                status: 'pending',
                number: '47',
                expiresIn: 100,
                expiresAt: new Date(Date.now() + 100_000).toISOString(),
              },
            }
          : {
              status: 200,
              body: {
                status: 'approved',
                registrationTicket: randomBytes(32).toString('base64url'),
                nonce: this.registrationNonce,
                expiresIn: 300,
              },
            };
      },
    },
    'DELETE /auth/challenge-status': {
      handle: ({ headers }) =>
        this.challengeTokenOk(headers)
          ? { status: 200, body: { status: 'cancelled' } }
          : { status: 404, body: err(404, 'CHALLENGE_NOT_FOUND') },
    },
    'GET /challenges/pending': {
      bearer: true,
      handle: () => ({ status: 200, body: { challenges: [this.challengeView()] } }),
    },
    'GET /challenges/{id}': {
      bearer: true,
      handle: () => ({ status: 200, body: this.challengeView() }),
    },
    'POST /challenges/{id}/response': {
      bearer: true,
      bodySigned: true,
      body: challengeResponseSchema,
      handle: ({ body }) => {
        const b = body as { decision: string; number?: string };
        this.answers.push({ decision: b.decision, ...(b.number ? { number: b.number } : {}) });
        const status = b.decision === 'approve' ? 'approved' : b.decision === 'deny' ? 'denied' : 'not_me';
        return { status: 200, body: { id: this.challengeId, status } };
      },
    },
    'PATCH /devices/me/push-token': {
      bearer: true,
      signed: true,
      body: pushTokenSchema,
      handle: ({ body }) => {
        this.pushTokens.push(body);
        return { status: 204 };
      },
    },
    'POST /auth/verify-otp': {
      body: verifyOtpSchema,
      handle: () => ({
        status: 200,
        body: {
          status: 'device_registration_required',
          registrationTicket: randomBytes(32).toString('base64url'),
          nonce: this.registrationNonce,
          expiresIn: 300,
        },
      }),
    },
    'POST /auth/otp/resend': { body: resendOtpSchema, handle: () => ({ status: 202, body: { status: 'otp_resent' } }) },
    'POST /devices': {
      body: registerDeviceSchema,
      handle: ({ body }) => {
        const b = body as { publicKey: string; signature: string };
        const key = createPublicKey({ key: Buffer.from(b.publicKey, 'base64'), format: 'der', type: 'spki' });
        if (!verifyP256Signature(key, registrationMessage(this.registrationNonce), b.signature)) {
          return { status: 401, body: err(401, 'DEVICE_SIGNATURE_INVALID') };
        }
        this.deviceKeySpki = b.publicKey;
        return {
          status: 201,
          body: { device: deviceView(), tokens: this.tokens(), recoveryCodes: Array.from({ length: 10 }, (_, i) => `AAAA${i}-BBBBB`) },
        };
      },
    },
    'POST /auth/refresh': {
      body: refreshSchema,
      signed: true,
      handle: ({ body }) =>
        (body as { refreshToken: string }).refreshToken === this.refreshToken
          ? { status: 200, body: this.tokens() }
          : { status: 401, body: err(401, 'INVALID_GRANT') },
    },
    'GET /me': { bearer: true, handle: () => ({ status: 200, body: meView() }) },
    'GET /devices': { bearer: true, handle: () => ({ status: 200, body: { devices: [deviceView(), deviceView({ id: 'other-1' })] } }) },
    'DELETE /devices/{id}': { bearer: true, signed: true, handle: () => ({ status: 204 }) },
    'POST /me/recovery-codes': {
      bearer: true,
      signed: true,
      handle: () => ({ status: 201, body: { recoveryCodes: ['CCCCC-DDDDD'] } }),
    },
    'POST /auth/password/change': { bearer: true, body: passwordChangeSchema, handle: () => ({ status: 204 }) },
    'POST /auth/password/forgot': { body: passwordForgotSchema, handle: () => ({ status: 202, body: { status: 'accepted' } }) },
    'POST /auth/password/reset': { body: passwordResetSchema, handle: () => ({ status: 200, body: { status: 'password_reset' } }) },
    'POST /auth/invite/accept': { body: inviteAcceptSchema, handle: () => ({ status: 200, body: { status: 'active' } }) },
    'POST /auth/recovery/use': {
      body: recoveryUseSchema,
      handle: () => ({ status: 200, body: { status: 'otp_required', otpId: 'otp_'.padEnd(22, 'y'), expiresIn: 300 } }),
    },
    'POST /auth/logout': { bearer: true, handle: () => ({ status: 204 }) },

    // ---------------------------------------------------------- Phase 5 ----
    'GET /backups': {
      bearer: true,
      handle: () => ({
        status: 200,
        body: {
          backups: [...this.backups].reverse().map((b) => ({
            version: b.version,
            formatVersion: 1,
            cipher: 'AES-256-GCM',
            kdfAlgorithm: 'argon2id',
            sizeBytes: 100,
            createdAt: new Date().toISOString(),
            createdByDevice: { id: this.deviceId, displayName: 'Pixel' },
          })),
          latestVersion: this.backups.at(-1)?.version ?? null,
          keepVersions: 5,
          maxBytes: 262_144,
        },
      }),
    },
    'PUT /backups': {
      bearer: true,
      signed: true,
      body: uploadBackupSchema,
      handle: ({ body }) => {
        const b = body as { baseVersion: number | null };
        const latest = this.backups.at(-1)?.version ?? null;
        if (b.baseVersion !== latest) return { status: 409, body: err(409, 'BACKUP_VERSION_CONFLICT') };
        const version = (latest ?? 0) + 1;
        this.backups.push({ version, body: body as Record<string, unknown> });
        return { status: 201, body: { version, sizeBytes: 100, createdAt: new Date().toISOString(), prunedVersions: 0 } };
      },
    },
    'GET /backups/latest': {
      bearer: true,
      signed: true,
      handle: () => {
        const b = this.backups.at(-1);
        return b ? { status: 200, body: this.backupView(b) } : { status: 404, body: err(404, 'NOT_FOUND') };
      },
    },
    'GET /backups/{version}': {
      bearer: true,
      signed: true,
      handle: ({ url }) => {
        const v = Number(url.split('/')[2]);
        const b = this.backups.find((x) => x.version === v);
        return b ? { status: 200, body: this.backupView(b) } : { status: 404, body: err(404, 'NOT_FOUND') };
      },
    },
    'POST /backups/{version}/restored': {
      bearer: true,
      handle: ({ url }) => {
        this.restored.push(url.split('/')[2] ?? '');
        return { status: 204 };
      },
    },
    'DELETE /backups': {
      bearer: true,
      signed: true,
      handle: () => {
        const deleted = this.backups.length;
        this.backups.length = 0;
        return { status: 200, body: { deleted } };
      },
    },
    'PATCH /devices/{id}': {
      bearer: true,
      signed: true,
      body: renameDeviceSchema,
      handle: ({ body }) => {
        this.renamed.push(body);
        return { status: 200, body: deviceView({ displayName: (body as { displayName: string }).displayName }) };
      },
    },
    'GET /me/recovery-codes/status': {
      bearer: true,
      handle: () => ({ status: 200, body: { remaining: 2, total: 10, low: true } }),
    },
    'GET /me/recovery-requests': {
      bearer: true,
      handle: () => ({
        status: 200,
        body: {
          requests: [
            {
              id: 'req-1',
              status: 'pending',
              requestedAt: new Date().toISOString(),
              delayUntil: new Date(Date.now() + 86_400_000).toISOString(),
              expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
              decidedAt: null,
              ticketExpiresAt: null,
            },
          ],
        },
      }),
    },
    'POST /me/recovery-requests/{id}/cancel': {
      bearer: true,
      signed: true,
      handle: ({ url }) => {
        this.cancelledRequests.push(url.split('/')[3] ?? '');
        return { status: 200, body: { status: 'cancelled' } };
      },
    },
    'POST /auth/recovery/request': {
      body: recoveryRequestSchema,
      handle: ({ body }) => {
        this.recoveryRequests.push(body);
        return { status: 202, body: { status: 'request_received' } };
      },
    },
  };

  async start() {
    this.server = createServer((req, res) => void this.onRequest(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? '/';
    const pathOnly = url.split('?')[0]!;
    const template = pathOnly
      .replace(/^\/devices\/(?!me\/)[^/]+$/, '/devices/{id}')
      .replace(/^\/challenges\/(?!pending$)[^/]+(\/response)?$/, '/challenges/{id}$1')
      .replace(/^\/backups\/\d+(\/restored)?$/, '/backups/{version}$1')
      .replace(/^\/me\/recovery-requests\/[^/]+\/cancel$/, '/me/recovery-requests/{id}/cancel');
    const key = `${req.method} ${template}`;
    this.seen.push(key);
    const route = this.routes[key];
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!route) return send(404, err(404, 'NOT_FOUND'));

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown = undefined;
    if (raw) body = JSON.parse(raw);

    if (route.body) {
      const parsed = route.body.safeParse(body ?? {});
      if (!parsed.success) {
        this.violations.push(`${key}: body rejected by backend schema: ${parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; ')}`);
        return send(400, err(400, 'VALIDATION_FAILED'));
      }
    } else if (raw) {
      this.violations.push(`${key}: unexpected body`);
    }
    if (route.bearer && req.headers.authorization !== `Bearer ${this.accessToken}`) {
      return send(401, err(401, 'ACCESS_TOKEN_EXPIRED'));
    }
    if (route.signed) {
      const problem = this.checkSignature(req, url);
      if (problem) {
        this.violations.push(`${key}: ${problem}`);
        return send(401, err(401, 'DEVICE_SIGNATURE_INVALID'));
      }
    }
    if (route.bodySigned) {
      const problem = this.checkBodySignature(req, pathOnly, body);
      if (problem) {
        this.violations.push(`${key}: ${problem}`);
        return send(401, err(401, 'DEVICE_SIGNATURE_INVALID'));
      }
    }
    const out = route.handle({ body, url, headers: req.headers });
    send(out.status, out.body);
  }

  /** Same checks as backend ChallengeResponseSignatureGuard (body signature). */
  checkBodySignature(req: IncomingMessage, path: string, body: unknown): string | null {
    const h = (n: string) => (typeof req.headers[n] === 'string' ? (req.headers[n] as string) : null);
    const deviceId = h('x-oneauth-device-id');
    const ts = h('x-oneauth-timestamp');
    const nonce = h('x-oneauth-nonce');
    const b = (body ?? {}) as { decision?: string; number?: string; signature?: string };
    if (!deviceId || !ts || !nonce || !b.signature) return 'missing_headers';
    if (h('x-oneauth-signature') !== null) return 'unexpected header signature (two prompts)';
    if (!/^\d{9,11}$/.test(ts) || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return 'malformed_headers';
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > SKEW) return 'timestamp_out_of_window';
    if (deviceId !== this.deviceId || !this.deviceKeySpki) return 'device_not_active';
    const id = path.split('/')[2] ?? '';
    const decision = b.decision as 'approve' | 'deny' | 'not_me';
    const number = decision === 'approve' ? (b.number ?? '') : '';
    const key = createPublicKey({ key: Buffer.from(this.deviceKeySpki, 'base64'), format: 'der', type: 'spki' });
    if (!verifyP256Signature(key, backendChallengeMessage(id, decision, number, ts, nonce), b.signature)) {
      return 'bad_signature';
    }
    if (this.nonces.has(nonce)) return 'nonce_replayed';
    this.nonces.add(nonce);
    return null;
  }

  /** Same checks as backend DeviceSignatureGuard. */
  private checkSignature(req: IncomingMessage, originalUrl: string): string | null {
    const h = (n: string) => (typeof req.headers[n] === 'string' ? (req.headers[n] as string) : null);
    const deviceId = h('x-oneauth-device-id');
    const ts = h('x-oneauth-timestamp');
    const nonce = h('x-oneauth-nonce');
    const sig = h('x-oneauth-signature');
    if (!deviceId || !ts || !nonce || !sig) return 'missing_headers';
    if (!/^\d{9,11}$/.test(ts) || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return 'malformed_headers';
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > SKEW) return 'timestamp_out_of_window';
    if (deviceId !== this.deviceId || !this.deviceKeySpki) return 'device_not_active';
    const key = createPublicKey({ key: Buffer.from(this.deviceKeySpki, 'base64'), format: 'der', type: 'spki' });
    if (!verifyP256Signature(key, signedRequestMessage(req.method ?? '', originalUrl, ts, nonce), sig)) return 'bad_signature';
    if (this.nonces.has(nonce)) return 'nonce_replayed';
    this.nonces.add(nonce);
    return null;
  }
}

function err(statusCode: number, code: string) {
  return { statusCode, error: { code, message: code }, requestId: randomUUID() };
}

describe('contract: app <-> backend rules over real HTTP', () => {
  const server = new ContractServer();
  beforeAll(() => server.start());
  afterAll(() => server.stop());

  it('full Phase 2 flow passes every backend check', async () => {
    const keys = new SoftwareDeviceKey('tee');
    const storage = new SecureStorage(memoryBackend());
    const client = new ApiClient({
      baseUrl: server.baseUrl,
      timeoutMs: 5000,
      appVersion: '0.1.0',
      platform: 'android',
      tokenStore: storage,
      device: storage,
      signer: keys,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      // Real HTTP to the contract server (jest-expo stubs globalThis.fetch).
      fetch: nodeFetch,
    });
    const api = createAuthApi(client);

    const login = await api.login('Alice@Example.com', 'violet-harbor-lantern-93');
    if (login.status !== 'otp_required') throw new Error('expected otp_required');
    await api.resendOtp(login.otpId);
    const ticket = await api.verifyOtp(login.otpId, '123456');
    const reg = await registerThisDevice({
      api,
      client,
      keys,
      info: { platform: 'android', appVersion: '0.1.0', model: 'Pixel', osVersion: '16', displayName: 'Pixel' },
      storage,
      ticket,
    });
    expect(reg.recoveryCodes).toHaveLength(10);

    expect((await api.me()).email).toBe('alice@example.com');
    expect((await api.listDevices()).devices).toHaveLength(2);
    // Force an access-token refresh (device-signed) and continue.
    client.clearAccessToken();
    await api.me();
    await api.removeDevice('other-1');
    expect((await api.regenerateRecoveryCodes()).recoveryCodes).toEqual(['CCCCC-DDDDD']);
    await api.changePassword('violet-harbor-lantern-93', 'quiet-meadow-copper-57');
    await api.logout();

    // Unauthenticated flows.
    await api.forgotPassword('alice@example.com');
    await api.resetPassword('r'.repeat(43), 'quiet-meadow-copper-57');
    await api.acceptInvite('i'.repeat(43), 'quiet-meadow-copper-57', 'Alice');
    await api.acceptInvite('i'.repeat(43), 'quiet-meadow-copper-57');
    await api.useRecoveryCode('alice@example.com', 'quiet-meadow-copper-57', 'ABCDE-12345');

    expect(server.violations).toEqual([]);
  });

  it('Phase 4: new phone waits for approval, registers with a push token; old phone answers with ONE body signature', async () => {
    // --- new phone (no key yet) ---
    server.loginAnswer = 'approval';
    const keys = new SoftwareDeviceKey('strongbox');
    const storage = new SecureStorage(memoryBackend());
    const client = new ApiClient({
      baseUrl: server.baseUrl,
      timeoutMs: 5000,
      appVersion: '0.1.0',
      platform: 'android',
      tokenStore: storage,
      device: storage,
      signer: keys,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      fetch: nodeFetch,
    });
    const api = createAuthApi(client);
    const login = await api.login('alice@example.com', 'violet-harbor-lantern-93');
    if (login.status !== 'approval_required') throw new Error('expected approval_required');
    expect(login.number).toBe('47');
    expect((await api.challengeStatus(login.challengeToken)).status).toBe('pending');
    const approved = await api.challengeStatus(login.challengeToken);
    if (approved.status !== 'approved') throw new Error('expected approved');
    await registerThisDevice({
      api,
      client,
      keys,
      info: { platform: 'android', appVersion: '0.1.0', model: 'Pixel', osVersion: '16' },
      storage,
      ticket: approved,
      push: { provider: 'fcm', token: 'fcm-token-'.padEnd(150, 'z') },
    });
    expect(await storage.getSentPushToken()).toBe(`fcm:${'fcm-token-'.padEnd(150, 'z')}`);
    expect((await api.cancelChallenge(login.challengeToken)).status).toBe('cancelled');

    // --- the same (now registered) phone answering requests ---
    const pending = await api.pendingChallenges();
    expect(pending.challenges[0]?.id).toBe(server.challengeId);
    expect((await api.getChallenge(server.challengeId)).remainingAttempts).toBe(3);
    const signsBefore = keys.signCount;
    expect((await api.respondChallenge(server.challengeId, 'approve', '47')).status).toBe('approved');
    expect(keys.signCount - signsBefore).toBe(1);
    expect((await api.respondChallenge(server.challengeId, 'deny')).status).toBe('denied');
    expect((await api.respondChallenge(server.challengeId, 'not_me')).status).toBe('not_me');
    expect(server.answers).toEqual([
      { decision: 'approve', number: '47' },
      { decision: 'deny' },
      { decision: 'not_me' },
    ]);
    await api.updatePushToken('apns', 'a'.repeat(64));
    await api.updatePushToken(null, null);
    expect(server.pushTokens).toEqual([
      { pushProvider: 'apns', pushToken: 'a'.repeat(64) },
      { pushProvider: null, pushToken: null },
    ]);
    expect(server.violations).toEqual([]);
    server.loginAnswer = 'otp';
  });

  it('Phase 5: backup on/upload/download/restore/delete, rename, recovery status/requests/ticket pass every backend check', async () => {
    const keys = new SoftwareDeviceKey('strongbox');
    const kv = memoryBackend();
    const storage = new SecureStorage(kv);
    const client = new ApiClient({
      baseUrl: server.baseUrl,
      timeoutMs: 5000,
      appVersion: '0.1.0',
      platform: 'android',
      tokenStore: storage,
      device: storage,
      signer: keys,
      randomBytes: (n) => Uint8Array.from(randomBytes(n)),
      fetch: nodeFetch,
    });
    const api = createAuthApi(client);
    const login = await api.login('alice@example.com', 'violet-harbor-lantern-93');
    if (login.status !== 'otp_required') throw new Error('expected otp_required');
    const ticket = await api.verifyOtp(login.otpId, '123456');
    await registerThisDevice({
      api,
      client,
      keys,
      info: { platform: 'android', appVersion: '0.1.0', model: 'Pixel' },
      storage,
      ticket,
    });

    const rnd = (n: number) => Uint8Array.from(randomBytes(n));
    const vault = new VaultService({ keys: storage, files: memoryFileStore(), aead: expoAead, randomBytes: rnd });
    await vault.unlock();
    await addAccount(vault, account({ issuer: 'Contract', secret: secretFor(1) }));
    const backup = new BackupService({ api, vault, storage, aead: expoAead, randomBytes: rnd, derive: fastDerive });
    await expect(backup.enable(PASS)).resolves.toEqual({ uploaded: true });
    await addAccount(vault, account({ issuer: 'Second', secret: secretFor(2) }));
    await backup.backupNow();
    expect((await api.listBackups()).latestVersion).toBe(2);

    // A second phone restores version 1 (signed download, restored audit).
    const fresh = new VaultService({ keys: new SecureStorage(memoryBackend()), files: memoryFileStore(), aead: expoAead, randomBytes: rnd });
    await fresh.unlock();
    const restorer = new BackupService({ api, vault: fresh, storage: new SecureStorage(memoryBackend()), aead: expoAead, randomBytes: rnd, derive: fastDerive });
    await expect(restorer.prepareRestore(PASS, 1)).resolves.toMatchObject({ version: 1, accountCount: 1 });
    await restorer.completeRestore('replace');
    expect(fresh.listAccounts().map((a) => a.issuer)).toEqual(['Contract']);
    await restorer.prepareRestore(PASS, null);
    restorer.cancelRestore();
    expect(server.restored).toEqual(['1']);

    await expect(backup.disable()).resolves.toBe(2);
    expect(server.backups).toHaveLength(0);

    expect((await api.renameDevice(deviceView().id, 'Work phone')).displayName).toBe('Work phone');
    expect(server.renamed).toEqual([{ displayName: 'Work phone' }]);
    expect(await api.recoveryCodesStatus()).toEqual({ remaining: 2, total: 10, low: true });
    const { requests } = await api.recoveryRequests();
    expect((await api.cancelRecoveryRequest(requests[0]!.id)).status).toBe('cancelled');
    expect(server.cancelledRequests).toEqual(['req-1']);

    // Unauthenticated lost-phone flows.
    await api.requestAssistedRecovery('alice@example.com', 'lost my phone on the train');
    await api.requestAssistedRecovery('alice@example.com');
    expect(server.recoveryRequests).toEqual([
      { email: 'alice@example.com', reason: 'lost my phone on the train' },
      { email: 'alice@example.com' },
    ]);
    await api.useRecoveryTicket('alice@example.com', 'violet-harbor-lantern-93', 'ABCDE-FGHJK-MNPQR-STVWX');

    // The passphrase never left the phone.
    expect(JSON.stringify(server.backups)).not.toContain(PASS);
    expect(server.violations).toEqual([]);
  });

  it('every endpoint the app called exists in the backend OpenAPI document (/docs-json)', () => {
    const spec = JSON.parse(readFileSync(join(__dirname, 'openapi.snapshot.json'), 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const used = [...new Set(server.seen)];
    expect(used.length).toBeGreaterThanOrEqual(15);
    for (const entry of used) {
      const [method, path] = entry.split(' ') as [string, string];
      expect(spec.paths[path]?.[method.toLowerCase()]).toBeDefined();
    }
  });

  it('every route modelled by the mock server is a real backend route', () => {
    const spec = JSON.parse(readFileSync(join(__dirname, 'openapi.snapshot.json'), 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    };
    for (const entry of Object.keys(server.routes)) {
      const [method, path] = entry.split(' ') as [string, string];
      expect(spec.paths[path]?.[method.toLowerCase()]).toBeDefined();
    }
  });
});
