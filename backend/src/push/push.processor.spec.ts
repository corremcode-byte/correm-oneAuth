import { UnrecoverableError } from 'bullmq';
import { AuditEvent } from '../audit/audit-events.js';
import { PushProcessor } from './push.processor.js';
import type { PushResult } from './push.types.js';

const JOB_DATA = { challengeId: 'c1', userId: 'u1', deviceId: 'd1' };

function job(attemptsMade = 0, attempts = 4) {
  return {
    id: 'j1',
    data: JOB_DATA,
    attemptsMade,
    opts: { attempts },
  } as never;
}

function setup(result: PushResult = { kind: 'ok', providerMessageId: 'm1' }) {
  const fcm = {
    provider: 'fcm',
    send: vi.fn().mockResolvedValue(result),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const store = {
    get: vi
      .fn()
      .mockResolvedValue({
        id: 'c1',
        status: 'pending',
        expiresAt: Date.now() + 60_000,
      }),
  };
  const prisma = {
    device: {
      findUnique: vi
        .fn()
        .mockResolvedValue({
          status: 'active',
          userId: 'u1',
          pushProvider: 'fcm',
          pushToken: 'tok-1',
        }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const processor = new PushProcessor(
    { fcm } as never,
    store as never,
    prisma as never,
    audit as never,
  );
  return { processor, fcm, store, prisma, audit };
}

describe('PushProcessor', () => {
  it('sends to the token looked up at send time; audits push.sent (no token in audit)', async () => {
    const s = setup();
    expect(await s.processor.process(job())).toBe('sent');
    expect(s.fcm.send).toHaveBeenCalledWith('tok-1', {
      challengeId: 'c1',
      expiresAt: expect.any(Number) as number,
    });
    const event = s.audit.record.mock.calls[0]?.[0] as {
      eventType: string;
      metadata: unknown;
    };
    expect(event.eventType).toBe(AuditEvent.PUSH_SENT);
    expect(event.metadata).toEqual({ provider: 'fcm', attempt: 1 });
    expect(JSON.stringify(s.audit.record.mock.calls)).not.toContain('tok-1');
  });

  it.each([
    [
      'answered',
      { id: 'c1', status: 'approved', expiresAt: Date.now() + 60_000 },
    ],
    ['expired', { id: 'c1', status: 'pending', expiresAt: Date.now() - 1 }],
    ['gone', null],
  ])('challenge %s -> skipped, nothing sent', async (_n, challenge) => {
    const s = setup();
    s.store.get.mockResolvedValue(challenge);
    expect(await s.processor.process(job())).toBe('skipped_not_pending');
    expect(s.fcm.send).not.toHaveBeenCalled();
  });

  it.each([
    [
      'revoked',
      { status: 'revoked', userId: 'u1', pushProvider: 'fcm', pushToken: 't' },
    ],
    [
      'other user',
      { status: 'active', userId: 'u2', pushProvider: 'fcm', pushToken: 't' },
    ],
    [
      'no token',
      { status: 'active', userId: 'u1', pushProvider: null, pushToken: null },
    ],
    ['missing', null],
  ])('device %s -> skipped', async (_n, device) => {
    const s = setup();
    s.prisma.device.findUnique.mockResolvedValue(device);
    expect(await s.processor.process(job())).toBe('skipped_no_token');
    expect(s.fcm.send).not.toHaveBeenCalled();
  });

  it('invalid token -> cleared only if unchanged, audited, job completes (no retry)', async () => {
    const s = setup({ kind: 'invalid_token', reason: 'UNREGISTERED' });
    expect(await s.processor.process(job())).toBe('token_invalidated');
    expect(s.prisma.device.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', pushToken: 'tok-1' },
      data: { pushToken: null, pushProvider: null },
    });
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.DEVICE_PUSH_TOKEN_INVALIDATED,
        metadata: { provider: 'fcm', reason: 'UNREGISTERED', cleared: 1 },
      }),
    );
  });

  it('retryable failure -> throws a normal Error so BullMQ retries; audit only on the last attempt', async () => {
    const s = setup({ kind: 'retryable', reason: 'UNAVAILABLE' });
    await expect(s.processor.process(job(0, 4))).rejects.not.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(s.audit.record).not.toHaveBeenCalled();
    await expect(s.processor.process(job(3, 4))).rejects.toThrow('UNAVAILABLE');
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuditEvent.PUSH_FAILED,
        metadata: {
          provider: 'fcm',
          reason: 'UNAVAILABLE',
          attempt: 4,
          final: true,
        },
      }),
    );
  });

  it('fatal failure -> UnrecoverableError (no retries), audited', async () => {
    const s = setup({ kind: 'fatal', reason: 'INVALID_ARGUMENT' });
    await expect(s.processor.process(job())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(s.prisma.device.updateMany).not.toHaveBeenCalled();
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: AuditEvent.PUSH_FAILED }),
    );
  });

  it('provider not configured (APNs device, no APNs gateway) -> UnrecoverableError', async () => {
    const s = setup();
    s.prisma.device.findUnique.mockResolvedValue({
      status: 'active',
      userId: 'u1',
      pushProvider: 'apns',
      pushToken: 'apns-tok',
    });
    await expect(s.processor.process(job())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          reason: 'provider_not_configured',
        }) as unknown,
      }),
    );
  });

  it('closes gateways on shutdown; worker events never throw', async () => {
    const s = setup();
    await s.processor.onModuleDestroy();
    expect(s.fcm.close).toHaveBeenCalled();
    expect(() => s.processor.onFailed(undefined, new Error('x'))).not.toThrow();
    expect(() => s.processor.onError(new Error('x'))).not.toThrow();
    expect(() => s.processor.onError(new Error('x'))).not.toThrow();
  });
});
