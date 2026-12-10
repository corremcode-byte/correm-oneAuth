import { z } from 'zod';
import { emailField } from '../common/email.js';

/**
 * Request bodies. All objects are `.strict()` (unknown fields -> 400).
 * Password fields accept up to 1024 chars here; the policy (max 128 by
 * default) gives the precise error. Passwords are never trimmed.
 */
const password = z.string().min(1, 'is required').max(1024);
const opaqueToken = z.string().min(20).max(200);

export const loginSchema = z.object({ email: emailField, password }).strict();
export type LoginInput = z.output<typeof loginSchema>;

export const registerSchema = z
  .object({
    email: emailField,
    password,
    name: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export type RegisterInput = z.output<typeof registerSchema>;

export const verifyOtpSchema = z
  .object({
    otpId: z.string().min(10).max(64),
    code: z.string().regex(/^\d{6}$/, 'must be the 6-digit code'),
  })
  .strict();
export type VerifyOtpInput = z.output<typeof verifyOtpSchema>;

export const resendOtpSchema = z
  .object({ otpId: z.string().min(10).max(64) })
  .strict();

export const refreshSchema = z
  .object({ refreshToken: z.string().min(20).max(200) })
  .strict();

export const passwordChangeSchema = z
  .object({ currentPassword: password, newPassword: password })
  .strict();
export type PasswordChangeInput = z.output<typeof passwordChangeSchema>;

export const passwordForgotSchema = z.object({ email: emailField }).strict();

export const passwordResetSchema = z
  .object({ token: opaqueToken, newPassword: password })
  .strict();
export type PasswordResetInput = z.output<typeof passwordResetSchema>;

export const inviteAcceptSchema = z
  .object({
    token: opaqueToken,
    password,
    name: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export type InviteAcceptInput = z.output<typeof inviteAcceptSchema>;

export const recoveryUseSchema = z
  .object({
    email: emailField,
    password,
    recoveryCode: z.string().trim().min(10).max(20).optional(),
    /** Phase 5: one-time ticket from an approved assisted recovery (doc 4.8). */
    recoveryTicket: z.string().trim().min(20).max(30).optional(),
  })
  .strict()
  .refine(
    (input) =>
      (input.recoveryCode === undefined) !==
      (input.recoveryTicket === undefined),
    {
      message: 'send exactly one of recoveryCode or recoveryTicket',
      path: ['recoveryCode'],
    },
  );
export type RecoveryUseInput = z.output<typeof recoveryUseSchema>;
