import { Injectable, Logger } from '@nestjs/common';
import type { RequestContext } from '../common/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  AuditActorType,
  AuditEventType,
  AuditResult,
} from './audit-events.js';
import { sanitizeMetadata, uuidOrNull } from './sanitize.js';

export interface AuditRecord {
  eventType: AuditEventType;
  result: AuditResult;
  actorType: AuditActorType;
  actorId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  deviceId?: string | null;
  ctx?: RequestContext | null;
  /** Safe values only (ids, reasons, counts). Secret-looking keys are redacted. */
  metadata?: Record<string, unknown>;
}

export interface AuditQuery {
  eventType?: string;
  actorId?: string;
  targetId?: string;
  result?: AuditResult;
  /** Phase 6: events where the user is the actor OR the target. */
  userId?: string;
  /** Phase 6: events of one device. */
  deviceId?: string;
  /** Phase 6: events from one client IP. */
  ip?: string;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit: number;
}

interface Cursor {
  o: string;
  i: string;
}

function encodeCursor(occurredAt: Date, id: string): string {
  return Buffer.from(
    JSON.stringify({ o: occurredAt.toISOString(), i: id }),
  ).toString('base64url');
}

export function decodeCursor(cursor: string): Cursor | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<Cursor>;
    if (typeof parsed.o !== 'string' || typeof parsed.i !== 'string')
      return null;
    if (Number.isNaN(Date.parse(parsed.o)) || uuidOrNull(parsed.i) === null)
      return null;
    return { o: parsed.o, i: parsed.i };
  } catch {
    return null;
  }
}

/**
 * Append-only security event trail (B9). The table itself rejects UPDATE,
 * DELETE and TRUNCATE (migration triggers). Recording never breaks the calling
 * request: a failed insert is logged (without metadata) and swallowed.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(event: AuditRecord): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          eventType: event.eventType,
          result: event.result,
          actorType: event.actorType,
          actorId: uuidOrNull(event.actorId),
          targetType: event.targetType ?? null,
          targetId: uuidOrNull(event.targetId),
          deviceId: uuidOrNull(event.deviceId),
          applicationId: null,
          ip: event.ctx?.ip ?? null,
          requestId: event.ctx?.requestId ?? null,
          metadata: sanitizeMetadata({
            ...(event.metadata ?? {}),
            ...(event.ctx?.userAgent ? { userAgent: event.ctx.userAgent } : {}),
          }) as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to write audit event ${event.eventType}: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
  }

  async list(
    query: AuditQuery,
  ): Promise<{ items: AuditListItem[]; nextCursor: string | null }> {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.eventType ? { eventType: query.eventType } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.result ? { result: query.result } : {}),
      ...(query.userId
        ? { OR: [{ actorId: query.userId }, { targetId: query.userId }] }
        : {}),
      ...(query.deviceId ? { deviceId: query.deviceId } : {}),
      ...(query.ip ? { ip: query.ip } : {}),
      ...(query.from || query.to
        ? {
            occurredAt: {
              ...(query.from ? { gte: query.from } : {}),
              ...(query.to ? { lt: query.to } : {}),
            },
          }
        : {}),
    };
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const cursorWhere: Prisma.AuditLogWhereInput | undefined = cursor
      ? {
          OR: [
            { occurredAt: { lt: new Date(cursor.o) } },
            { occurredAt: new Date(cursor.o), id: { lt: cursor.i } },
          ],
        }
      : undefined;

    const rows = await this.prisma.auditLog.findMany({
      where: cursorWhere ? { AND: [where, cursorWhere] } : where,
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        occurredAt: row.occurredAt.toISOString(),
        eventType: row.eventType,
        result: row.result,
        actorType: row.actorType,
        actorId: row.actorId,
        targetType: row.targetType,
        targetId: row.targetId,
        deviceId: row.deviceId,
        applicationId: row.applicationId,
        ip: row.ip,
        requestId: row.requestId,
        metadata: row.metadata,
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(last.occurredAt, last.id)
          : null,
    };
  }
}

export interface AuditListItem {
  id: string;
  occurredAt: string;
  eventType: string;
  result: string;
  actorType: string;
  actorId: string | null;
  targetType: string | null;
  targetId: string | null;
  deviceId: string | null;
  applicationId: string | null;
  ip: string | null;
  requestId: string | null;
  metadata: unknown;
}
