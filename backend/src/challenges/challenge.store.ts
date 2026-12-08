import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { sha256 } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type {
  Challenge,
  ChallengeDecision,
  ChallengeStatus,
  ChallengeType,
} from './challenge.types.js';

/**
 * Valkey storage for challenges. Every state change runs in one Lua script,
 * so concurrent answers cannot both win and the "max open" limit cannot be
 * bypassed by parallel requests.
 *
 * Keys ({userId} hash tag keeps one user's keys in one cluster slot):
 *   challenge:{<userId>}:<id>   hash, TTL = lifetime + RESULT_RETENTION_MS
 *   challenges:{<userId>}:open  zset id -> expiresAt (open challenges)
 *   chpoll:<sha256(pollToken)>  "<userId> <id>" (requester's status token)
 */
export const RESULT_RETENTION_MS = 5 * 60_000;

const CREATE_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('HSET', KEYS[2], unpack(ARGV, 6))
redis.call('PEXPIRE', KEYS[2], ARGV[3])
redis.call('ZADD', KEYS[1], ARGV[4], ARGV[5])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`;

const RESPOND_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then return {'not_found'} end
local status = redis.call('HGET', KEYS[1], 'status')
if status ~= 'pending' then return {'answered', status} end
local now = tonumber(ARGV[1])
if now >= tonumber(redis.call('HGET', KEYS[1], 'expiresAt')) then
  redis.call('HSET', KEYS[1], 'status', 'expired')
  redis.call('ZREM', KEYS[2], ARGV[5])
  return {'expired'}
end
if ARGV[2] == 'approve' and redis.call('HGET', KEYS[1], 'number') ~= ARGV[3] then
  local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
  local max = tonumber(redis.call('HGET', KEYS[1], 'maxAttempts'))
  if attempts >= max then
    redis.call('HSET', KEYS[1], 'status', 'failed', 'answeredBy', ARGV[4], 'answeredAt', ARGV[1])
    redis.call('ZREM', KEYS[2], ARGV[5])
    return {'failed', '0'}
  end
  return {'mismatch', tostring(max - attempts)}
end
local newStatus = 'not_me'
if ARGV[2] == 'approve' then newStatus = 'approved' elseif ARGV[2] == 'deny' then newStatus = 'denied' end
redis.call('HSET', KEYS[1], 'status', newStatus, 'answeredBy', ARGV[4], 'answeredAt', ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[5])
return {'ok', newStatus}
`;

/** Moves a pending challenge to a final status (cancel / expire). 1 = changed. */
const FINISH_LUA = `
if redis.call('HGET', KEYS[1], 'status') ~= 'pending' then return 0 end
if ARGV[2] == 'expired' then
  if tonumber(ARGV[1]) < tonumber(redis.call('HGET', KEYS[1], 'expiresAt')) then return 0 end
end
redis.call('HSET', KEYS[1], 'status', ARGV[2], 'answeredAt', ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[3])
return 1
`;

export type RespondOutcome =
  | { kind: 'ok'; status: ChallengeStatus }
  | { kind: 'not_found' }
  | { kind: 'answered'; status: ChallengeStatus }
  | { kind: 'expired' }
  | { kind: 'mismatch'; remainingAttempts: number }
  | { kind: 'failed' };

export interface NewChallenge {
  id: string;
  userId: string;
  type: ChallengeType;
  requestingApplication: string;
  number: string;
  ip: string | null;
  location: string;
  userAgent: string | null;
  browser: string;
  createdAt: number;
  expiresAt: number;
  maxAttempts: number;
  pollTokenHash: string | null;
}

export function challengeKey(userId: string, id: string): string {
  return `challenge:{${userId}}:${id}`;
}

export function openSetKey(userId: string): string {
  return `challenges:{${userId}}:open`;
}

function pollKey(pollTokenHash: string): string {
  return `chpoll:${pollTokenHash}`;
}

function fromHash(hash: Record<string, string>): Challenge | null {
  if (!hash.id || !hash.userId) return null;
  return {
    id: hash.id,
    userId: hash.userId,
    type: hash.type as ChallengeType,
    requestingApplication: hash.app ?? '',
    number: hash.number ?? '',
    context: {
      ip: hash.ip || null,
      location: hash.location || 'Unknown location',
      userAgent: hash.ua || null,
      browser: hash.browser || 'Unknown browser',
    },
    status: (hash.status ?? 'pending') as ChallengeStatus,
    createdAt: Number(hash.createdAt),
    expiresAt: Number(hash.expiresAt),
    attempts: Number(hash.attempts ?? 0),
    maxAttempts: Number(hash.maxAttempts ?? 3),
    answeredByDeviceId: hash.answeredBy || null,
    answeredAt: hash.answeredAt ? Number(hash.answeredAt) : null,
    ticketIssued: hash.ticketIssued === '1',
  };
}

