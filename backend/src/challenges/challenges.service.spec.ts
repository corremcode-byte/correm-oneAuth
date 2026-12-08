import { HttpStatus } from '@nestjs/common';
import { generateKeyPairSync, sign } from 'node:crypto';
import { AuditEvent } from '../audit/audit-events.js';
import { sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import type { RespondOutcome } from './challenge.store.js';
import { type Challenge, challengeResponseMessage } from './challenge.types.js';
import { ChallengesService } from './challenges.service.js';

const USER = '0190f000-0000-7000-8000-000000000001';
const DEVICE = '0190f000-0000-7000-8000-0000000000d1';
const CID = '0190f000-0000-7000-8000-0000000000c1';
const ctx = {
  ip: '203.0.113.9',
  requestId: 'r1',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0',
};
const SIGNED = { timestamp: '1765190000', nonce: 'nonce-nonce-nonce-1' };

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const SPKI = keys.publicKey
  .export({ type: 'spki', format: 'der' })
  .toString('base64');
function signResponse(
  decision: 'approve' | 'deny' | 'not_me',
  number: string,
  id = CID,
): string {
  return sign(
    'sha256',
    challengeResponseMessage(
      id,
      decision,
      number,
      SIGNED.timestamp,
      SIGNED.nonce,
    ),
    {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    },
  ).toString('base64');
}

function challenge(overrides: Partial<Challenge> = {}): Challenge {
  const now = Date.now();
  return {
    id: CID,
    userId: USER,
    type: 'device_registration',
    requestingApplication: 'oneauth-mobile',
    number: '47',
    context: {
      ip: '203.0.113.9',
      location: 'Unknown location',
      userAgent: null,
      browser: 'Chrome on Windows',
    },
    status: 'pending',
    createdAt: now,
    expiresAt: now + 120_000,
    attempts: 0,
    maxAttempts: 3,
    answeredByDeviceId: null,
    answeredAt: null,
    ticketIssued: false,
    ...overrides,
  };
}

function setup() {
  const store = {
    create: vi.fn().mockResolvedValue(true),
    get: vi.fn().mockResolvedValue(challenge()),
    openChallenges: vi.fn().mockResolvedValue([]),
    findByPollToken: vi.fn().mockResolvedValue(challenge()),
    respond: vi
      .fn<() => Promise<RespondOutcome>>()
      .mockResolvedValue({ kind: 'ok', status: 'approved' }),
    finish: vi.fn().mockResolvedValue(true),
    markTicketIssued: vi.fn().mockResolvedValue(true),
    openIds: vi.fn().mockResolvedValue([]),
  };
  const prisma = {
    device: {
      findMany: vi.fn().mockResolvedValue([{ id: DEVICE }]),
      findUnique: vi
        .fn()
        .mockResolvedValue({ publicKey: SPKI, status: 'active', userId: USER }),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const push = { enqueueApproval: vi.fn().mockResolvedValue(1) };
  const fatigue = {
    recordDenial: vi.fn().mockResolvedValue({ locked: false, denials: 1 }),
    reportNotMe: vi.fn().mockResolvedValue(undefined),
  };
  const tickets = {
    issue: vi.fn().mockResolvedValue({
      registrationTicket: 't'.repeat(43),
      nonce: 'n',
      expiresIn: 600,
    }),
  };
  // hitFixedWindow uses a Lua command on the client: emulate an allowed hit.
  const redis = {
    defineCommand: vi.fn(),
    oneauthFixedWindow: vi.fn().mockResolvedValue([1, 900_000, 0, 0]),
  };
  const values: Record<string, number> = {
    CHALLENGE_TTL_SECONDS: 120,
    CHALLENGE_MAX_OPEN: 3,
    CHALLENGE_MAX_NUMBER_ATTEMPTS: 3,
    CHALLENGE_CREATE_LIMIT_PER_15_MIN: 10,
  };
  const config = { get: vi.fn((key: string) => values[key]) };
  const service = new ChallengesService(
    store as never,
    prisma as never,
    audit as never,
    push as never,
    fatigue as never,
    tickets as never,
    redis as never,
    config as never,
  );
  return { service, store, prisma, audit, push, fatigue, tickets, redis };
}

async function caught(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

function audited(s: ReturnType<typeof setup>, eventType: string) {
  return s.audit.record.mock.calls
    .map((c) => c[0] as { eventType: string; metadata?: unknown })
    .filter((e) => e.eventType === eventType);
}

describe('ChallengesService.create', () => {
  it('stores a pending challenge with a 2-digit number, 2-min expiry and context; queues push; audits', async () => {
    const s = setup();
    const result = await s.service.create({
      userId: USER,
      type: 'login_admin',
      ctx,
    });
    const c = result.challenge;
    expect(c.number).toMatch(/^[1-9]\d$/);
    expect(c.expiresAt - c.createdAt).toBe(120_000);
    expect(c.requestingApplication).toBe('oneauth-admin');
    expect(c.context).toEqual({
      ip: '203.0.113.9',
      location: 'Unknown location',
      userAgent: ctx.userAgent,
      browser: 'Chrome on Windows',
    });
    expect(result.pollToken).toBeUndefined();
    expect(s.store.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: c.id,
        number: c.number,
        pollTokenHash: null,
      }),
      3,
    );
    expect(s.push.enqueueApproval).toHaveBeenCalledWith(c.id, USER, [DEVICE]);
    expect(s.prisma.device.findMany).toHaveBeenCalledWith({
      where: { userId: USER, status: 'active', pushToken: { not: null } },
      select: { id: true },
    });
    expect(audited(s, AuditEvent.CHALLENGE_CREATED)[0]?.metadata).toEqual({
      type: 'login_admin',
      requestingApplication: 'oneauth-admin',
      pushQueued: 1,
    });
  });

  it('withPollToken -> returns a 43-char token and stores only its hash', async () => {
    const s = setup();
    const result = await s.service.create({
      userId: USER,
      type: 'device_registration',
      ctx,
      withPollToken: true,
    });
    expect(result.pollToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = s.store.create.mock.calls[0]?.[0] as {
      pollTokenHash: string;
    };
    expect(stored.pollTokenHash).toBe(sha256(result.pollToken as string));
    expect(stored.pollTokenHash).not.toBe(result.pollToken);
  });

  it('never reuses a number of another open challenge', async () => {
    const s = setup();
    s.store.openChallenges.mockResolvedValue([
      challenge({ number: '11' }),
      challenge({ number: '12' }),
    ]);
    for (let i = 0; i < 50; i += 1) {
      const { challenge: c } = await s.service.create({
        userId: USER,
        type: 'generic',
        ctx,
      });
      expect(['11', '12']).not.toContain(c.number);
    }
  });

  it('max open challenges reached (pre-check) -> 429 TOO_MANY_PENDING_CHALLENGES, nothing stored', async () => {
    const s = setup();
    s.store.openChallenges.mockResolvedValue([
      challenge(),
      challenge(),
      challenge(),
    ]);
    const error = await caught(
      s.service.create({ userId: USER, type: 'generic', ctx }),
    );
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(error.code).toBe(ErrorCode.TOO_MANY_PENDING_CHALLENGES);
    expect(s.store.create).not.toHaveBeenCalled();
    expect(s.push.enqueueApproval).not.toHaveBeenCalled();
  });

  it('max open challenges reached in the atomic store check (race) -> 429, no push', async () => {
    const s = setup();
    s.store.create.mockResolvedValue(false);
    expect(
      (await caught(s.service.create({ userId: USER, type: 'generic', ctx })))
        .code,
    ).toBe(ErrorCode.TOO_MANY_PENDING_CHALLENGES);
    expect(s.push.enqueueApproval).not.toHaveBeenCalled();
  });

  it('per-user creation rate limit -> 429 RATE_LIMITED', async () => {
    const s = setup();
    s.redis.oneauthFixedWindow.mockResolvedValue([11, 1000, 1, 5000]);
    const error = await caught(
      s.service.create({ userId: USER, type: 'generic', ctx }),
    );
    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(s.store.create).not.toHaveBeenCalled();
  });

  it('rate-limit storage down -> 503', async () => {
    const s = setup();
    s.redis.oneauthFixedWindow.mockRejectedValue(new Error('down'));
    expect(
      (await caught(s.service.create({ userId: USER, type: 'generic', ctx })))
        .code,
    ).toBe(ErrorCode.SERVICE_UNAVAILABLE);
  });

  it('push queue unavailable -> challenge still created (pull fallback), pushQueued 0', async () => {
    const s = setup();
    s.push.enqueueApproval.mockResolvedValue(0);
    const result = await s.service.create({
      userId: USER,
      type: 'generic',
      ctx,
    });
    expect(result.pushQueued).toBe(0);
    expect(s.store.create).toHaveBeenCalled();
  });
});

describe('ChallengesService.listPending / getForUser', () => {
  it('lists open challenges newest first, without the number', async () => {
    const s = setup();
    const older = challenge({ id: 'a', createdAt: Date.now() - 5000 });
    const newer = challenge({ id: 'b' });
    s.store.openChallenges.mockResolvedValue([older, newer]);
    const list = await s.service.listPending(USER);
    expect(list.map((c) => c.id)).toEqual(['b', 'a']);
    expect(JSON.stringify(list)).not.toContain('"number"');
    expect(list[0]).toMatchObject({
      status: 'pending',
      remainingAttempts: 3,
      requestingApplication: 'oneauth-mobile',
    });
  });

  it('empty list when nothing is pending', async () => {
    expect(await setup().service.listPending(USER)).toEqual([]);
  });

  it('unknown / other user id -> 404 CHALLENGE_NOT_FOUND', async () => {
    const s = setup();
    s.store.get.mockResolvedValue(null);
    const error = await caught(s.service.getForUser(USER, CID, ctx));
    expect(error.getStatus()).toBe(404);
    expect(error.code).toBe(ErrorCode.CHALLENGE_NOT_FOUND);
  });

  it('a pending challenge past its expiry is reported (and audited once) as expired', async () => {
    const s = setup();
    s.store.get.mockResolvedValue(challenge({ expiresAt: Date.now() - 1 }));
    const view = await s.service.getForUser(USER, CID, ctx);
    expect(view.status).toBe('expired');
    expect(view.expiresIn).toBe(0);
    expect(s.store.finish).toHaveBeenCalledWith(
      USER,
      CID,
      'expired',
      expect.any(Number),
    );
    expect(audited(s, AuditEvent.CHALLENGE_EXPIRED)).toHaveLength(1);
    s.store.finish.mockResolvedValue(false); // second reader: already marked
    await s.service.getForUser(USER, CID, ctx);
    expect(audited(s, AuditEvent.CHALLENGE_EXPIRED)).toHaveLength(1);
  });
});

describe('ChallengesService.respond', () => {
  const signer = { userId: USER, deviceId: DEVICE };

  it('approve with the right number + valid signature -> approved, audited', async () => {
    const s = setup();
    const result = await s.service.respond(
      signer,
      CID,
      {
        decision: 'approve',
        number: '47',
        signature: signResponse('approve', '47'),
      },
      SIGNED,
      ctx,
    );
    expect(result).toEqual({ id: CID, status: 'approved' });
    expect(s.store.respond).toHaveBeenCalledWith(
      USER,
      CID,
      'approve',
      '47',
      DEVICE,
      expect.any(Number),
    );
    expect(audited(s, AuditEvent.CHALLENGE_APPROVED)).toHaveLength(1);
    expect(s.fatigue.recordDenial).not.toHaveBeenCalled();
  });

  it('accepts a DER-encoded signature too (Android Keystore / iOS SecKey)', async () => {
    const s = setup();
    const der = sign(
      'sha256',
      challengeResponseMessage(
        CID,
        'approve',
        '47',
        SIGNED.timestamp,
        SIGNED.nonce,
      ),
      {
        key: keys.privateKey,
        dsaEncoding: 'der',
      },
    ).toString('base64');
    await expect(
      s.service.respond(
        signer,
        CID,
        { decision: 'approve', number: '47', signature: der },
        SIGNED,
        ctx,
      ),
    ).resolves.toEqual({
      id: CID,
      status: 'approved',
    });
  });

  it.each([
    [
      'another key',
      () =>
        sign(
          'sha256',
          Buffer.from('x'),
          generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
        ).toString('base64'),
    ],
    ['a different number', () => signResponse('approve', '12')],
    ['a different decision', () => signResponse('deny', '')],
    [
      'another challenge id',
      () =>
        signResponse('approve', '47', '0190f000-0000-7000-8000-0000000000c2'),
    ],
    ['garbage', () => 'AAAAAAAAAAAAAAAAAAAAAAAA'],
  ])(
    'signature from %s -> 400 CHALLENGE_SIGNATURE_INVALID, nothing changed',
    async (_name, sig) => {
      const s = setup();
      const error = await caught(
        s.service.respond(
          signer,
          CID,
          { decision: 'approve', number: '47', signature: sig() },
          SIGNED,
          ctx,
        ),
      );
      expect(error.code).toBe(ErrorCode.CHALLENGE_SIGNATURE_INVALID);
      expect(s.store.respond).not.toHaveBeenCalled();
      expect(
        audited(s, AuditEvent.CHALLENGE_RESPONSE_REJECTED)[0]?.metadata,
      ).toMatchObject({ reason: 'bad_signature' });
    },
  );

  it('corrupt stored public key -> 400 CHALLENGE_SIGNATURE_INVALID (no 500)', async () => {
    const s = setup();
    s.prisma.device.findUnique.mockResolvedValue({
      publicKey: 'not-a-key',
      status: 'active',
      userId: USER,
    });
    expect(
      (
        await caught(
          s.service.respond(
            signer,
            CID,
            { decision: 'deny', signature: signResponse('deny', '') },
            SIGNED,
            ctx,
          ),
        )
      ).code,
    ).toBe(ErrorCode.CHALLENGE_SIGNATURE_INVALID);
  });

  it('signature with other request timestamp/nonce (replayed body) -> rejected', async () => {
    const s = setup();
    const error = await caught(
      s.service.respond(
        signer,
        CID,
        {
          decision: 'approve',
          number: '47',
          signature: signResponse('approve', '47'),
        },
        { timestamp: SIGNED.timestamp, nonce: 'another-nonce-12345' },
        ctx,
      ),
    );
    expect(error.code).toBe(ErrorCode.CHALLENGE_SIGNATURE_INVALID);
  });

  it('challenge of another user (not in this user keyspace) -> 404, signature not even checked', async () => {
    const s = setup();
    s.store.get.mockResolvedValue(null);
    expect(
      (
        await caught(
          s.service.respond(
            signer,
            CID,
            { decision: 'deny', signature: signResponse('deny', '') },
            SIGNED,
            ctx,
          ),
        )
      ).code,
    ).toBe(ErrorCode.CHALLENGE_NOT_FOUND);
    expect(s.prisma.device.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['revoked', { publicKey: SPKI, status: 'revoked', userId: USER }],
    [
      'of another user',
      { publicKey: SPKI, status: 'active', userId: 'someone-else' },
    ],
    ['missing', null],
  ])('device %s -> 404 (cannot approve)', async (_n, device) => {
    const s = setup();
    s.prisma.device.findUnique.mockResolvedValue(device);
    expect(
      (
        await caught(
          s.service.respond(
            signer,
            CID,
            {
              decision: 'approve',
              number: '47',
              signature: signResponse('approve', '47'),
            },
            SIGNED,
            ctx,
          ),
        )
      ).code,
    ).toBe(ErrorCode.CHALLENGE_NOT_FOUND);
    expect(s.store.respond).not.toHaveBeenCalled();
  });

  it('wrong number -> 400 CHALLENGE_NUMBER_MISMATCH with remaining attempts', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({
      kind: 'mismatch',
      remainingAttempts: 2,
    });
    const error = await caught(
      s.service.respond(
        signer,
        CID,
        {
          decision: 'approve',
          number: '12',
          signature: signResponse('approve', '12'),
        },
        SIGNED,
        ctx,
      ),
    );
    expect(error.getStatus()).toBe(400);
    expect(error.code).toBe(ErrorCode.CHALLENGE_NUMBER_MISMATCH);
    expect(error.details).toEqual({ remainingAttempts: 2, status: 'pending' });
    expect(
      audited(s, AuditEvent.CHALLENGE_NUMBER_MISMATCH)[0]?.metadata,
    ).toMatchObject({ remainingAttempts: 2 });
  });

  it('third wrong number -> challenge dead (failed), counted as a denial', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({ kind: 'failed' });
    const error = await caught(
      s.service.respond(
        signer,
        CID,
        {
          decision: 'approve',
          number: '12',
          signature: signResponse('approve', '12'),
        },
        SIGNED,
        ctx,
      ),
    );
    expect(error.details).toEqual({ remainingAttempts: 0, status: 'failed' });
    expect(audited(s, AuditEvent.CHALLENGE_FAILED)).toHaveLength(1);
    expect(s.fatigue.recordDenial).toHaveBeenCalledWith(USER, ctx);
  });

  it('expired -> 410 CHALLENGE_EXPIRED', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({ kind: 'expired' });
    const error = await caught(
      s.service.respond(
        signer,
        CID,
        { decision: 'deny', signature: signResponse('deny', '') },
        SIGNED,
        ctx,
      ),
    );
    expect(error.getStatus()).toBe(410);
    expect(error.code).toBe(ErrorCode.CHALLENGE_EXPIRED);
  });

  it('already answered (double tap / second phone) -> 409 with the final status', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({ kind: 'answered', status: 'approved' });
    const error = await caught(
      s.service.respond(
        signer,
        CID,
        {
          decision: 'approve',
          number: '47',
          signature: signResponse('approve', '47'),
        },
        SIGNED,
        ctx,
      ),
    );
    expect(error.getStatus()).toBe(409);
    expect(error.code).toBe(ErrorCode.CHALLENGE_ALREADY_ANSWERED);
    expect(error.details).toEqual({ status: 'approved' });
  });

  it('vanished between read and answer -> 404', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({ kind: 'not_found' });
    expect(
      (
        await caught(
          s.service.respond(
            signer,
            CID,
            { decision: 'deny', signature: signResponse('deny', '') },
            SIGNED,
            ctx,
          ),
        )
      ).code,
    ).toBe(ErrorCode.CHALLENGE_NOT_FOUND);
  });

  it('deny -> denied; the number is not part of the signed message; denial counted', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({ kind: 'ok', status: 'denied' });
    const result = await s.service.respond(
      signer,
      CID,
      { decision: 'deny', number: '99', signature: signResponse('deny', '') },
      SIGNED,
      ctx,
    );
    expect(result.status).toBe('denied');
    expect(s.store.respond).toHaveBeenCalledWith(
      USER,
      CID,
      'deny',
      '',
      DEVICE,
      expect.any(Number),
    );
    expect(audited(s, AuditEvent.CHALLENGE_DENIED)).toHaveLength(1);
    expect(s.fatigue.recordDenial).toHaveBeenCalledWith(USER, ctx);
  });

  it('not_me -> cancels other open challenges, locks + alerts (fatigue service)', async () => {
    const s = setup();
    s.store.respond.mockResolvedValue({ kind: 'ok', status: 'not_me' });
    s.store.openIds.mockResolvedValue(['other-1', 'other-2']);
    const result = await s.service.respond(
      signer,
      CID,
      { decision: 'not_me', signature: signResponse('not_me', '') },
      SIGNED,
      ctx,
    );
    expect(result.status).toBe('not_me');
    expect(s.store.finish).toHaveBeenCalledWith(
      USER,
      'other-1',
      'cancelled',
      expect.any(Number),
    );
    expect(s.store.finish).toHaveBeenCalledWith(
      USER,
      'other-2',
      'cancelled',
      expect.any(Number),
    );
    expect(audited(s, AuditEvent.CHALLENGE_NOT_ME)).toHaveLength(1);
    expect(audited(s, AuditEvent.CHALLENGE_CANCELLED)).toHaveLength(2);
    expect(s.fatigue.reportNotMe).toHaveBeenCalledWith(
      expect.objectContaining({ id: CID }),
      ctx,
    );
  });
});

