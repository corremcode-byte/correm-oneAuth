import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

/** The custom Lua command is mocked directly; its semantics are covered in fixed-window.spec.ts. */
function setup() {
  const oneauthFixedWindow = vi.fn();
  const redis = {
    oneauthFixedWindow,
    defineCommand: vi.fn(),
  } as unknown as Redis;
  const warn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  return {
    storage: new RedisThrottlerStorage(redis),
    oneauthFixedWindow,
    warn,
  };
}

describe('RedisThrottlerStorage', () => {
  it('maps the window result to the throttler record (ms -> s, rounded up)', async () => {
    const { storage, oneauthFixedWindow } = setup();
    oneauthFixedWindow.mockResolvedValue([3, 1_500, 0, 0]);
    await expect(
      storage.increment('1.2.3.4', 60_000, 100, 60_000, 'default'),
    ).resolves.toEqual({
      totalHits: 3,
      timeToExpire: 2,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('reports a block with the remaining block time in seconds', async () => {
    const { storage, oneauthFixedWindow } = setup();
    oneauthFixedWindow.mockResolvedValue([101, 400, 1, 30_001]);
    await expect(
      storage.increment('1.2.3.4', 60_000, 100, 30_000, 'default'),
    ).resolves.toEqual({
      totalHits: 101,
      timeToExpire: 1,
      isBlocked: true,
      timeToBlockExpire: 31,
    });
  });

  it('namespaces the key by throttler name and passes ttl / limit / blockDuration through', async () => {
    const { storage, oneauthFixedWindow } = setup();
    oneauthFixedWindow.mockResolvedValue([1, 60_000, 0, 0]);
    await storage.increment('hashed-key', 60_000, 100, 120_000, 'burst');
    expect(oneauthFixedWindow).toHaveBeenCalledWith(
      'rl:{throttle:burst:hashed-key}:h',
      'rl:{throttle:burst:hashed-key}:b',
      60_000,
      100,
      120_000,
    );
  });

  it('fails OPEN when Redis is down and warns only once per outage', async () => {
    const { storage, oneauthFixedWindow, warn } = setup();
    oneauthFixedWindow.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED redis://:s3cret@host'), {
        name: 'ConnectionError',
      }),
    );
    const record = await storage.increment('k', 60_000, 100, 0, 'default');
    expect(record).toEqual({
      totalHits: 0,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    await storage.increment('k', 1_500, 100, 0, 'default');
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain('ConnectionError');
    expect(message).not.toContain('s3cret');
  });

  it('warns again for a new outage after Redis recovered', async () => {
    const { storage, oneauthFixedWindow, warn } = setup();
    oneauthFixedWindow
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([1, 1000, 0, 0])
      .mockRejectedValueOnce(new Error('down again'));
    await storage.increment('k', 1000, 1, 0, 'default');
    await storage.increment('k', 1000, 1, 0, 'default');
    await storage.increment('k', 1000, 1, 0, 'default');
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
