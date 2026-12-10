import { compareVersions } from '../policies/policy.schema.js';

/** Headers the mobile app sends on every request (mobile/src/api/client.ts). */
export const APP_VERSION_HEADER = 'x-app-version';
export const APP_PLATFORM_HEADER = 'x-app-platform';

const SEMVER = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/**
 * Routes the force-update check never blocks: probes, public keys, the
 * bootstrap config (an outdated app must still read it), the web admin
 * (cookie sessions, never the mobile app) and the browser-only recovery
 * cancel page.
 */
const SKIPPED_PREFIXES = [
  '/health',
  '/.well-known',
  '/app/config',
  '/admin',
  '/auth/recovery/cancel',
  '/docs',
];

export function isSkippedPath(path: string): boolean {
  return SKIPPED_PREFIXES.some(
    (prefix) =>
      path === prefix ||
      path.startsWith(`${prefix}/`) ||
      path.startsWith(`${prefix}.`) ||
      path.startsWith(`${prefix}?`) ||
      (prefix === '/docs' && path.startsWith('/docs-json')),
  );
}

export type AppVersionVerdict =
  | { kind: 'skip' }
  | { kind: 'ok' }
  | { kind: 'update_required'; minVersion: string };

/**
 * Phase 7 force update (doc 3.x / 9.x): a request that says it comes from the
 * Android / iOS app must carry a valid version at or above the policy minimum.
 * Requests without an app platform header (browsers, server-to-server) are
 * not checked here.
 */
export function checkAppVersion(input: {
  path: string;
  platform: string | undefined;
  version: string | undefined;
  minAppVersion: { android: string; ios: string };
}): AppVersionVerdict {
  if (isSkippedPath(input.path)) return { kind: 'skip' };
  const platform = input.platform?.trim().toLowerCase();
  if (platform !== 'android' && platform !== 'ios') return { kind: 'skip' };
  const minVersion = input.minAppVersion[platform];
  const version = input.version?.trim();
  if (!version || !SEMVER.test(version)) {
    return { kind: 'update_required', minVersion };
  }
  return compareVersions(version, minVersion) < 0
    ? { kind: 'update_required', minVersion }
    : { kind: 'ok' };
}
