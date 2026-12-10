import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Stable, machine-readable error codes. Clients branch on `error.code`, never
 * on the human message. Auth failures stay generic (no user enumeration).
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INVALID_JSON: 'INVALID_JSON',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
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
  APPROVAL_NOT_AVAILABLE: 'APPROVAL_NOT_AVAILABLE',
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
  USER_EXISTS: 'USER_EXISTS',
  CANNOT_MODIFY_SELF: 'CANNOT_MODIFY_SELF',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  // Phase 5: backups, devices, assisted recovery
  BACKUP_VERSION_CONFLICT: 'BACKUP_VERSION_CONFLICT',
  BACKUP_TOO_LARGE: 'BACKUP_TOO_LARGE',
  DEVICE_REVOKED: 'DEVICE_REVOKED',
  RECOVERY_DELAY_NOT_ELAPSED: 'RECOVERY_DELAY_NOT_ELAPSED',
  // Phase 6: web admin sessions
  ADMIN_SESSION_EXPIRED: 'ADMIN_SESSION_EXPIRED',
  CSRF_INVALID: 'CSRF_INVALID',
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
  REAUTH_REQUIRED: 'REAUTH_REQUIRED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface ApiErrorBody {
  statusCode: number;
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
  requestId?: string;
}

/**
 * The only exception type services throw for expected failures. The global
 * filter turns it into the consistent JSON error body.
 */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus | number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
    /** Seconds; sent as the Retry-After header (429 / 503). */
    public readonly retryAfterSeconds?: number,
  ) {
    super({ code, message, details }, status);
  }

  // ---- Common, intentionally generic errors (no user enumeration) ----

  static invalidCredentials(): ApiError {
    return new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.INVALID_CREDENTIALS,
      'Email or password is incorrect.',
    );
  }

  static unauthenticated(message = 'Authentication required.'): ApiError {
    return new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.UNAUTHENTICATED,
      message,
    );
  }

  /**
   * Phase 5 (doc 4.8): the caller proved it is a registered device (valid
   * access token or device signature) but the device was revoked. The app
   * must erase its local data (`details.wipe`).
   */
  static deviceRevoked(): ApiError {
    return new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.DEVICE_REVOKED,
      'This device was removed from your account. Its local data will be erased.',
      { wipe: true },
    );
  }

  static forbidden(
    message = 'You do not have permission for this action.',
  ): ApiError {
    return new ApiError(HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN, message);
  }

  static invalidGrant(): ApiError {
    return new ApiError(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.INVALID_GRANT,
      'The refresh token is invalid or expired. Sign in again.',
    );
  }

  static tooManyAttempts(retryAfterSeconds: number): ApiError {
    return new ApiError(
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCode.TOO_MANY_ATTEMPTS,
      'Too many attempts. Try again later.',
      undefined,
      Math.max(1, Math.ceil(retryAfterSeconds)),
    );
  }

  static rateLimited(retryAfterSeconds: number): ApiError {
    return new ApiError(
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCode.RATE_LIMITED,
      'Too many requests. Slow down and try again later.',
      undefined,
      Math.max(1, Math.ceil(retryAfterSeconds)),
    );
  }

  static tokenInvalid(): ApiError {
    return new ApiError(
      HttpStatus.BAD_REQUEST,
      ErrorCode.TOKEN_INVALID,
      'This link is invalid, expired or already used.',
    );
  }

  static otpInvalid(): ApiError {
    return new ApiError(
      HttpStatus.BAD_REQUEST,
      ErrorCode.OTP_INVALID,
      'The code is invalid or expired. Request a new code.',
    );
  }

  static notFound(message = 'Not found.'): ApiError {
    return new ApiError(HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND, message);
  }

  static serviceUnavailable(retryAfterSeconds = 5): ApiError {
    return new ApiError(
      HttpStatus.SERVICE_UNAVAILABLE,
      ErrorCode.SERVICE_UNAVAILABLE,
      'Service temporarily unavailable. Try again shortly.',
      undefined,
      retryAfterSeconds,
    );
  }
}