@Injectable()
export class ChallengeStore {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Every Valkey failure becomes 503 (never a half-done approval). */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw ApiError.serviceUnavailable();
    }
  }

  /** Returns false when the user already has `maxOpen` open challenges. */
  async create(challenge: NewChallenge, maxOpen: number): Promise<boolean> {
    const lifetimeMs =
      challenge.expiresAt - challenge.createdAt + RESULT_RETENTION_MS;
    const fields: Record<string, string> = {
      id: challenge.id,
      userId: challenge.userId,
      type: challenge.type,
      app: challenge.requestingApplication,
      number: challenge.number,
      ip: challenge.ip ?? '',
      location: challenge.location,
      ua: challenge.userAgent ?? '',
      browser: challenge.browser,
      status: 'pending',
      createdAt: String(challenge.createdAt),
      expiresAt: String(challenge.expiresAt),
      attempts: '0',
      maxAttempts: String(challenge.maxAttempts),
    };
    return this.guard(async () => {
      const created = await this.redis.eval(
        CREATE_LUA,
        2,
        openSetKey(challenge.userId),
        challengeKey(challenge.userId, challenge.id),
        String(challenge.createdAt),
        String(maxOpen),
        String(lifetimeMs),
        String(challenge.expiresAt),
        challenge.id,
        ...Object.entries(fields).flat(),
      );
      if (created !== 1) return false;
      if (challenge.pollTokenHash) {
        await this.redis.set(
          pollKey(challenge.pollTokenHash),
          `${challenge.userId} ${challenge.id}`,
          'PX',
          lifetimeMs,
        );
      }
      return true;
    });
  }

  async get(userId: string, id: string): Promise<Challenge | null> {
    return this.guard(async () =>
      fromHash(await this.redis.hgetall(challengeKey(userId, id))),
    );
  }

  /** Numbers of the user's open challenges (a new one gets a different number). */
  async openChallenges(userId: string, now: number): Promise<Challenge[]> {
    return this.guard(async () => {
      const ids = await this.redis.zrangebyscore(
        openSetKey(userId),
        `(${now}`,
        '+inf',
      );
      const items = await Promise.all(ids.map((id) => this.get(userId, id)));
      return items.filter(
        (c): c is Challenge => c !== null && c.status === 'pending',
      );
    });
  }

  async findByPollToken(pollToken: string): Promise<Challenge | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(pollToken)) return null;
    return this.guard(async () => {
      const ref = await this.redis.get(pollKey(sha256(pollToken)));
      if (!ref) return null;
      const [userId, id] = ref.split(' ');
      if (!userId || !id) return null;
      return this.get(userId, id);
    });
  }

  async respond(
    userId: string,
    id: string,
    decision: ChallengeDecision,
    number: string,
    deviceId: string,
    now: number,
  ): Promise<RespondOutcome> {
    const result = (await this.guard(() =>
      this.redis.eval(
        RESPOND_LUA,
        2,
        challengeKey(userId, id),
        openSetKey(userId),
        String(now),
        decision,
        number,
        deviceId,
        id,
      ),
    )) as string[];
    switch (result[0]) {
      case 'ok':
        return { kind: 'ok', status: result[1] as ChallengeStatus };
      case 'answered':
        return { kind: 'answered', status: result[1] as ChallengeStatus };
      case 'expired':
        return { kind: 'expired' };
      case 'mismatch':
        return { kind: 'mismatch', remainingAttempts: Number(result[1]) };
      case 'failed':
        return { kind: 'failed' };
      default:
        return { kind: 'not_found' };
    }
  }

  /** pending -> cancelled / expired. True if this call changed the status. */
  async finish(
    userId: string,
    id: string,
    status: 'cancelled' | 'expired',
    now: number,
  ): Promise<boolean> {
    const changed = await this.guard(() =>
      this.redis.eval(
        FINISH_LUA,
        2,
        challengeKey(userId, id),
        openSetKey(userId),
        String(now),
        status,
        id,
      ),
    );
    return changed === 1;
  }

  /** True exactly once per challenge (the registration ticket is single use). */
  async markTicketIssued(userId: string, id: string): Promise<boolean> {
    // EXISTS check first: HSETNX on a vanished key would create a key
    // without TTL.
    return this.guard(
      async () =>
        (await this.redis.eval(
          `if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
return redis.call('HSETNX', KEYS[1], 'ticketIssued', '1')`,
          1,
          challengeKey(userId, id),
        )) === 1,
    );
  }

  /** Ids of every open challenge of the user (for cancel-all). */
  async openIds(userId: string): Promise<string[]> {
    return this.guard(() => this.redis.zrange(openSetKey(userId), 0, -1));
  }
}
