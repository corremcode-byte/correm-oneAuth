import { z } from 'zod';

/**
 * Public runtime config. Expo inlines `process.env.EXPO_PUBLIC_*` at build
 * time, and only for STATIC property access, so every variable is read
 * explicitly below (no dynamic lookups).
 */
const envSchema = z.object({
  apiBaseUrl: z
    .url({ protocol: /^https?$/, error: 'must be an http(s) URL' })
    .transform((v) => v.replace(/\/+$/, '')),
  appEnv: z
    .enum(['development', 'preview', 'production'])
    .default('development'),
  apiTimeoutMs: z.coerce.number().int().min(1000).max(120_000).default(15_000),
});

export type AppEnv = z.output<typeof envSchema>;

export class AppConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid app configuration: ${problems.join('; ')}`);
    this.name = 'AppConfigError';
  }
}

export function parseEnv(raw: {
  EXPO_PUBLIC_API_BASE_URL?: string;
  EXPO_PUBLIC_APP_ENV?: string;
  EXPO_PUBLIC_API_TIMEOUT_MS?: string;
}): AppEnv {
  const result = envSchema.safeParse({
    apiBaseUrl: raw.EXPO_PUBLIC_API_BASE_URL?.trim() || undefined,
    appEnv: raw.EXPO_PUBLIC_APP_ENV?.trim() || undefined,
    apiTimeoutMs: raw.EXPO_PUBLIC_API_TIMEOUT_MS?.trim() || undefined,
  });
  if (!result.success) {
    throw new AppConfigError(
      result.error.issues.map(
        (i) =>
          `${i.path.join('.') === 'apiBaseUrl' ? 'EXPO_PUBLIC_API_BASE_URL' : i.path.join('.')}: ${i.message}`,
      ),
    );
  }
  const env = result.data;
  if (env.appEnv === 'production' && !env.apiBaseUrl.startsWith('https://')) {
    throw new AppConfigError([
      'EXPO_PUBLIC_API_BASE_URL: must use https in production',
    ]);
  }
  return env;
}

let cached: AppEnv | undefined;

/** Reads and validates the inlined EXPO_PUBLIC_* values once. */
export function getEnv(): AppEnv {
  cached ??= parseEnv({
    EXPO_PUBLIC_API_BASE_URL: process.env.EXPO_PUBLIC_API_BASE_URL,
    EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
    EXPO_PUBLIC_API_TIMEOUT_MS: process.env.EXPO_PUBLIC_API_TIMEOUT_MS,
  });
  return cached;
}
