import type { ExecutionContext } from '@nestjs/common';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { Redis } from 'ioredis';
import { appAssertion, newKey } from '../../test/support/test-pki.js';
import { AuditEvent } from '../audit/audit-events.js';
import type { AuditService } from '../audit/audit.service.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  APP_ASSERTION_HEADER,
  DeviceSignatureGuard,
  SIGNATURE_HEADERS,
  type SignedRequest,
} from './device-signature.guard.js';
import { signedRequestMessage } from './public-key.js';

/**
 * Final phase: optional App Attest assertion (iOS) on device-signed
 * requests. clientData = the exact signed message; the counter must grow
 * and is stored with a compare-and-set.
 */
const TEAM = 'ABCDE12345';
const BUNDLE = 'com.correm.oneauth';
const DEVICE_ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const USER_ID = '0193a1b2-0000-7000-8000-000000000001';
const deviceKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const DEVICE_SPKI = deviceKeys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const credKey = newKey();
const URL = '/v1/backups';
const NONCE = 'nonce_ABCDEFGHIJKLMNOP';

function request(assertion?: string): { req: SignedRequest; message: Buffer } {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const message = signedRequestMessage('PUT', URL, timestamp, NONCE);
  const signature = sign('sha256', message, deviceKeys.privateKey).toString('base64');
  const req = {
    method: 'PUT',
    originalUrl: URL,
    path: URL,
    ip: '203.0.113.7',
    headers: {
      [SIGNATURE_HEADERS.deviceId]: DEVICE_ID,
      [SIGNATURE_HEADERS.timestamp]: timestamp,
      [SIGNATURE_HEADERS.nonce]: NONCE,
      [SIGNATURE_HEADERS.signature]: signature,
      ...(assertion ? { [APP_ASSERTION_HEADER]: assertion } : {}),
    },
  } as unknown as SignedRequest;
  return { req, message };
}

function ctx(req: SignedRequest): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

function setup(options: { appAttestKey?: string | null; counter?: number; configured?: boolean; casCount?: number } = {}) {
  const device = {
    id: DEVICE_ID,
    userId: USER_ID,
    status: 'active',
    publicKey: DEVICE_SPKI,
    lastSeenAt: new Date(),
    appAttestPublicKey: options.appAttestKey === undefined ? credKey.spki.toString('base64') : options.appAttestKey,
    appAttestCounter: options.counter ?? 3,
    user: { status: 'active' },
  };
  const prisma = {
    device: {
      findUnique: vi.fn().mockResolvedValue(device),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: options.casCount ?? 1 }),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const redis = { set: vi.fn().mockResolvedValue('OK') };
  const configured = options.configured ?? true;
  const values: Record<string, unknown> = {
    DEVICE_SIGNATURE_MAX_SKEW_SECONDS: 60,
    APP_ATTEST_TEAM_ID: configured ? TEAM : undefined,
    APP_ATTEST_BUNDLE_ID: configured ? BUNDLE : undefined,
  };
  const guard = new DeviceSignatureGuard(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    redis as unknown as Redis,
    { get: (k: string) => values[k] } as never,
  );
  return { guard, prisma, audit };
}

function assertionFor(message: Buffer, counter: number, key = credKey): string {
  return appAssertion({ credKey: key, teamId: TEAM, bundleId: BUNDLE, counter, clientData: message });
}

async function expectAssertionRejected(s: ReturnType<typeof setup>, req: SignedRequest, reason: string) {
  const error = await s.guard.canActivate(ctx(req)).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).getStatus()).toBe(401);
  expect((error as ApiError).code).toBe(ErrorCode.DEVICE_SIGNATURE_INVALID);
  expect(s.audit.record).toHaveBeenCalledWith(
    expect.objectContaining({
      eventType: AuditEvent.DEVICE_APP_ASSERTION_FAILED,
      result: 'denied',
      metadata: expect.objectContaining({
        reason: 'app_assertion_invalid',
        reasons: expect.arrayContaining([reason]),
      }),
    }),
  );
  expect(req.signedDevice).toBeUndefined();
}

describe('DeviceSignatureGuard — App Attest assertion (optional, iOS)', () => {
  it('valid assertion over the signed message: allowed, counter stored with compare-and-set', async () => {
    const s = setup();
    const { req, message } = request();
    (req.headers as Record<string, string>)[APP_ASSERTION_HEADER] = assertionFor(message, 4);
    await expect(s.guard.canActivate(ctx(req))).resolves.toBe(true);
    expect(s.prisma.device.updateMany).toHaveBeenCalledWith({
      where: { id: DEVICE_ID, appAttestCounter: 3 },
      data: { appAttestCounter: 4 },
    });
    expect(req.signedDevice).toEqual({ id: DEVICE_ID, userId: USER_ID });
  });

  it('absent assertion: allowed (the iOS app does not send it yet), nothing audited', async () => {
    const s = setup();
    const { req } = request();
    await expect(s.guard.canActivate(ctx(req))).resolves.toBe(true);
    expect(s.prisma.device.updateMany).not.toHaveBeenCalled();
    expect(s.audit.record).not.toHaveBeenCalled();
  });

  it('replayed counter is rejected', async () => {
    const s = setup({ counter: 4 });
    const { req, message } = request();
    (req.headers as Record<string, string>)[APP_ASSERTION_HEADER] = assertionFor(message, 4);
    await expectAssertionRejected(s, req, 'counter_not_increasing');
  });

  it('assertion over another message is rejected', async () => {
    const s = setup();
    const { req } = request();
    (req.headers as Record<string, string>)[APP_ASSERTION_HEADER] = assertionFor(Buffer.from('other'), 9);
    await expectAssertionRejected(s, req, 'bad_signature');
  });

  it('assertion from another App Attest key is rejected', async () => {
    const s = setup();
    const { req, message } = request();
    (req.headers as Record<string, string>)[APP_ASSERTION_HEADER] = assertionFor(message, 9, newKey());
    await expectAssertionRejected(s, req, 'bad_signature');
  });

  it('garbage header is rejected without parsing', async () => {
    const s = setup();
    const { req } = request('%%%not-base64%%%');
    await expectAssertionRejected(s, req, 'assertion_malformed');
  });

  it('lost compare-and-set (concurrent request with the same counter) is rejected', async () => {
    const s = setup({ casCount: 0 });
    const { req, message } = request();
    (req.headers as Record<string, string>)[APP_ASSERTION_HEADER] = assertionFor(message, 4);
    await expectAssertionRejected(s, req, 'counter_race');
  });

  it('device without an App Attest key (Android) or server without App Attest config: header ignored', async () => {
    for (const s of [setup({ appAttestKey: null }), setup({ configured: false })]) {
      const { req, message } = request();
      (req.headers as Record<string, string>)[APP_ASSERTION_HEADER] = assertionFor(message, 4);
      await expect(s.guard.canActivate(ctx(req))).resolves.toBe(true);
      expect(s.prisma.device.updateMany).not.toHaveBeenCalled();
    }
  });
});
