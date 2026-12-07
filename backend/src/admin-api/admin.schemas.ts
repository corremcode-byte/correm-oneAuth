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
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    cursor: z.string().min(10).max(200).optional(),
    limit,
  })
  .strict();
export type AuditQueryInput = z.output<typeof auditQuerySchema>;
