import type { Redis } from 'ioredis';
import type { PrismaService } from '../prisma/prisma.service.js';
import { HEALTH_CHECK_TIMEOUT_MS, HealthService } from './health.service.js';

function makeService(opts: {
  db: () => Promise<unknown>;
  redis: () => Promise<unknown>;
}) {
  const prisma = { $queryRaw: vi.fn(opts.db) } as unknown as PrismaService;
  const redis = { ping: vi.fn(opts.redis) } as unknown as Redis;
  return new HealthService(prisma, redis);
}

describe('HealthService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports ok when database and redis are up', async () => {
    const service = makeService({
      db: () => Promise.resolve([{ '?column?': 1 }]),
      redis: () => Promise.resolve('PONG'),
    });
    const report = await service.check();
    expect(report.status).toBe('ok');
    expect(report.checks.database.status).toBe('up');
    expect(report.checks.redis.status).toBe('up');
    expect(typeof report.uptimeSeconds).toBe('number');
    expect(new Date(report.timestamp).toString()).not.toBe('Invalid Date');
  });

  it('reports error + generic reason when the database is unreachable', async () => {
    const service = makeService({
      db: () =>
        Promise.reject(
          new Error(
            'connect ECONNREFUSED 10.0.0.5:5432 user=oneauth password=pw',
          ),
        ),
      redis: () => Promise.resolve('PONG'),
    });
    const report = await service.check();
    expect(report.status).toBe('error');
    expect(report.checks.database).toMatchObject({
      status: 'down',
      error: 'unreachable',
    });
    expect(report.checks.redis.status).toBe('up');
    // No internal details may leak into the public report.
    expect(JSON.stringify(report)).not.toMatch(
      /ECONNREFUSED|10\.0\.0\.5|password/,
    );
  });

  it('reports error when redis is down', async () => {
    const service = makeService({
      db: () => Promise.resolve([]),
      redis: () => Promise.reject(new Error("Stream isn't writeable")),
    });
    const report = await service.check();
    expect(report.status).toBe('error');
    expect(report.checks.redis).toMatchObject({
      status: 'down',
      error: 'unreachable',
    });
  });

  it('marks a hanging dependency as timeout instead of hanging the request', async () => {
    vi.useFakeTimers();
    const service = makeService({
      db: () => new Promise(() => undefined), // never settles
      redis: () => Promise.resolve('PONG'),
    });
    const pending = service.check();
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS + 1);
    const report = await pending;
    expect(report.status).toBe('error');
    expect(report.checks.database).toMatchObject({
      status: 'down',
      error: 'timeout',
    });
  });

  it('runs both checks in parallel', async () => {
    vi.useFakeTimers();
    const slow = () =>
      new Promise((resolve) => setTimeout(() => resolve('ok'), 1_000));
    const service = makeService({ db: slow, redis: slow });
    const pending = service.check();
    await vi.advanceTimersByTimeAsync(1_000);
    const report = await pending;
    expect(report.status).toBe('ok');
  });
});
