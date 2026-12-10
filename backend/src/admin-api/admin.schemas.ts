import { isIP } from 'node:net';
import { z } from 'zod';
import { emailField } from '../common/email.js';

const limit = z.coerce.number().int().min(1).max(100).default(20);

export const inviteUserSchema = z
  .object({
    email: emailField,
    name: z.string().trim().min(1).max(100).optional(),
    role: z.enum(['user', 'superadmin']).default('user'),
  })
  .strict();
export type InviteUserInput = z.output<typeof inviteUserSchema>;

export const listUsersQuerySchema = z
  .object({
    status: z
      .enum(['invited', 'active', 'locked', 'disabled', 'deleted'])
      .optional(),
    role: z.enum(['user', 'superadmin']).optional(),
    /** Case-insensitive substring of the email. */
    q: z.string().trim().min(1).max(254).optional(),
    cursor: z.uuid().optional(),
    limit,
  })
  .strict();
export type ListUsersQuery = z.output<typeof listUsersQuerySchema>;

export const userIdParamSchema = z
  .object({ id: z.uuid('must be a UUID') })
  .strict();

export const userStatusSchema = z
  .object({ action: z.enum(['disable', 'enable', 'unlock']) })
  .strict();
export type UserStatusAction = z.output<typeof userStatusSchema>['action'];

export const auditQuerySchema = z
  .object({
    eventType: z
      .string()
      .regex(/^[a-z_]+(\.[a-z_]+)+$/, 'must look like area.action')
      .max(64)
      .optional(),
    actorId: z.uuid().optional(),
    targetId: z.uuid().optional(),
    result: z.enum(['success', 'failure', 'denied']).optional(),
    /** Phase 6: actor OR target. */
    userId: z.uuid().optional(),
    deviceId: z.uuid().optional(),
    ip: z
      .string()
      .trim()
      .max(45)
      .refine((value) => isIP(value) !== 0, 'must be an IPv4 or IPv6 address')
      .optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    cursor: z.string().min(10).max(200).optional(),
    limit,
  })
  .strict();
export type AuditQueryInput = z.output<typeof auditQuerySchema>;

// ------------------------------------------------------------- Phase 6 ----

/** Audit CSV export: the same filters as the list, no cursor / limit. */
export const auditExportQuerySchema = auditQuerySchema
  .omit({ cursor: true, limit: true })
  .strict();
export type AuditExportQuery = z.output<typeof auditExportQuerySchema>;

export const forceSignoutSchema = z
  .object({ reason: z.string().trim().min(1).max(200).optional() })
  .strict();

export const adminDevicesQuerySchema = z
  .object({
    status: z.enum(['active', 'revoked']).optional(),
    platform: z.enum(['android', 'ios']).optional(),
    /** Case-insensitive substring of the owner's email or the device name / model. */
    q: z.string().trim().min(1).max(254).optional(),
    cursor: z.uuid().optional(),
    limit,
  })
  .strict();
export type AdminDevicesQuery = z.output<typeof adminDevicesQuerySchema>;

export const adminSessionsQuerySchema = z
  .object({
    userId: z.uuid().optional(),
    includeEnded: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .strict();

export const sessionIdParamSchema = z.object({ id: z.uuid() }).strict();
