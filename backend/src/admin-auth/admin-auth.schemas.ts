import { z } from 'zod';
import { emailField } from '../common/email.js';

export const adminLoginSchema = z
  .object({
    email: emailField,
    password: z.string().min(1).max(1024),
  })
  .strict();
export type AdminLoginInput = z.output<typeof adminLoginSchema>;

export const challengeIdParamSchema = z.object({ id: z.uuid() }).strict();

export const adminFallbackSchema = z
  .object({
    recoveryCode: z.string().trim().min(8).max(32),
  })
  .strict();
export type AdminFallbackInput = z.output<typeof adminFallbackSchema>;

export const adminFallbackVerifySchema = z
  .object({
    otpId: z.string().min(10).max(64),
    code: z.string().regex(/^\d{6}$/, 'must be 6 digits'),
  })
  .strict();
export type AdminFallbackVerifyInput = z.output<
  typeof adminFallbackVerifySchema
>;
