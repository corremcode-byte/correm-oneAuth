import type { Redis } from 'ioredis';

/**
 * Atomic fixed-window counter with an optional block period (one Lua call).
 * KEYS[1] = hit counter, KEYS[2] = block marker
 * ARGV[1] = window ms, ARGV[2] = limit, ARGV[3] = block ms
 * Returns { hits, windowMsLeft, blocked (0|1), blockMsLeft }.
 */
export const FIXED_WINDOW_LUA = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl > 0 then
  local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
  local ttl = redis.call('PTTL', KEYS[1])
  return {hits, ttl, 1, blockTtl}
end
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) then
  local blockMs = tonumber(ARGV[3])
  if blockMs > 0 then
    redis.call('SET', KEYS[2], '1', 'PX', blockMs)
    return {hits, ttl, 1, blockMs}
  end
  return {hits, ttl, 1, ttl}
end
return {hits, ttl, 0, 0}
`;

export interface WindowResult {
  hits: number;
  windowMsLeft: number;
  blocked: boolean;
  blockMsLeft: number;
}

type RedisWithFixedWindow = Redis & {
  oneauthFixedWindow(
    hitsKey: string,
    blockKey: string,
    windowMs: number,
    limit: number,
    blockMs: number,
  ): Promise<[number, number, number, number]>;
};

/** Registers the script once per client (ioredis caches it with EVALSHA). */
export function withFixedWindow(redis: Redis): RedisWithFixedWindow {
  const client = redis as RedisWithFixedWindow;
  if (typeof client.oneauthFixedWindow !== 'function') {
    redis.defineCommand('oneauthFixedWindow', {
      numberOfKeys: 2,
      lua: FIXED_WINDOW_LUA,
    });
  }
  return client;
}

export async function hitFixedWindow(
  redis: Redis,
  key: string,
  windowMs: number,
  limit: number,
  blockMs = 0,
): Promise<WindowResult> {
  // {key} hash tag keeps both keys in the same cluster slot.
  const [hits, windowMsLeft, blocked, blockMsLeft] = await withFixedWindow(
    redis,
  ).oneauthFixedWindow(
    `rl:{${key}}:h`,
    `rl:{${key}}:b`,
    windowMs,
    limit,
    blockMs,
  );
  return {
    hits,
    windowMsLeft: Math.max(0, windowMsLeft),
    blocked: blocked === 1,
    blockMsLeft: Math.max(0, blockMsLeft),
  };
}
