import type { Redis } from 'ioredis';
import {
  FIXED_WINDOW_LUA,
  hitFixedWindow,
  withFixedWindow,
} from './fixed-window.js';

type Tuple = [number, number, number, number];

/**
 * In-memory fake of Valkey for the custom command. There is no Lua engine
 * here: `oneauthFixedWindow` is a line-by-line JS port of FIXED_WINDOW_LUA
 * (GET / INCR / PTTL / PEXPIRE / SET PX on a Map with millisecond expiry,
 * driven by the faked Date). It is installed by `defineCommand`, exactly like
 * ioredis does, so the registration path is exercised too.
 */
function fakeValkey() {
  const store = new Map<string, { value: string; expiresAt: number | null }>();
  const entry = (key: string) => {
    const e = store.get(key);
    if (e && e.expiresAt !== null && e.expiresAt <= Date.now()) {
      store.delete(key);
      return undefined;
    }
    return e;
  };
  const pttl = (key: string): number => {
    const e = entry(key);
    if (!e) return -2;
    return e.expiresAt === null ? -1 : e.expiresAt - Date.now();
  };
  const script = (
    hitsKey: string,
    blockKey: string,
    windowMs: number,
    limit: number,
    blockMs: number,
  ): Tuple => {
    const blockTtl = pttl(blockKey);
    if (blockTtl > 0) {
      return [Number(entry(hitsKey)?.value ?? '0'), pttl(hitsKey), 1, blockTtl];
    }
    const current = entry(hitsKey);
    const hits = Number(current?.value ?? '0') + 1;
    store.set(hitsKey, {
      value: String(hits),
      expiresAt: current?.expiresAt ?? null,
    });
    let ttl = pttl(hitsKey);
    if (ttl < 0) {
      store.set(hitsKey, {
        value: String(hits),
        expiresAt: Date.now() + windowMs,
      });
      ttl = windowMs;
    }
    if (hits > limit) {
      if (blockMs > 0) {
        store.set(blockKey, { value: '1', expiresAt: Date.now() + blockMs });
        return [hits, ttl, 1, blockMs];
      }
      return [hits, ttl, 1, ttl];
    }
    return [hits, ttl, 0, 0];
  };
  const redis: Record<string, unknown> & {
    defineCommand: ReturnType<typeof vi.fn>;
  } = {
    defineCommand: vi.fn((name: string) => {
      redis[name] = vi.fn((...args: [string, string, number, number, number]) =>
        Promise.resolve(script(...args)),
      );
    }),
  };
  return { redis: redis as unknown as Redis, raw: redis, store };
}

const advance = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

