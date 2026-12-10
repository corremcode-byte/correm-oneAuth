import { HttpStatus } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { sha256 } from '../common/crypto.js';
import { ApiError, ErrorCode } from '../common/errors.js';
import { DEFAULT_POLICIES } from '../policies/policy.schema.js';
import {
  AssistedRecoveryService,
  generateRecoveryTicket,
  RECOVERY_TICKET_LENGTH,
} from './assisted-recovery.service.js';

const USER = '01900000-0000-7000-8000-000000000001';
const ADMIN = '01900000-0000-7000-8000-0000000000a1';
const REQ = '01900000-0000-7000-8000-0000000000f1';
const ctx = { ip: '203.0.113.9', requestId: 'r', userAgent: 'ua' };
const admin = {
  userId: ADMIN,
  deviceId: '01900000-0000-7000-8000-0000000000d9',
  email: 'boss@example.com',
  role: 'superadmin' as const,
  scope: 'app',
  tokenId: 'jti',
};
const HOUR = 3_600_000;

function request(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: REQ,
    userId: USER,
    status: 'pending',
    requestedAt: new Date(now - 25 * HOUR),
    delayUntil: new Date(now - HOUR),
    expiresAt: new Date(now + 100 * HOUR),
    reason: null,
    notes: null,
    decidedBy: null,
    decidedAt: null,
    ip: '203.0.113.9',
    cancelTokenHash: 'h',
    ticketHash: null,
    ticketExpiresAt: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: new Date(now - 25 * HOUR),
    updatedAt: new Date(now - 25 * HOUR),
    ...overrides,
  };
}

function setup() {
  const prisma = {
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: USER,
        email: 'ana@example.com',
        status: 'active',
      }),
      findMany: vi.fn().mockResolvedValue([{ email: 'boss@example.com' }]),
    },
    recoveryRequest: {
      updateManyAndReturn: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...request(), ...args.data, id: REQ }),
      ),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmail: vi.fn().mockResolvedValue(undefined),
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  const policies = { get: vi.fn().mockResolvedValue(DEFAULT_POLICIES) };
  const values: Record<string, string> = {
    PASSWORD_PEPPER: Buffer.alloc(32, 9).toString('base64'),
    PUBLIC_BASE_URL: 'https://api.example.com/',
  };
  const service = new AssistedRecoveryService(
    prisma as never,
    audit as never,
    notifications as never,
    policies as never,
    { get: (k: string) => values[k] } as never,
  );
  return { service, prisma, audit, notifications, policies };
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('generateRecoveryTicket', () => {
  it('is 4 groups of 5 Crockford base32 chars (100 bits), different every time', () => {
    const a = generateRecoveryTicket();
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    expect(a.replace(/-/g, '')).toHaveLength(RECOVERY_TICKET_LENGTH);
    expect(
      new Set(Array.from({ length: 50 }, generateRecoveryTicket)).size,
    ).toBe(50);
  });
});

