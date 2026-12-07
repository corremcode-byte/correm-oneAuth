import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { createHmac, randomBytes } from 'node:crypto';
import type { Env } from '../config/env.schema.js';

export interface Argon2Params {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

/**
 * Argon2id password hashing (doc 9.2, OWASP: >= 19 MiB, 2 iterations, p=1).
 * The password is NFKC-normalised and pre-hashed with HMAC-SHA256 keyed by
 * PASSWORD_PEPPER, so a stolen database alone cannot be brute-forced.
 * Hashes are stored as PHC strings; `needsRehash` upgrades them on login when
 * the parameters change.
 */
@Injectable()
export class PasswordHasher {
  private readonly pepper: Buffer;
  readonly params: Argon2Params;
  private dummyHash: Promise<string> | null = null;

  constructor(config: ConfigService<Env, true>) {
    this.pepper = Buffer.from(
      config.get('PASSWORD_PEPPER', { infer: true }),
      'base64',
    );
    this.params = {
      memoryCost: config.get('ARGON2_MEMORY_KIB', { infer: true }),
      timeCost: config.get('ARGON2_TIME_COST', { infer: true }),
      parallelism: config.get('ARGON2_PARALLELISM', { infer: true }),
    };
  }

  private prehash(password: string): Buffer {
    return createHmac('sha256', this.pepper)
      .update(password.normalize('NFKC'), 'utf8')
      .digest();
  }

  async hash(password: string): Promise<string> {
    return argon2.hash(this.prehash(password), {
      type: argon2.argon2id,
      ...this.params,
    });
  }

  /** Never throws: a malformed stored hash counts as a failed verification. */
  async verify(storedHash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(storedHash, this.prehash(password));
    } catch {
      return false;
    }
  }

  needsRehash(storedHash: string): boolean {
    try {
      return argon2.needsRehash(storedHash, { ...this.params });
    } catch {
      return true;
    }
  }

  /**
   * Same cost as a real verification. Used when the account does not exist or
   * has no password, so response time does not reveal which emails exist.
   */
  async verifyDummy(password: string): Promise<false> {
    this.dummyHash ??= this.hash(randomBytes(32).toString('base64url'));
    await this.verify(await this.dummyHash, password);
    return false;
  }
}
