import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

type Db = PrismaService | Prisma.TransactionClient;

export interface ExpiredRecoveryRequest {
  id: string;
  userId: string;
  previousStatus: 'pending' | 'approved';
}

/**
 * Marks recovery requests expired (doc 4.8): pending ones nobody decided
 * before expires_at, and approved ones whose one-time ticket was not used
 * before ticket_expires_at. Shared by the API (lazy check) and the worker.
 */
export async function expireRecoveryRequests(
  db: Db,
  now = new Date(),
): Promise<ExpiredRecoveryRequest[]> {
  const pending = await db.recoveryRequest.updateManyAndReturn({
    where: { status: 'pending', expiresAt: { lte: now } },
    data: { status: 'expired' },
    select: { id: true, userId: true },
  });
  const approved = await db.recoveryRequest.updateManyAndReturn({
    where: { status: 'approved', ticketExpiresAt: { lte: now } },
    data: { status: 'expired' },
    select: { id: true, userId: true },
  });
  return [
    ...pending.map((row) => ({ ...row, previousStatus: 'pending' as const })),
    ...approved.map((row) => ({ ...row, previousStatus: 'approved' as const })),
  ];
}
