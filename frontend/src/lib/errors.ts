import { ApiError } from './api-client';

/** Body of every backend error: { statusCode, error: { code, message, details? }, requestId }. */
interface ErrorBody {
  error?: { code?: unknown; message?: unknown; details?: unknown };
}

export function errorCode(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const code = (error.body as ErrorBody | undefined)?.error?.code;
  return typeof code === 'string' ? code : undefined;
}

export function errorDetails(error: unknown): unknown {
  if (!(error instanceof ApiError)) return undefined;
  return (error.body as ErrorBody | undefined)?.error?.details;
}

/** The admin session is gone: the console must go back to the sign-in page. */
export function isSessionEnded(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 401) return false;
  const code = errorCode(error);
  return code === 'ADMIN_SESSION_EXPIRED' || code === 'UNAUTHENTICATED';
}

export function isReauthRequired(error: unknown): boolean {
  return (
    error instanceof ApiError && error.status === 403 && errorCode(error) === 'REAUTH_REQUIRED'
  );
}

/** Field errors of a 400 VALIDATION_FAILED: { field: message }. */
export function fieldErrors(error: unknown): Record<string, string> {
  const details = errorDetails(error);
  const out: Record<string, string> = {};
  if (Array.isArray(details)) {
    for (const item of details as Array<{ field?: unknown; message?: unknown }>) {
      if (typeof item.field === 'string' && typeof item.message === 'string') {
        out[item.field] = item.message;
      }
    }
  }
  return out;
}

/** A short, safe sentence for banners and toasts (never raw server internals). */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.kind) {
      case 'network':
        return 'Cannot reach the OneAuth server. Check your connection and try again.';
      case 'timeout':
        return 'The server took too long to respond. Try again.';
      case 'aborted':
        return 'The request was cancelled.';
      case 'parse':
        return 'The server sent an unexpected response.';
      default:
        break;
    }
    const message = (error.body as ErrorBody | undefined)?.error?.message;
    if (error.status === 429) {
      return typeof message === 'string'
        ? message
        : 'Too many attempts. Wait a moment and try again.';
    }
    if (error.status === 403 && errorCode(error) === 'FORBIDDEN') {
      return 'You do not have permission for this action.';
    }
    if (typeof message === 'string' && message.length > 0) return message;
    if (error.status && error.status >= 500)
      return 'The server had a problem. Try again in a moment.';
    return 'The request failed.';
  }
  return 'Something went wrong.';
}
