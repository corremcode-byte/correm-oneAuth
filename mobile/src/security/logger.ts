/**
 * The ONLY logger of the app (eslint `no-console` everywhere else).
 * Redacts secrets before anything is printed (doc 9.1: no secrets in logs):
 * - values of sensitive keys (password, token, otp, code, secret, signature,
 *   nonce, ticket, authorization, cookie, key, recovery…);
 * - JWT-looking strings and long base64/base64url blobs anywhere;
 * - 6–8 digit numbers (OTP/TOTP codes) inside free text.
 * In production only warn/error are printed.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const REDACTED = '[REDACTED]';
const SENSITIVE_KEY =
  /pass(word)?|token|otp|code|secret|signature|nonce|ticket|authorization|cookie|private|key|recovery|pin|credential/i;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g;
const LONG_BLOB = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
const SHORT_CODE = /\b\d{6,8}\b/g;
const BEARER = /Bearer\s+\S+/gi;

export function redactString(value: string): string {
  return value
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(LONG_BLOB, REDACTED)
    .replace(SHORT_CODE, REDACTED);
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[DEPTH]';
  if (typeof value === 'string') return redactString(value);
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === undefined
  ) {
    return value;
  }
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redact(v, depth + 1);
    }
    return out;
  }
  return `[${typeof value}]`;
}

type Sink = (level: LogLevel, message: string, data?: unknown) => void;

const consoleSink: Sink = (level, message, data) => {
  const args = data === undefined ? [message] : [message, data];
  switch (level) {
    case 'debug':
      console.debug(...args);
      break;
    case 'info':
      console.info(...args);
      break;
    case 'warn':
      console.warn(...args);
      break;
    default:
      console.error(...args);
  }
};

let sink: Sink = consoleSink;
let minLevel: LogLevel =
  process.env.EXPO_PUBLIC_APP_ENV === 'production' ? 'warn' : 'debug';
const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function emit(level: LogLevel, message: string, data?: unknown): void {
  if (ORDER[level] < ORDER[minLevel]) return;
  sink(
    level,
    redactString(message),
    data === undefined ? undefined : redact(data),
  );
}

export const logger = {
  debug: (message: string, data?: unknown) => emit('debug', message, data),
  info: (message: string, data?: unknown) => emit('info', message, data),
  warn: (message: string, data?: unknown) => emit('warn', message, data),
  error: (message: string, data?: unknown) => emit('error', message, data),
};

/** Test hook: capture output / change level. */
export function configureLogger(options: {
  sink?: Sink;
  minLevel?: LogLevel;
}): void {
  if (options.sink) sink = options.sink;
  if (options.minLevel) minLevel = options.minLevel;
}

export function resetLogger(): void {
  sink = consoleSink;
  minLevel = process.env.EXPO_PUBLIC_APP_ENV === 'production' ? 'warn' : 'debug';
}
