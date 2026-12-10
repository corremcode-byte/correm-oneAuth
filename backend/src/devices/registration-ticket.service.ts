import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { randomToken, sha256 } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import type { Env } from '../config/env.schema.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

/**
 * first_device - email OTP verified, user has no active device
 * recovery     - password + recovery code + email OTP verified: other devices
 *                are revoked when the new one registers (doc 4.8)
 * approved_device - password verified + an existing device approved the new
 *                one with number matching (doc 4.3 / B3, Phase 4)
 */
export type TicketPurpose = 'first_device' | 'recovery' | 'approved_device';

export interface RegistrationTicket {
  userId: string;
  nonce: string;
  purpose: TicketPurpose;
  /** Phase 5, purpose "recovery" only: how the user proved the recovery. */
  recoveryMethod?: 'recovery_code' | 'assisted';
}

export interface IssuedTicket {
  registrationTicket: string;
  nonce: string;
  expiresIn: number;
}

const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Short-lived registration ticket + server nonce (doc 4.3), stored in Valkey
 * under the ticket's SHA-256. Single use: consumed atomically with GETDEL.
 */
@Injectable()
export class RegistrationTicketService {
  private readonly ttlSeconds: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('REGISTRATION_TICKET_TTL_SECONDS', {
      infer: true,
    });
  }

  private key(ticket: string): string {
    return `regticket:${sha256(ticket)}`;
  }

  async issue(
    userId: string,
    purpose: TicketPurpose,
    extra: Pick<RegistrationTicket, 'recoveryMethod'> = {},
  ): Promise<IssuedTicket> {
    const registrationTicket = randomToken(32);
    const nonce = randomToken(32);
    const value: RegistrationTicket = { userId, nonce, purpose, ...extra };
    try {
      await this.redis.set(
        this.key(registrationTicket),
        JSON.stringify(value),
        'EX',
        this.ttlSeconds,
      );
    } catch {
      throw ApiError.serviceUnavailable();
    }
    return { registrationTicket, nonce, expiresIn: this.ttlSeconds };
  }

  /** Reads without consuming (so a bad signature does not burn the ticket). */
  async peek(ticket: string): Promise<RegistrationTicket | null> {
    if (!TICKET_PATTERN.test(ticket)) return null;
    let raw: string | null;
    try {
      raw = await this.redis.get(this.key(ticket));
    } catch {
      throw ApiError.serviceUnavailable();
    }
    if (!raw) return null;
    try {
      return JSON.parse(raw) as RegistrationTicket;
    } catch {
      return null; // corrupt entry: treat as an invalid ticket, not a 500
    }
  }

  /** Atomically consumes; returns false if another request consumed it first. */
  async consume(ticket: string): Promise<boolean> {
    try {
      return (await this.redis.getdel(this.key(ticket))) !== null;
    } catch {
      throw ApiError.serviceUnavailable();
    }
  }
}