describe('ChallengesService requester side (poll token)', () => {
  it('unknown token -> 404', async () => {
    const s = setup();
    s.store.findByPollToken.mockResolvedValue(null);
    expect(
      (await caught(s.service.statusByPollToken('x'.repeat(43), ctx))).code,
    ).toBe(ErrorCode.CHALLENGE_NOT_FOUND);
  });

  it('pending -> number + expiry for the waiting screen', async () => {
    const s = setup();
    const status = await s.service.statusByPollToken('x'.repeat(43), ctx);
    expect(status).toMatchObject({ status: 'pending', number: '47' });
    expect((status as { expiresIn: number }).expiresIn).toBeGreaterThan(100);
  });

  it('approved device_registration -> registration ticket (approved_device) exactly once', async () => {
    const s = setup();
    s.store.findByPollToken.mockResolvedValue(
      challenge({ status: 'approved' }),
    );
    const first = await s.service.statusByPollToken('x'.repeat(43), ctx);
    expect(first).toMatchObject({
      status: 'approved',
      registrationTicket: 't'.repeat(43),
    });
    expect(s.tickets.issue).toHaveBeenCalledWith(USER, 'approved_device');
    s.store.markTicketIssued.mockResolvedValue(false);
    expect(await s.service.statusByPollToken('x'.repeat(43), ctx)).toEqual({
      status: 'completed',
    });
    expect(s.tickets.issue).toHaveBeenCalledTimes(1);
  });

  it('approved login_admin challenge never yields a device ticket', async () => {
    const s = setup();
    s.store.findByPollToken.mockResolvedValue(
      challenge({ status: 'approved', type: 'login_admin' }),
    );
    expect(await s.service.statusByPollToken('x'.repeat(43), ctx)).toEqual({
      status: 'completed',
    });
    expect(s.tickets.issue).not.toHaveBeenCalled();
  });

  it.each([
    ['denied', 'denied'],
    ['not_me', 'denied'],
    ['failed', 'failed'],
    ['cancelled', 'cancelled'],
  ] as const)('%s -> requester sees %s', async (status, shown) => {
    const s = setup();
    s.store.findByPollToken.mockResolvedValue(challenge({ status }));
    expect(await s.service.statusByPollToken('x'.repeat(43), ctx)).toEqual({
      status: shown,
    });
  });

  it('timed out -> expired', async () => {
    const s = setup();
    s.store.findByPollToken.mockResolvedValue(
      challenge({ expiresAt: Date.now() - 10 }),
    );
    expect(await s.service.statusByPollToken('x'.repeat(43), ctx)).toEqual({
      status: 'expired',
    });
  });

  it('cancel -> cancelled + audit; second cancel reports the current status', async () => {
    const s = setup();
    expect(await s.service.cancelByPollToken('x'.repeat(43), ctx)).toEqual({
      status: 'cancelled',
    });
    expect(
      audited(s, AuditEvent.CHALLENGE_CANCELLED)[0]?.metadata,
    ).toMatchObject({ reason: 'requester_cancelled' });
    s.store.finish.mockResolvedValue(false);
    s.store.findByPollToken.mockResolvedValue(
      challenge({ status: 'cancelled' }),
    );
    expect(await s.service.cancelByPollToken('x'.repeat(43), ctx)).toEqual({
      status: 'cancelled',
    });
  });

  it('cancel with an unknown token -> 404', async () => {
    const s = setup();
    s.store.findByPollToken.mockResolvedValue(null);
    expect(
      (await caught(s.service.cancelByPollToken('x'.repeat(43), ctx))).code,
    ).toBe(ErrorCode.CHALLENGE_NOT_FOUND);
  });
});
