import { z } from 'zod';

/**
 * Error codes the backend sends (backend/src/common/errors.ts). Unknown codes
 * are tolerated (kept as plain strings) so a newer backend does not break
 * older apps.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INVALID_JSON: 'INVALID_JSON',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  ACCESS_TOKEN_EXPIRED: 'ACCESS_TOKEN_EXPIRED',
  FORBIDDEN: 'FORBIDDEN',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  INVALID_GRANT: 'INVALID_GRANT',
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  RATE_LIMITED: 'RATE_LIMITED',
  OTP_INVALID: 'OTP_INVALID',
  OTP_RESEND_TOO_SOON: 'OTP_RESEND_TOO_SOON',
  TOKEN_INVALID: 'TOKEN_INVALID',
  PASSWORD_POLICY_VIOLATION: 'PASSWORD_POLICY_VIOLATION',
  SELF_SIGNUP_DISABLED: 'SELF_SIGNUP_DISABLED',
  EMAIL_DOMAIN_NOT_ALLOWED: 'EMAIL_DOMAIN_NOT_ALLOWED',
  /** Pre-Phase-4 backends only (501). Kept so an older server still works. */
  APPROVAL_NOT_AVAILABLE: 'APPROVAL_NOT_AVAILABLE',
  /** Phase 4: another device must approve this phone (sign in again). */
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  CHALLENGE_NOT_FOUND: 'CHALLENGE_NOT_FOUND',
  CHALLENGE_EXPIRED: 'CHALLENGE_EXPIRED',
  CHALLENGE_ALREADY_ANSWERED: 'CHALLENGE_ALREADY_ANSWERED',
  CHALLENGE_NUMBER_MISMATCH: 'CHALLENGE_NUMBER_MISMATCH',
  CHALLENGE_SIGNATURE_INVALID: 'CHALLENGE_SIGNATURE_INVALID',
  TOO_MANY_PENDING_CHALLENGES: 'TOO_MANY_PENDING_CHALLENGES',
  REGISTRATION_TICKET_INVALID: 'REGISTRATION_TICKET_INVALID',
  INVALID_PUBLIC_KEY: 'INVALID_PUBLIC_KEY',
  DEVICE_SIGNATURE_INVALID: 'DEVICE_SIGNATURE_INVALID',
  MAX_DEVICES_REACHED: 'MAX_DEVICES_REACHED',
  ATTESTATION_FAILED: 'ATTESTATION_FAILED',
  APP_UPDATE_REQUIRED: 'APP_UPDATE_REQUIRED',
  /** Phase 5: this phone was removed; details { wipe: true } (doc 4.8). */
  DEVICE_REVOKED: 'DEVICE_REVOKED',
  BACKUP_VERSION_CONFLICT: 'BACKUP_VERSION_CONFLICT',
  BACKUP_TOO_LARGE: 'BACKUP_TOO_LARGE',
  RECOVERY_DELAY_NOT_ELAPSED: 'RECOVERY_DELAY_NOT_ELAPSED',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type KnownErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** `{statusCode, error:{code,message,details?}, requestId}` (extra fields ok). */
export const errorBodySchema = z.object({
  statusCode: z.number().int(),
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    details: z.unknown().optional(),
  }),
  requestId: z.string().optional(),
});

export type ApiErrorKind =
  /** The server answered with an error status. */
  | 'http'
  /** The device is offline (checked before sending). */
  | 'offline'
  /** fetch failed (DNS, refused, TLS…). */
  | 'network'
  | 'timeout'
  /** 2xx with a body that does not match the expected schema. */
  | 'invalid_response';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly code: string | null;
  readonly details: unknown;
  readonly requestId: string | null;
  readonly retryAfterSeconds: number | null;

  constructor(init: {
    kind: ApiErrorKind;
    message: string;
    status?: number | null;
    code?: string | null;
    details?: unknown;
    requestId?: string | null;
    retryAfterSeconds?: number | null;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.kind = init.kind;
    this.status = init.status ?? null;
    this.code = init.code ?? null;
    this.details = init.details;
    this.requestId = init.requestId ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }

  is(code: KnownErrorCode): boolean {
    return this.code === code;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function hasCode(error: unknown, code: KnownErrorCode): boolean {
  return isApiError(error) && error.code === code;
}

/** `Retry-After` as seconds (delta form; HTTP-date tolerated). */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.max(0, Number(trimmed));
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

/** Validation/password-policy details: `[{rule|field, message}]`. */
export const issueListSchema = z.array(
  z.object({
    field: z.string().optional(),
    rule: z.string().optional(),
    message: z.string(),
  }),
);
export type Issue = z.output<typeof issueListSchema>[number];

export function detailIssues(error: unknown): Issue[] {
  if (!isApiError(error)) return [];
  const parsed = issueListSchema.safeParse(error.details);
  return parsed.success ? parsed.data : [];
}
