import { Injectable } from '@nestjs/common';
import { randomToken, sha256 } from '../common/crypto.js';
import type {
  ActionTokenType,
  Prisma,
  User,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Db = PrismaService | Prisma.TransactionClient;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Invite / password-reset links (doc 8.2 action_tokens): 256-bit random,
 * only the SHA-256 is stored, single use, short expiry. Issuing a new token
 * of the same type expires the previous ones.
 */
@Injectable()
export class ActionTokensService {
  constructor(private readonly prisma: PrismaService) {}

  async issue(
    type: ActionTokenType,
    userId: string,
    ttlMs: number,
    createdBy: string | null = null,
    db: Db = this.prisma,
  ): Promise<string> {
    const now = new Date();
    await db.actionToken.updateMany({
      where: { userId, type, consumedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    const token = randomToken(32);
    await db.actionToken.create({
      data: {
        tokenHash: sha256(token),
        type,
        userId,
        expiresAt: new Date(now.getTime() + ttlMs),
        createdBy,
      },
    });
    return token;
  }

  /** Valid (unexpired, unconsumed) token of the type, with its user; else null. */
  async findValid(
    type: ActionTokenType,
    token: string,
  ): Promise<{ id: string; user: User } | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = await this.prisma.actionToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (
      !row ||
      row.type !== type ||
      row.consumedAt ||
      row.expiresAt <= new Date()
    )
      return null;
    return { id: row.id, user: row.user };
  }

  /** Atomic single use: false if consumed (or expired) in the meantime. */
  async consume(id: string, db: Db = this.prisma): Promise<boolean> {
    const now = new Date();
    const result = await db.actionToken.updateMany({
      where: { id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    return result.count === 1;
  }
}
