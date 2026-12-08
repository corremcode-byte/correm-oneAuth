import type { ExecutionContext } from '@nestjs/common';
import { generateKeyPairSync, sign } from 'node:crypto';
import { ApiError, ErrorCode } from '../common/errors.js';
import {
  SIGNATURE_HEADERS,
  type SignedRequest,
} from '../devices/device-signature.guard.js';
import { ChallengeResponseSignatureGuard } from './challenge-response.guard.js';
import { challengeResponseMessage } from './challenge.types.js';

const DEVICE_ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const USER_ID = '0193a1b2-0000-7000-8000-000000000001';
const CID = '0193a1b2-0000-7000-8000-0000000000c1';
const NONCE = 'nonce_ABCDEFGHIJKLMNOP';
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const SPKI = keys.publicKey
  .export({ format: 'der', type: 'spki' })
  .toString('base64');

function request(
  body: Record<string, unknown>,
  opts: { id?: string; signNumber?: string; signDecision?: string } = {},
): SignedRequest {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const decision = (opts.signDecision ?? body.decision) as 'approve';
  const signature = sign(
    'sha256',
    challengeResponseMessage(
      opts.id ?? CID,
      decision,
      opts.signNumber ??
        (decision === 'approve'
          ? ((body.number as string | undefined) ?? '')
          : ''),
      timestamp,
      NONCE,
    ),
    { key: keys.privateKey, dsaEncoding: 'der' },
  ).toString('base64');
  return {
    method: 'POST',
    originalUrl: `/challenges/${opts.id ?? CID}/response`,
    path: `/challenges/${opts.id ?? CID}/response`,
    params: { id: opts.id ?? CID },
    ip: '203.0.113.7',
    body: { signature, ...body },
    headers: {
      [SIGNATURE_HEADERS.deviceId]: DEVICE_ID,
      [SIGNATURE_HEADERS.timestamp]: timestamp,
      [SIGNATURE_HEADERS.nonce]: NONCE,
    },
  } as unknown as SignedRequest;
}

function setup() {
  const prisma = {
    device: {
      findUnique: vi.fn().mockResolvedValue({
        id: DEVICE_ID,
        userId: USER_ID,
        status: 'active',
        publicKey: SPKI,
        lastSeenAt: new Date(),
        user: { status: 'active' },
      }),
      update: vi.fn(),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const redis = { set: vi.fn().mockResolvedValue('OK') };
  const config = { get: () => 60 };
  const guard = new ChallengeResponseSignatureGuard(
    prisma as never,
    audit as never,
    redis as never,
    config as never,
  );
  return { guard, audit, redis };
}

function ctx(req: SignedRequest): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

async function rejection(
  s: ReturnType<typeof setup>,
  req: SignedRequest,
): Promise<string> {
  try {
    await s.guard.canActivate(ctx(req));
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(ErrorCode.DEVICE_SIGNATURE_INVALID);
    const event = s.audit.record.mock.calls.at(-1)?.[0] as {
      metadata: { reason: string };
    };
    return event.metadata.reason;
  }
  throw new Error('expected a rejection');
}

describe('ChallengeResponseSignatureGuard (one signature per answer)', () => {
  it('accepts a body signature over id/decision/number/timestamp/nonce; consumes the nonce', async () => {
    const s = setup();
    const req = request({ decision: 'approve', number: '47' });
    expect(await s.guard.canActivate(ctx(req))).toBe(true);
    expect(req.signedDevice).toEqual({ id: DEVICE_ID, userId: USER_ID });
    expect(s.redis.set).toHaveBeenCalledWith(
      `devsig:nonce:${DEVICE_ID}:${NONCE}`,
      '1',
      'EX',
      125,
      'NX',
    );
  });

  it('deny / not_me sign an empty number (a number in the body is ignored)', async () => {
    const s = setup();
    expect(await s.guard.canActivate(ctx(request({ decision: 'deny' })))).toBe(
      true,
    );
    expect(
      await s.guard.canActivate(
        ctx(request({ decision: 'not_me', number: '12' }, { signNumber: '' })),
      ),
    ).toBe(true);
  });

  it('no X-OneAuth-Signature header is needed (the body carries it)', async () => {
    const s = setup();
    const req = request({ decision: 'deny' });
    expect(req.headers[SIGNATURE_HEADERS.signature]).toBeUndefined();
    expect(await s.guard.canActivate(ctx(req))).toBe(true);
  });

  it.each([
    [
      'signature over another number',
      () =>
        request({ decision: 'approve', number: '47' }, { signNumber: '12' }),
      'bad_signature',
    ],
    [
      'signature over another decision',
      () =>
        request(
          { decision: 'approve', number: '47' },
          { signDecision: 'deny' },
        ),
      'bad_signature',
    ],
    [
      'approve without a valid number',
      () => request({ decision: 'approve', number: '7' }),
      'malformed_body',
    ],
    [
      'unknown decision',
      () => request({ decision: 'maybe' }, { signDecision: 'deny' }),
      'malformed_body',
    ],
    [
      'id that is not a UUID',
      () => request({ decision: 'deny' }, { id: 'nope' }),
      'malformed_body',
    ],
  ])('%s -> 401 (%s)', async (_n, build, reason) => {
    const s = setup();
    expect(await rejection(s, build())).toBe(reason);
  });

  it('missing body signature -> 401 missing_headers', async () => {
    const s = setup();
    const req = request({ decision: 'deny' });
    (req.body as Record<string, unknown>).signature = '';
    expect(await rejection(s, req)).toBe('missing_headers');
  });

  it('replayed nonce -> 401 nonce_replayed', async () => {
    const s = setup();
    s.redis.set.mockResolvedValue(null);
    expect(await rejection(s, request({ decision: 'deny' }))).toBe(
      'nonce_replayed',
    );
  });
});
