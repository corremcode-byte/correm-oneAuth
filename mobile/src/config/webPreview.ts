import { Platform } from 'react-native';
import type { AppEnv } from './env';

/**
 * The browser build is a DEVELOPMENT PREVIEW ONLY (UI checks / Playwright):
 * secrets live in localStorage there, so it is never secure.
 * - a permanent "WEB PREVIEW - not secure" banner is shown;
 * - the app lock is skipped (no biometrics in a browser);
 * - a production build refuses to start on web.
 */
export function isWebPreview(os: string = Platform.OS): boolean {
  return os === 'web';
}

/** A config problem (shown by ConfigErrorScreen) or null. */
export function webPreviewProblem(env: Pick<AppEnv, 'appEnv'>, os: string = Platform.OS): string | null {
  if (isWebPreview(os) && env.appEnv === 'production') {
    return 'The web preview is not secure and cannot run as a production build. Use the iOS or Android app.';
  }
  return null;
}