describe('AssistedRecoveryService', () => {
  it('cancelUrl puts the token in the fragment (never sent to servers)', () => {
    expect(setup().service.cancelUrl('T')).toBe(
      'https://api.example.com/auth/recovery/cancel#token=T',
    );
  });

  it('hashTicket normalises separators and look-alikes', () => {
    const { service } = setup();
    expect(service.hashTicket('abcde-fghjk-mnpq0-rstvw')).toBe(
      service.hashTicket('ABCDEFGHJKMNPQORSTVW'),
    );
  });

  describe('request (anonymous)', () => {
    it('active user, nothing open -> pending request with delay, user + admins emailed, audited', async () => {
      const s = setup();
      const result = s.service.request(
        { email: 'ana@example.com', reason: 'lost it' },
        ctx,
      );
      expect(result.status).toBe('request_received');
      await result.done;
      const data = s.prisma.recoveryRequest.create.mock.calls[0]?.[0].data as {
        delayUntil: Date;
        requestedAt: Date;
        expiresAt: Date;
        cancelTokenHash: string;
        reason: string;
      };
      expect(data.delayUntil.getTime() - data.requestedAt.getTime()).toBe(
        24 * HOUR,
      );
      expect(data.expiresAt.getTime() - data.requestedAt.getTime()).toBe(
        168 * HOUR,
      );
      expect(data.reason).toBe('lost it');
      expect(data.cancelTokenHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const userMail = s.notifications.sendEmailBestEffort.mock.calls.find(
        (call) => call[1] === 'assisted_recovery_requested',
      );
      const cancelUrl = (userMail?.[2] as { cancelUrl: string }).cancelUrl;
      const token = cancelUrl.split('#token=')[1] as string;
      expect(sha256(token)).toBe(data.cancelTokenHash); // only the hash is stored
      expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'boss@example.com',
        'assisted_recovery_admin',
        expect.objectContaining({
          userEmail: 'ana@example.com',
          ip: '203.0.113.9',
        }),
      );
      expect(s.prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role: 'superadmin', status: 'active', id: { not: USER } },
        }),
      );
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_REQUESTED,
          result: 'success',
          targetId: USER,
        }),
      );
    });

    it('unknown / disabled account -> same answer, nothing created, failure audit without the email', async () => {
      const s = setup();
      s.prisma.user.findUnique.mockResolvedValueOnce(null);
      const result = s.service.request({ email: 'ghost@example.com' }, ctx);
      expect(result.status).toBe('request_received');
      await result.done;
      expect(s.prisma.recoveryRequest.create).not.toHaveBeenCalled();
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      expect(JSON.stringify(s.audit.record.mock.calls)).not.toContain('ghost@');
    });

    it('duplicate while one is open -> no second request, no emails', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findFirst.mockResolvedValue({ id: REQ });
      await s.service.request({ email: 'ana@example.com' }, ctx).done;
      expect(s.prisma.recoveryRequest.create).not.toHaveBeenCalled();
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          result: 'denied',
          metadata: expect.objectContaining({ reason: 'already_open' }),
        }),
      );
    });

    it('race on the one-open-per-user index -> treated as duplicate', async () => {
      const s = setup();
      s.prisma.recoveryRequest.create.mockRejectedValueOnce(new Error('P2002'));
      await s.service.request({ email: 'ana@example.com' }, ctx).done;
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
    });

    it('a crash in the background work is logged, never thrown to the caller', async () => {
      const s = setup();
      s.prisma.user.findUnique.mockRejectedValueOnce(new Error('db down'));
      await expect(
        s.service.request({ email: 'ana@example.com' }, ctx).done,
      ).resolves.toBeUndefined();
    });
  });

  describe('cancel', () => {
    it.each(['', 'short', 'x'.repeat(43) + '!', 'a'.repeat(44)])(
      'malformed token %j -> not_open without a DB lookup',
      async (token) => {
        const s = setup();
        expect(await s.service.cancelByToken(token, ctx)).toBe('not_open');
        expect(s.prisma.recoveryRequest.findUnique).not.toHaveBeenCalled();
      },
    );

    it('valid token of an open request -> cancelled, audited, user emailed', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(request());
      const token = 'A'.repeat(43);
      expect(await s.service.cancelByToken(token, ctx)).toBe('cancelled');
      expect(s.prisma.recoveryRequest.findUnique).toHaveBeenCalledWith({
        where: { cancelTokenHash: sha256(token) },
      });
      expect(s.prisma.recoveryRequest.updateMany).toHaveBeenCalledWith({
        where: { id: REQ, status: { in: ['pending', 'approved'] } },
        data: { status: 'cancelled', cancelledAt: expect.any(Date) },
      });
      expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'ana@example.com',
        'assisted_recovery_cancelled',
        expect.objectContaining({ by: 'user' }),
      );
    });

    it('already decided -> not_open, nothing emailed', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(
        request({ status: 'rejected' }),
      );
      s.prisma.recoveryRequest.updateMany.mockResolvedValue({ count: 0 });
      expect(await s.service.cancelByToken('A'.repeat(43), ctx)).toBe(
        'not_open',
      );
      expect(s.notifications.sendEmailBestEffort).not.toHaveBeenCalled();
    });

    it('from a device: own request only (404 otherwise), 409 when no longer open', async () => {
      const s = setup();
      expect(
        (await caught(s.service.cancelByDevice(admin, REQ, ctx))).getStatus(),
      ).toBe(404);
      s.prisma.recoveryRequest.findFirst.mockResolvedValue(
        request({ userId: ADMIN }),
      );
      s.prisma.recoveryRequest.updateMany.mockResolvedValueOnce({ count: 0 });
      expect(
        (await caught(s.service.cancelByDevice(admin, REQ, ctx))).code,
      ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
      await expect(s.service.cancelByDevice(admin, REQ, ctx)).resolves.toEqual({
        status: 'cancelled',
      });
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_REQUEST_CANCELLED,
          actorType: 'user',
          deviceId: admin.deviceId,
        }),
      );
    });
  });

  describe('approve / reject', () => {
    it('approve after the delay -> approved, ticket emailed (body only), only its hash stored', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(request());
      s.prisma.recoveryRequest.updateManyAndReturn
        .mockResolvedValueOnce([]) // lazy expiry: pending
        .mockResolvedValueOnce([]) // lazy expiry: approved
        .mockImplementationOnce((args: { data: Record<string, unknown> }) =>
          Promise.resolve([{ ...request(), ...args.data }]),
        );
      const view = await s.service.approve(
        admin,
        REQ,
        'ID checked by video call',
        ctx,
      );
      expect(view.status).toBe('approved');
      const mail = s.notifications.sendEmail.mock.calls[0] as [
        string,
        string,
        { ticket: string; expiresAt: string },
      ];
      expect(mail[0]).toBe('ana@example.com');
      expect(mail[1]).toBe('assisted_recovery_approved');
      const update = s.prisma.recoveryRequest.updateManyAndReturn.mock
        .calls[2]?.[0] as {
        where: object;
        data: {
          ticketHash: string;
          ticketExpiresAt: Date;
          decidedBy: string;
          notes: string;
        };
      };
      expect(update.where).toEqual({ id: REQ, status: 'pending' });
      expect(update.data.ticketHash).toBe(s.service.hashTicket(mail[2].ticket));
      expect(update.data.decidedBy).toBe(ADMIN);
      expect(update.data.notes).toBe('ID checked by video call');
      expect(
        update.data.ticketExpiresAt.getTime() - Date.now(),
      ).toBeGreaterThan(47 * HOUR);
      expect(JSON.stringify(s.audit.record.mock.calls)).not.toContain(
        mail[2].ticket,
      );
    });

    it('approve before delay_until -> 409 RECOVERY_DELAY_NOT_ELAPSED with the time', async () => {
      const s = setup();
      const delayUntil = new Date(Date.now() + 2 * HOUR);
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(
        request({ delayUntil }),
      );
      const error = await caught(s.service.approve(admin, REQ, undefined, ctx));
      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(error.code).toBe(ErrorCode.RECOVERY_DELAY_NOT_ELAPSED);
      expect(error.details).toEqual({ delayUntil: delayUntil.toISOString() });
      expect(s.notifications.sendEmail).not.toHaveBeenCalled();
    });

    it.each(['approved', 'rejected', 'expired', 'completed', 'cancelled'])(
      'approve a %s request -> 409 INVALID_STATE_TRANSITION',
      async (status) => {
        const s = setup();
        s.prisma.recoveryRequest.findUnique.mockResolvedValue(
          request({ status }),
        );
        expect(
          (await caught(s.service.approve(admin, REQ, undefined, ctx))).code,
        ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
      },
    );

    it('a superadmin cannot decide their own request (403), unknown id -> 404', async () => {
      const s = setup();
      expect(
        (
          await caught(s.service.approve(admin, REQ, undefined, ctx))
        ).getStatus(),
      ).toBe(404);
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(
        request({ userId: ADMIN }),
      );
      const error = await caught(s.service.reject(admin, REQ, undefined, ctx));
      expect(error.getStatus()).toBe(403);
      expect(error.code).toBe(ErrorCode.CANNOT_MODIFY_SELF);
    });

    it('approve when the account was disabled meanwhile -> 409', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(request());
      s.prisma.user.findUnique.mockResolvedValue({
        email: 'ana@example.com',
        status: 'disabled',
      });
      expect(
        (await caught(s.service.approve(admin, REQ, undefined, ctx))).code,
      ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
    });

    it('double approve race: the conditional update wins once -> the loser gets 409', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(request());
      // all updateManyAndReturn calls return [] -> no row updated
      expect(
        (await caught(s.service.approve(admin, REQ, undefined, ctx))).code,
      ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
      expect(s.notifications.sendEmail).not.toHaveBeenCalled();
    });

    it('reject a pending or approved request -> rejected + email; a closed one -> 409', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(
        request({ status: 'approved' }),
      );
      s.prisma.recoveryRequest.updateManyAndReturn
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockImplementationOnce((args: { data: Record<string, unknown> }) =>
          Promise.resolve([{ ...request(), ...args.data }]),
        );
      expect(
        (await s.service.reject(admin, REQ, 'no answer on the phone', ctx))
          .status,
      ).toBe('rejected');
      expect(s.notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'ana@example.com',
        'assisted_recovery_rejected',
        expect.any(Object),
      );
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(
        request({ status: 'completed' }),
      );
      expect(
        (await caught(s.service.reject(admin, REQ, undefined, ctx))).code,
      ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
    });

    it('lazy expiry before a decision is audited per expired row', async () => {
      const s = setup();
      s.prisma.recoveryRequest.updateManyAndReturn.mockResolvedValueOnce([
        { id: REQ, userId: USER },
      ]);
      s.prisma.recoveryRequest.findUnique.mockResolvedValue(
        request({ status: 'expired' }),
      );
      expect(
        (await caught(s.service.approve(admin, REQ, undefined, ctx))).code,
      ).toBe(ErrorCode.INVALID_STATE_TRANSITION);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_REQUEST_EXPIRED,
          targetId: REQ,
          metadata: { userId: USER, previousStatus: 'pending' },
        }),
      );
    });
  });

  describe('tickets', () => {
    it('findApprovedByTicket: wrong length -> null without a lookup; otherwise only approved + unexpired', async () => {
      const s = setup();
      expect(
        await s.service.findApprovedByTicket(USER, 'ABCDE-FGHJK'),
      ).toBeNull();
      expect(s.prisma.recoveryRequest.findFirst).not.toHaveBeenCalled();
      s.prisma.recoveryRequest.findFirst.mockResolvedValue({ id: REQ });
      const ticket = 'ABCDE-FGHJK-MNPQR-STVWX';
      expect(await s.service.findApprovedByTicket(USER, ticket)).toBe(REQ);
      expect(s.prisma.recoveryRequest.findFirst).toHaveBeenCalledWith({
        where: {
          userId: USER,
          ticketHash: s.service.hashTicket(ticket),
          status: 'approved',
          ticketExpiresAt: { gt: expect.any(Date) },
        },
        select: { id: true },
      });
    });

    it('consumeTicket: single use (approved -> completed), audited; second use false', async () => {
      const s = setup();
      expect(await s.service.consumeTicket(REQ, USER, ctx)).toBe(true);
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: AuditEvent.RECOVERY_REQUEST_COMPLETED,
        }),
      );
      s.prisma.recoveryRequest.updateMany.mockResolvedValue({ count: 0 });
      expect(await s.service.consumeTicket(REQ, USER, ctx)).toBe(false);
    });
  });

  describe('reads', () => {
    it('listForUser exposes no hashes, notes or ip', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findMany.mockResolvedValue([
        request({
          notes: 'secret admin note',
          ticketHash: 'x',
          ticketExpiresAt: new Date(),
        }),
      ]);
      const [view] = await s.service.listForUser(USER);
      expect(Object.keys(view ?? {}).sort()).toEqual(
        [
          'decidedAt',
          'delayUntil',
          'expiresAt',
          'id',
          'requestedAt',
          'status',
          'ticketExpiresAt',
        ].sort(),
      );
    });

    it('adminList: canApprove only for pending after the delay; cursor pagination', async () => {
      const s = setup();
      s.prisma.recoveryRequest.findMany.mockResolvedValue([
        {
          ...request(),
          user: { id: USER, email: 'ana@example.com', status: 'active' },
        },
        {
          ...request({ id: 'b', delayUntil: new Date(Date.now() + HOUR) }),
          user: { id: USER, email: 'ana@example.com', status: 'active' },
        },
        {
          ...request({ id: 'c' }),
          user: { id: USER, email: 'x', status: 'active' },
        },
      ]);
      const page = await s.service.adminList({ limit: 2 });
      expect(page.items.map((i) => i.canApprove)).toEqual([true, false]);
      expect(page.nextCursor).toBe('b');
      expect(s.prisma.recoveryRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 3, orderBy: { id: 'desc' } }),
      );
    });
  });
});
