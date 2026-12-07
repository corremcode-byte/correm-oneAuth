import { Logger } from '@nestjs/common';
import { AuditService, decodeCursor } from './audit.service.js';
import { REDACTED } from './sanitize.js';

const ACTOR = '01900000-0000-7000-8000-000000000001';
const TARGET = '01900000-0000-7000-8000-000000000002';
const DEVICE = '01900000-0000-7000-8000-000000000003';

function setup() {
  const prisma = {
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
  return { prisma, service: new AuditService(prisma as never) };
}

function row(i: number, occurredAt: Date) {
  return {
    id: `01900000-0000-7000-8000-${String(i).padStart(12, '0')}`,
    occurredAt,
    eventType: 'auth.login',
    result: 'success',
    actorType: 'user',
    actorId: ACTOR,
    targetType: null,
    targetId: null,
    deviceId: null,
    applicationId: null,
    ip: '203.0.113.1',
    requestId: 'req-1',
    metadata: { reason: 'ok' },
  };
}

function cursorOf(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('AuditService.record', () => {
  it('inserts the event with sanitised metadata, normalised ids and request context', async () => {
    const { prisma, service } = setup();
    await service.record({
      eventType: 'auth.login' as never,
      result: 'failure',
      actorType: 'user',
      actorId: ACTOR.toUpperCase(),
      targetType: 'user',
      targetId: 'not-a-uuid',
      deviceId: DEVICE,
      ctx: { ip: '203.0.113.9', requestId: 'req-abc', userAgent: 'Mobile/1.0' },
      metadata: {
        reason: 'bad_password',
        password: 'hunter2',
        nested: { otp: '123456' },
      },
    });

    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const { data } = prisma.auditLog.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(data).toEqual({
      eventType: 'auth.login',
      result: 'failure',
      actorType: 'user',
      actorId: ACTOR,
      targetType: 'user',
      targetId: null,
      deviceId: DEVICE,
      applicationId: null,
      ip: '203.0.113.9',
      requestId: 'req-abc',
      metadata: {
        reason: 'bad_password',
        password: REDACTED,
        nested: { otp: REDACTED },
        userAgent: 'Mobile/1.0',
      },
    });
    expect(JSON.stringify(data)).not.toContain('hunter2');
    expect(JSON.stringify(data)).not.toContain('123456');
  });

  it('uses nulls / empty metadata when optional fields are missing', async () => {
    const { prisma, service } = setup();
    await service.record({
      eventType: 'x' as never,
      result: 'success',
      actorType: 'system',
    });
    const { data } = prisma.auditLog.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(data).toMatchObject({
      actorId: null,
      targetType: null,
      targetId: null,
      deviceId: null,
      ip: null,
      requestId: null,
      metadata: {},
    });
  });

  it('never throws when the insert fails, and logs without metadata', async () => {
    const { prisma, service } = setup();
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    prisma.auditLog.create.mockRejectedValue(
      Object.assign(new Error('db down: secret details'), { name: 'DbError' }),
    );
    await expect(
      service.record({
        eventType: 'auth.login' as never,
        result: 'success',
        actorType: 'user',
        metadata: { reason: 'visible-only-in-metadata' },
      }),
    ).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to write audit event auth.login: DbError',
    );
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).not.toContain('visible-only-in-metadata');
    expect(logged).not.toContain('secret details');
  });

  it('never throws when a non-Error is rejected', async () => {
    const { prisma, service } = setup();
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    prisma.auditLog.create.mockRejectedValue('boom');
    await expect(
      service.record({
        eventType: 'x' as never,
        result: 'success',
        actorType: 'user',
      }),
    ).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to write audit event x: unknown error',
    );
  });
});

