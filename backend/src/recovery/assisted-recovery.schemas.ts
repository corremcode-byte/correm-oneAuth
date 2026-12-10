import { z } from 'zod';
import { emailField } from '../common/email.js';
import { hasControlChars } from '../common/text.js';

/** Printable text without control characters (shown in admin UI / emails). */
const note = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => !hasControlChars(value), {
    message: 'must not contain control characters',
  });

export const recoveryRequestSchema = z
  .object({
    email: emailField,
    /** Optional words for the superadmin ("lost my phone on the train"). */
    reason: note.optional(),
  })
  .strict();
export type RecoveryRequestInput = z.output<typeof recoveryRequestSchema>;

/** Body of the cancel form (urlencoded or JSON). Validated leniently: a bad token just "does nothing". */
export const cancelTokenBodySchema = z.object({
  token: z.string().max(200),
});

export const recoveryDecisionSchema = z
  .object({ notes: note.optional() })
  .strict();
export type RecoveryDecisionInput = z.output<typeof recoveryDecisionSchema>;

export const recoveryRequestIdParamSchema = z.object({ id: z.uuid() }).strict();

export const adminRecoveryListQuerySchema = z
  .object({
    status: z
      .enum([
        'pending',
        'approved',
        'rejected',
        'expired',
        'completed',
        'cancelled',
      ])
      .optional(),
    /** Phase 6: one user's requests (user detail page). */
    userId: z.uuid().optional(),
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export type AdminRecoveryListQuery = z.output<
  typeof adminRecoveryListQuerySchema
>;