describe('fixed window rate limiter', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('withFixedWindow', () => {
    it('registers the Lua script once per client with 2 keys', () => {
      const { redis, raw } = fakeValkey();
      withFixedWindow(redis);
      withFixedWindow(redis);
      expect(raw.defineCommand).toHaveBeenCalledTimes(1);
      expect(raw.defineCommand).toHaveBeenCalledWith('oneauthFixedWindow', {
        numberOfKeys: 2,
        lua: FIXED_WINDOW_LUA,
      });
    });

    it('the script uses atomic INCR, millisecond TTLs and a PX block marker', () => {
      expect(FIXED_WINDOW_LUA).toContain("redis.call('INCR', KEYS[1])");
      expect(FIXED_WINDOW_LUA).toContain(
        "redis.call('PEXPIRE', KEYS[1], ARGV[1])",
      );
      expect(FIXED_WINDOW_LUA).toContain(
        "redis.call('SET', KEYS[2], '1', 'PX', blockMs)",
      );
    });
  });

  describe('hitFixedWindow', () => {
    it('calls the command with hash-tagged keys (same cluster slot) and blockMs defaulting to 0', async () => {
      const { redis, raw } = fakeValkey();
      await hitFixedWindow(redis, 'auth:login:x', 60_000, 5);
      expect(raw.oneauthFixedWindow).toHaveBeenCalledWith(
        'rl:{auth:login:x}:h',
        'rl:{auth:login:x}:b',
        60_000,
        5,
        0,
      );
    });

    it('allows hits up to the limit and counts them', async () => {
      const { redis } = fakeValkey();
      for (let i = 1; i <= 3; i += 1) {
        const r = await hitFixedWindow(redis, 'k', 60_000, 3);
        expect(r).toEqual({
          hits: i,
          windowMsLeft: 60_000,
          blocked: false,
          blockMsLeft: 0,
        });
      }
    });

    it('blocks the hit after the limit until the window ends (no block duration)', async () => {
      const { redis } = fakeValkey();
      for (let i = 0; i < 3; i += 1)
        await hitFixedWindow(redis, 'k', 60_000, 3);
      advance(20_000);
      const r = await hitFixedWindow(redis, 'k', 60_000, 3);
      expect(r).toEqual({
        hits: 4,
        windowMsLeft: 40_000,
        blocked: true,
        blockMsLeft: 40_000,
      });
    });

    it('starts a fresh window after expiry', async () => {
      const { redis } = fakeValkey();
      for (let i = 0; i < 4; i += 1)
        await hitFixedWindow(redis, 'k', 60_000, 3);
      advance(60_000);
      const r = await hitFixedWindow(redis, 'k', 60_000, 3);
      expect(r).toEqual({
        hits: 1,
        windowMsLeft: 60_000,
        blocked: false,
        blockMsLeft: 0,
      });
    });

    it('with a block duration: blocks for blockMs, even past the window, without counting blocked hits', async () => {
      const { redis } = fakeValkey();
      for (let i = 0; i < 2; i += 1)
        await hitFixedWindow(redis, 'k', 10_000, 2, 30_000);
      const first = await hitFixedWindow(redis, 'k', 10_000, 2, 30_000);
      expect(first).toMatchObject({
        hits: 3,
        blocked: true,
        blockMsLeft: 30_000,
      });

      advance(15_000); // window over, block still active
      const during = await hitFixedWindow(redis, 'k', 10_000, 2, 30_000);
      expect(during).toEqual({
        hits: 0,
        windowMsLeft: 0,
        blocked: true,
        blockMsLeft: 15_000,
      });

      advance(15_000); // block over
      const after = await hitFixedWindow(redis, 'k', 10_000, 2, 30_000);
      expect(after).toEqual({
        hits: 1,
        windowMsLeft: 10_000,
        blocked: false,
        blockMsLeft: 0,
      });
    });

    it('keeps different keys independent', async () => {
      const { redis } = fakeValkey();
      for (let i = 0; i < 2; i += 1)
        await hitFixedWindow(redis, 'a', 60_000, 1);
      await expect(
        hitFixedWindow(redis, 'a', 60_000, 1),
      ).resolves.toMatchObject({ blocked: true });
      await expect(
        hitFixedWindow(redis, 'b', 60_000, 1),
      ).resolves.toMatchObject({ blocked: false, hits: 1 });
    });

    it('clamps negative PTTL values (-1 / -2) to 0 and maps blocked=1 to true', async () => {
      const oneauthFixedWindow = vi.fn().mockResolvedValue([7, -2, 1, -1]);
      const redis = {
        oneauthFixedWindow,
        defineCommand: vi.fn(),
      } as unknown as Redis;
      await expect(hitFixedWindow(redis, 'k', 1000, 1)).resolves.toEqual({
        hits: 7,
        windowMsLeft: 0,
        blocked: true,
        blockMsLeft: 0,
      });
    });

    it('propagates Redis errors to the caller', async () => {
      const oneauthFixedWindow = vi
        .fn()
        .mockRejectedValue(new Error('ECONNREFUSED'));
      const redis = {
        oneauthFixedWindow,
        defineCommand: vi.fn(),
      } as unknown as Redis;
      await expect(hitFixedWindow(redis, 'k', 1000, 1)).rejects.toThrow(
        'ECONNREFUSED',
      );
    });
  });
});
