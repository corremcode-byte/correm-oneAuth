import { type ExecutionContext } from '@nestjs/common';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  DeviceSignatureGuard,
  SIGNATURE_HEADERS,
  type SignedRequest,
} from './device-signature.guard.js';
import { signedRequestMessage } from './public-key.js';

const SKEW = 60;
const NOW = new Date('2026-12-07T10:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const DEVICE_ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const USER_ID = '0193a1b2-0000-7000-8000-000000000001';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const SPKI = keys.publicKey
  .export({ format: 'der', type: 'spki' })
  .toString('base64');

interface DeviceRow {
  id: string;
  userId: string;
  status: string;
  publicKey: string;
  lastSeenAt: Date | null;
  user: { status: string };
}

function deviceRow(over: Partial<DeviceRow> = {}): DeviceRow {
  return {
    id: DEVICE_ID,
    userId: USER_ID,
    status: 'active',
    publicKey: SPKI,
    lastSeenAt: new Date(NOW.getTime() - 60_000),
    user: { status: 'active' },
    ...over,
  };
}

interface SignOpts {
  method?: string;
  url?: string;
  timestamp?: string;
  nonce?: string;
  deviceId?: string;
  privateKey?: KeyObject;
  /** Sign over something else than what is sent. */
  signedMethod?: string;
  signedUrl?: string;
  encoding?: 'der' | 'ieee-p1363';
}

function signedRequest(opts: SignOpts = {}): SignedRequest {
  const method = opts.method ?? 'POST';
  const url = opts.url ?? '/v1/devices/abc/revoke?x=1';
  const timestamp = opts.timestamp ?? String(NOW_S);
  const nonce = opts.nonce ?? 'nonce_ABCDEFGHIJKLMNOP';
  const message = signedRequestMessage(
    opts.signedMethod ?? method,
    opts.signedUrl ?? url,
    timestamp,
    nonce,
  );
  const signature = sign('sha256', message, {
    key: opts.privateKey ?? keys.privateKey,
    dsaEncoding: opts.encoding ?? 'der',
  }).toString('base64');
  return {
    method,
    originalUrl: url,
    path: url.split('?')[0],
    ip: '203.0.113.7',
    headers: {
      [SIGNATURE_HEADERS.deviceId]: opts.deviceId ?? DEVICE_ID,
      [SIGNATURE_HEADERS.timestamp]: timestamp,
      [SIGNATURE_HEADERS.nonce]: nonce,
      [SIGNATURE_HEADERS.signature]: signature,
      'user-agent': 'test-agent',
    },
  } as unknown as SignedRequest;
}

function contextFor(req: SignedRequest): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

function setup(device: DeviceRow | null = deviceRow()) {
  const prisma = {
    device: {
      findUnique: vi.fn().mockResolvedValue(device),
      update: vi.fn().mockResolvedValue({}),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const redis = { set: vi.fn().mockResolvedValue('OK') };
  const config = {
    get: (k: string) => ({ DEVICE_SIGNATURE_MAX_SKEW_SECONDS: SKEW })[k],
  };
  const guard = new DeviceSignatureGuard(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    redis as unknown as Redis,
    config as never,
  );
  return { guard, prisma, audit, redis };
}

async function expectRejected(
  s: ReturnType<typeof setup>,
  req: SignedRequest,
  reason: string,
): Promise<void> {
  const error = await s.guard
    .canActivate(contextFor(req))
    .catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).getStatus()).toBe(401);
  expect((error as ApiError).code).toBe(ErrorCode.DEVICE_SIGNATURE_INVALID);
  expect(s.audit.record).toHaveBeenCalledTimes(1);
  expect(s.audit.record).toHaveBeenCalledWith(
    expect.objectContaining({
      eventType: AuditEvent.DEVICE_SIGNATURE_FAILED,
      result: 'denied',
      metadata: expect.objectContaining({ reason }),
    }),
  );
  expect(req.signedDevice).toBeUndefined();
}

describe('DeviceSignatureGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('happy path', () => {
    it('accepts a valid DER signature and sets req.signedDevice', async () => {
      const s = setup();
      const req = signedRequest();
      await expect(s.guard.canActivate(contextFor(req))).resolves.toBe(true);
      expect(req.signedDevice).toEqual({ id: DEVICE_ID, userId: USER_ID });
      expect(s.audit.record).not.toHaveBeenCalled();
    });

    it('accepts a raw r||s (WebCrypto) signature', async () => {
      const s = setup();
      await expect(
        s.guard.canActivate(
          contextFor(signedRequest({ encoding: 'ieee-p1363' })),
        ),
      ).resolves.toBe(true);
    });

    it('stores the nonce single-use with SET NX and a TTL of 2x skew + 5 s', async () => {
      const s = setup();
      await s.guard.canActivate(
        contextFor(signedRequest({ nonce: 'nonce_1234567890abcdef' })),
      );
      expect(s.redis.set).toHaveBeenCalledWith(
        `devsig:nonce:${DEVICE_ID}:nonce_1234567890abcdef`,
        '1',
        'EX',
        SKEW * 2 + 5,
        'NX',
      );
    });

    it('lower-cases an upper-case device id header before lookup', async () => {
      const s = setup();
      const req = signedRequest({ deviceId: DEVICE_ID.toUpperCase() });
      await expect(s.guard.canActivate(contextFor(req))).resolves.toBe(true);
      expect(s.prisma.device.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: DEVICE_ID } }),
      );
    });

    it('passes when the access token belongs to the same device', async () => {
      const s = setup();
      const req = signedRequest();
      req.auth = {
        userId: USER_ID,
        deviceId: DEVICE_ID,
        email: 'a@b.c',
        role: 'user',
        scope: 'app',
        tokenId: 't',
      };
      await expect(s.guard.canActivate(contextFor(req))).resolves.toBe(true);
    });
  });

  describe('missing / malformed headers', () => {
    for (const name of Object.values(SIGNATURE_HEADERS)) {
      it(`rejects when ${name} is missing`, async () => {
        const s = setup();
        const req = signedRequest();
        delete req.headers[name];
        await expectRejected(s, req, 'missing_headers');
        expect(s.prisma.device.findUnique).not.toHaveBeenCalled();
      });
    }

    it('rejects an empty or duplicated (array) header', async () => {
      const s = setup();
      const req = signedRequest();
      req.headers[SIGNATURE_HEADERS.signature] = '';
      await expectRejected(s, req, 'missing_headers');

      const s2 = setup();
      const req2 = signedRequest();
      (req2.headers as Record<string, unknown>)[SIGNATURE_HEADERS.nonce] = [
        'a',
        'b',
      ];
      await expectRejected(s2, req2, 'missing_headers');
    });

    it('rejects a device id that is not a UUID (and audits deviceId = null)', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ deviceId: 'not-a-uuid' }),
        'missing_headers',
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceId: null,
          actorType: 'anonymous',
          actorId: null,
        }),
      );
    });

    it('rejects a millisecond timestamp and a non-numeric timestamp', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ timestamp: String(NOW.getTime()) }),
        'malformed_headers',
      );
      const s2 = setup();
      await expectRejected(
        s2,
        signedRequest({ timestamp: '17000000x0' }),
        'malformed_headers',
      );
    });

    it('rejects a nonce that is too short or has illegal characters', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ nonce: 'short' }),
        'malformed_headers',
      );
      const s2 = setup();
      await expectRejected(
        s2,
        signedRequest({ nonce: 'nonce with spaces!!' }),
        'malformed_headers',
      );
    });
  });

  describe('timestamp window', () => {
    it('accepts exactly the allowed skew in the past and in the future', async () => {
      const s = setup();
      await expect(
        s.guard.canActivate(
          contextFor(signedRequest({ timestamp: String(NOW_S - SKEW) })),
        ),
      ).resolves.toBe(true);
      await expect(
        s.guard.canActivate(
          contextFor(
            signedRequest({
              timestamp: String(NOW_S + SKEW),
              nonce: 'nonce_other_123456',
            }),
          ),
        ),
      ).resolves.toBe(true);
    });

    it('rejects one second beyond the skew in the past', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ timestamp: String(NOW_S - SKEW - 1) }),
        'timestamp_out_of_window',
      );
      expect(s.prisma.device.findUnique).not.toHaveBeenCalled();
    });

    it('rejects one second beyond the skew in the future', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ timestamp: String(NOW_S + SKEW + 1) }),
        'timestamp_out_of_window',
      );
    });

    it('rejects a very old timestamp', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ timestamp: String(NOW_S - 86_400) }),
        'timestamp_out_of_window',
      );
    });
  });

  describe('device and access-token binding', () => {
    it('rejects when the access token is for another device (no DB lookup)', async () => {
      const s = setup();
      const req = signedRequest();
      req.auth = {
        userId: 'another-user',
        deviceId: '0193a1b2-c3d4-7e5f-8a9b-ffffffffffff',
        email: 'x@y.z',
        role: 'user',
        scope: 'app',
        tokenId: 't',
      };
      await expectRejected(s, req, 'device_mismatch');
      expect(s.prisma.device.findUnique).not.toHaveBeenCalled();
    });

    it('rejects an unknown device', async () => {
      const s = setup(null);
      await expectRejected(s, signedRequest(), 'device_not_active');
    });

    it('rejects (audited 401, not 500) when the stored public key is corrupt', async () => {
      const s = setup(deviceRow({ publicKey: 'bm90LWEta2V5' }));
      await expectRejected(s, signedRequest(), 'stored_key_invalid');
    });

    it('Phase 5: revoked device + valid signature with its own key -> 401 DEVICE_REVOKED (wipe), audited, nonce not stored', async () => {
      const s = setup(deviceRow({ status: 'revoked' }));
      const req = signedRequest();
      const error = (await s.guard
        .canActivate(contextFor(req))
        .catch((e: unknown) => e)) as ApiError;
      expect(error).toBeInstanceOf(ApiError);
      expect(error.getStatus()).toBe(401);
      expect(error.code).toBe(ErrorCode.DEVICE_REVOKED);
      expect(error.details).toEqual({ wipe: true });
      expect(s.redis.set).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.DEVICE_SIGNATURE_FAILED,
          metadata: expect.objectContaining({ reason: 'device_revoked' }),
        }),
      );
      expect(req.signedDevice).toBeUndefined();
    });

    it('Phase 5: revoked device + signature from ANOTHER key -> generic DEVICE_SIGNATURE_INVALID (no wipe leak)', async () => {
      const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const s = setup(deviceRow({ status: 'revoked' }));
      await expectRejected(
        s,
        signedRequest({ privateKey: other.privateKey }),
        'device_not_active',
      );
    });

    it('rejects an active device whose user is not active', async () => {
      const s = setup(deviceRow({ user: { status: 'suspended' } }));
      await expectRejected(s, signedRequest(), 'device_not_active');
    });
  });

  describe('signature', () => {
    it('rejects a signature from another key and does not burn the nonce', async () => {
      const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ privateKey: other.privateKey }),
        'bad_signature',
      );
      expect(s.redis.set).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorType: 'user',
          actorId: USER_ID,
          deviceId: DEVICE_ID,
        }),
      );
    });

    it('rejects a signature over a different method', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({ method: 'DELETE', signedMethod: 'POST' }),
        'bad_signature',
      );
    });

    it('rejects a signature over a different path', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({
          url: '/v1/devices/OTHER/revoke',
          signedUrl: '/v1/devices/abc/revoke',
        }),
        'bad_signature',
      );
    });

    it('rejects a signature over the same path with a different query string', async () => {
      const s = setup();
      await expectRejected(
        s,
        signedRequest({
          url: '/v1/x?amount=1000',
          signedUrl: '/v1/x?amount=1',
        }),
        'bad_signature',
      );
    });

    it('rejects a signature made for another timestamp', async () => {
      const s = setup();
      const req = signedRequest();
      req.headers[SIGNATURE_HEADERS.timestamp] = String(NOW_S - 1);
      await expectRejected(s, req, 'bad_signature');
    });

    it('rejects a garbage signature', async () => {
      const s = setup();
      const req = signedRequest();
      req.headers[SIGNATURE_HEADERS.signature] = 'AAAAAAAAAAAA';
      await expectRejected(s, req, 'bad_signature');
    });
  });

  describe('replay', () => {
    it('rejects a replayed nonce (SET NX returns null)', async () => {
      const s = setup();
      s.redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
      const req = signedRequest();
      await expect(s.guard.canActivate(contextFor(req))).resolves.toBe(true);
      const replay = signedRequest();
      await expectRejected(s, replay, 'nonce_replayed');
    });

    it('answers 503 (not 401, not pass) when Valkey is down', async () => {
      const s = setup();
      s.redis.set.mockRejectedValue(new Error('ECONNREFUSED'));
      const req = signedRequest();
      const error = await s.guard
        .canActivate(contextFor(req))
        .catch((e: unknown) => e);
      expect((error as ApiError).getStatus()).toBe(503);
      expect((error as ApiError).code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
      expect(req.signedDevice).toBeUndefined();
    });
  });

  describe('audit hygiene', () => {
    it('never puts the signature or nonce into the audit record', async () => {
      const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const s = setup();
      const req = signedRequest({
        privateKey: other.privateKey,
        nonce: 'nonce_SECRET_VALUE_1234',
      });
      await s.guard.canActivate(contextFor(req)).catch(() => undefined);
      const serialized = JSON.stringify(s.audit.record.mock.calls);
      expect(serialized).not.toContain(
        req.headers[SIGNATURE_HEADERS.signature],
      );
      expect(serialized).not.toContain('nonce_SECRET_VALUE_1234');
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            reason: 'bad_signature',
            method: 'POST',
            path: '/v1/devices/abc/revoke',
          },
          ctx: expect.objectContaining({
            ip: '203.0.113.7',
            userAgent: 'test-agent',
          }),
        }),
      );
    });
  });

  describe('lastSeenAt throttling', () => {
    it('does not update lastSeenAt when it was updated less than 5 minutes ago', async () => {
      const s = setup(
        deviceRow({ lastSeenAt: new Date(NOW.getTime() - 4 * 60_000) }),
      );
      await s.guard.canActivate(contextFor(signedRequest()));
      expect(s.prisma.device.update).not.toHaveBeenCalled();
    });

    it('updates lastSeenAt when it is older than 5 minutes', async () => {
      const s = setup(
        deviceRow({ lastSeenAt: new Date(NOW.getTime() - 5 * 60_000 - 1) }),
      );
      await s.guard.canActivate(contextFor(signedRequest()));
      expect(s.prisma.device.update).toHaveBeenCalledWith({
        where: { id: DEVICE_ID },
        data: { lastSeenAt: NOW },
      });
    });

    it('updates lastSeenAt when it was never set', async () => {
      const s = setup(deviceRow({ lastSeenAt: null }));
      await s.guard.canActivate(contextFor(signedRequest()));
      expect(s.prisma.device.update).toHaveBeenCalledTimes(1);
    });

    it('does not update lastSeenAt on a rejected request', async () => {
      const s = setup(deviceRow({ lastSeenAt: null }));
      s.redis.set.mockResolvedValue(null);
      await s.guard
        .canActivate(contextFor(signedRequest()))
        .catch(() => undefined);
      expect(s.prisma.device.update).not.toHaveBeenCalled();
    });
  });
});
