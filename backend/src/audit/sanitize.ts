/**
 * Audit metadata must never contain secrets (CLAUDE.md rule 6, doc 9.10).
 * Callers pass only safe values; this is the second line of defence: any key
 * that looks secret is replaced, strings are truncated and depth is limited.
 */
const SECRET_KEY =
  /pass(word|phrase)?|secret|token|otp|^code$|(verification|invite|reset|auth|access|one_?time|sms|email)_?code$|pepper|kek|private|signature|authorization|cookie|hash|nonce|ticket|recovery_?code/i;

const MAX_STRING = 256;
const MAX_DEPTH = 4;
const MAX_KEYS = 50;

export const REDACTED = '[REDACTED]';

export function sanitizeMetadata(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    return value.length > MAX_STRING
      ? `${value.slice(0, MAX_STRING)}...`
      : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_KEYS)
      .map((item) => sanitizeMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    ).slice(0, MAX_KEYS)) {
      out[key] = SECRET_KEY.test(key)
        ? REDACTED
        : sanitizeMetadata(item, depth + 1);
    }
    return out;
  }
  if (typeof value === 'bigint') {
    return String(value).slice(0, MAX_STRING);
  }
  // symbols / functions never belong in audit metadata
  return '[UNSUPPORTED]';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** uuid columns reject malformed values; untrusted ids (e.g. headers) are dropped. */
export function uuidOrNull(value: string | null | undefined): string | null {
  return typeof value === 'string' && UUID.test(value)
    ? value.toLowerCase()
    : null;
}
