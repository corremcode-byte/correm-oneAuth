/**
 * Public runtime configuration read from VITE_* variables (frontend/.env).
 * These values end up in the JS bundle: never put secrets here.
 */
export interface AppConfig {
  apiBaseUrl: string;
  apiTimeoutMs: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function parseConfig(raw: Record<string, unknown>): AppConfig {
  const base = raw.VITE_API_BASE_URL;
  if (typeof base !== 'string' || base.trim() === '') {
    throw new ConfigError(
      'VITE_API_BASE_URL is missing. Copy frontend/.env.example to frontend/.env.',
    );
  }
  let url: URL;
  try {
    url = new URL(base.trim());
  } catch {
    throw new ConfigError('VITE_API_BASE_URL must be a valid http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('VITE_API_BASE_URL must be a valid http(s) URL.');
  }

  const timeoutRaw = raw.VITE_API_TIMEOUT_MS;
  const timeout =
    timeoutRaw === undefined || timeoutRaw === '' ? 10_000 : Number(timeoutRaw);
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > 60_000) {
    throw new ConfigError(
      'VITE_API_TIMEOUT_MS must be an integer between 1000 and 60000.',
    );
  }

  return {
    apiBaseUrl: url.toString().replace(/\/+$/, ''),
    apiTimeoutMs: timeout,
  };
}

export function loadConfig(): AppConfig {
  return parseConfig(import.meta.env);
}