describe('AuditService.list', () => {
  it('without filters: empty where, newest first, takes limit + 1', async () => {
    const { prisma, service } = setup();
    const result = await service.list({ limit: 20 });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 21,
    });
    expect(result).toEqual({ items: [], nextCursor: null });
  });

  it('builds where from every filter', async () => {
    const { prisma, service } = setup();
    const from = new Date('2026-01-01T00:00:00Z');
    const to = new Date('2026-02-01T00:00:00Z');
    await service.list({
      limit: 5,
      eventType: 'auth.login',
      actorId: ACTOR,
      targetId: TARGET,
      result: 'failure',
      from,
      to,
    });
    expect(prisma.auditLog.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        eventType: 'auth.login',
        actorId: ACTOR,
        targetId: TARGET,
        result: 'failure',
        occurredAt: { gte: from, lt: to },
      },
    });
  });

  it('supports only "from" or only "to"', async () => {
    const { prisma, service } = setup();
    const from = new Date('2026-01-01T00:00:00Z');
    await service.list({ limit: 5, from });
    expect(prisma.auditLog.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { occurredAt: { gte: from } },
    });
    await service.list({ limit: 5, to: from });
    expect(prisma.auditLog.findMany.mock.calls[1]?.[0]).toMatchObject({
      where: { occurredAt: { lt: from } },
    });
  });

  it('returns a page of mapped items and a cursor that roundtrips into the next query', async () => {
    const { prisma, service } = setup();
    const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
    prisma.auditLog.findMany.mockResolvedValueOnce([
      row(3, t(3)),
      row(2, t(2)),
      row(1, t(1)),
    ]);

    const first = await service.list({ limit: 2, eventType: 'auth.login' });
    expect(first.items).toHaveLength(2);
    expect(first.items[0]).toEqual({
      ...row(3, t(3)),
      occurredAt: t(3).toISOString(),
    });
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(first.nextCursor as string)).toEqual({
      o: t(2).toISOString(),
      i: row(2, t(2)).id,
    });

    prisma.auditLog.findMany.mockResolvedValueOnce([row(1, t(1))]);
    const second = await service.list({
      limit: 2,
      eventType: 'auth.login',
      cursor: first.nextCursor as string,
    });
    expect(prisma.auditLog.findMany.mock.calls[1]?.[0]).toEqual({
      where: {
        AND: [
          { eventType: 'auth.login' },
          {
            OR: [
              { occurredAt: { lt: t(2) } },
              { occurredAt: t(2), id: { lt: row(2, t(2)).id } },
            ],
          },
        ],
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
  });

  it('exactly limit rows -> no next cursor', async () => {
    const { prisma, service } = setup();
    prisma.auditLog.findMany.mockResolvedValueOnce([
      row(2, new Date()),
      row(1, new Date()),
    ]);
    expect((await service.list({ limit: 2 })).nextCursor).toBeNull();
  });

  it('ignores an undecodable cursor (first page)', async () => {
    const { prisma, service } = setup();
    await service.list({ limit: 2, cursor: 'garbage!!' });
    expect(prisma.auditLog.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {},
    });
  });
});

describe('decodeCursor', () => {
  it('decodes a valid cursor', () => {
    expect(
      decodeCursor(cursorOf({ o: '2026-01-01T00:00:00.000Z', i: ACTOR })),
    ).toEqual({
      o: '2026-01-01T00:00:00.000Z',
      i: ACTOR,
    });
  });

  it.each([
    ['not base64 json', 'garbage!!'],
    ['empty', ''],
    ['json array', cursorOf([1, 2])],
    ['json null', cursorOf(null)],
    ['missing id', cursorOf({ o: '2026-01-01T00:00:00.000Z' })],
    ['numeric date', cursorOf({ o: 123, i: ACTOR })],
    ['invalid date', cursorOf({ o: 'yesterday', i: ACTOR })],
    [
      'non-uuid id',
      cursorOf({ o: '2026-01-01T00:00:00.000Z', i: "x' OR 1=1" }),
    ],
  ])('rejects %s', (_label, cursor) => {
    expect(decodeCursor(cursor)).toBeNull();
  });
});
