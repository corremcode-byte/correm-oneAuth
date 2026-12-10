import { ErrorCode, isApiError } from '../../api/errors';
import { isBackupError } from '../../backup/format';
import { isDeviceKeyError } from '../../security/deviceKeyErrors';

/** "1 minute", "45 seconds", "3 minutes". */
export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * One user-facing sentence for any error. Server messages are already generic
 * (no enumeration) and safe to show; local failures get fixed texts. Nothing
 * here ever includes request data.
 */
export function userMessage(error: unknown): string {
  if (isDeviceKeyError(error)) return error.message;
  if (isBackupError(error)) return error.message;
  if (!isApiError(error)) return 'Something went wrong. Try again.';

  switch (error.kind) {
    case 'offline':
    case 'network':
    case 'timeout':
    case 'invalid_response':
      return error.message;
    default:
      break;
  }

  if (error.code === ErrorCode.ATTESTATION_FAILED) {
    // Phase 7 enforce mode: the platform integrity check did not pass.
    return 'This phone did not pass the security check (the app may be modified, or the phone rooted or jailbroken). Install OneAuth from the official store on an unmodified phone, or contact your administrator.';
  }
  if (error.status === 429) {
    const wait = error.retryAfterSeconds;
    const base =
      error.code === ErrorCode.OTP_RESEND_TOO_SOON
        ? 'Please wait before asking for a new code.'
        : 'Too many attempts.';
    return wait && wait > 0 ? `${base} Try again in ${formatWait(wait)}.` : `${base} Try again later.`;
  }
  if (error.status !== null && error.status >= 500 && error.status !== 501) {
    return 'The server had a problem. Try again later.';
  }
  return error.message || 'The request failed.';
}
