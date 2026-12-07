import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'node:crypto';
import { deriveKey, hmacSha256 } from '../common/crypto.js';
import { uuidv7 } from '../common/uuid.js';
import type { Env } from '../config/env.schema.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Db = PrismaService | Prisma.TransactionClient;

export const RECOVERY_CODE_COUNT = 10;
/** Crockford base32 (no I, L, O, U): easy to read aloud and type. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUP = 5;

/** Uppercase, drop separators, map look-alikes (O->0, I/L->1). */
export function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

export function generateRecoveryCode(): string {
  let raw = '';
  for (let i = 0; i < GROUP * 2; i += 1)
    raw += ALPHABET[randomInt(ALPHABET.length)];
  return `${raw.slice(0, GROUP)}-${raw.slice(GROUP)}`;
}

/**
 * Single-use recovery codes (doc 8.2 recovery_codes, 3.18). Shown to the user
 * once; only HMAC-SHA256 hashes (key derived from PASSWORD_PEPPER) are stored.
 * Codes have ~50 bits of entropy and are always used together with the
 * password and an email OTP, so a fast keyed hash is sufficient.
 */
@Injectable()
export class RecoveryCodesService {
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.key = deriveKey(
      Buffer.from(config.get('PASSWORD_PEPPER', { infer: true }), 'base64'),
      'oneauth:recovery-code:v1',
    );
  }

  hash(code: string): string {
    return hmacSha256(this.key, normalizeRecoveryCode(code));
  }

  /** Replaces all unused codes with a new batch; returns the plain codes once. */
  async generate(userId: string, db: Db = this.prisma): Promise<string[]> {
    const batchId = uuidv7();
    const codes = Array.from(
      { length: RECOVERY_CODE_COUNT },
      generateRecoveryCode,
    );
    await db.recoveryCode.deleteMany({ where: { userId, usedAt: null } });
    await db.recoveryCode.createMany({
      data: codes.map((code) => ({
        userId,
        batchId,
        codeHash: this.hash(code),
      })),
    });
    return codes;
  }

  async countUnused(userId: string, db: Db = this.prisma): Promise<number> {
    return db.recoveryCode.count({ where: { userId, usedAt: null } });
  }

  /** Id of a matching unused code, or null. Does not consume it. */
  async findUnused(userId: string, code: string): Promise<string | null> {
    if (normalizeRecoveryCode(code).length !== GROUP * 2) return null;
    const row = await this.prisma.recoveryCode.findFirst({
      where: { userId, codeHash: this.hash(code), usedAt: null },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** Atomically marks a code used; false if it was already used. */
  async consume(id: string, db: Db = this.prisma): Promise<boolean> {
    const result = await db.recoveryCode.updateMany({
      where: { id, usedAt: null },
      data: { usedAt: new Date() },
    });
    return result.count === 1;
  }
}
