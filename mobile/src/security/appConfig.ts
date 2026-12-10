import { z } from 'zod';

/**
 * Phase 7: GET /app/config (public, no auth) — minimum app versions, the
 * certificate-pinning remote switch + pins, and the attestation mode.
 * Fetched once per launch in the background; the app works without it.
 */
export const appConfigSchema = z.object({
  minAppVersion: z.object({ android: z.string(), ios: z.string() }),
  certificatePinning: z.object({
    enforce: z.boolean(),
    pins: z.array(z.string()).max(10),
  }),
  attestation: z.object({ mode: z.enum(['off', 'monitor', 'enforce']) }).optional(),
});
export type AppConfig = z.output<typeof appConfigSchema>;

/** -1 / 0 / 1 for MAJOR.MINOR.PATCH strings (missing parts = 0, junk = 0). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split('.').slice(0, 3).map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function isBelowMinimum(appVersion: string, platform: string, config: AppConfig): boolean {
  if (platform !== 'android' && platform !== 'ios') return false;
  return compareVersions(appVersion, config.minAppVersion[platform]) < 0;
}

export async function fetchAppConfig(
  baseUrl: string,
  options: { fetch?: typeof fetch; timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<AppConfig | null> {
  const doFetch = options.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    const response = await doFetch(`${baseUrl}/app/config`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...options.headers },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const parsed = appConfigSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
