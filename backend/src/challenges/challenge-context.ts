import { isIP } from 'node:net';

/**
 * Sign-in context shown on the approving phone (doc 4.6: requesting app,
 * IP-based city, browser). Kept deliberately small: no third-party UA or GeoIP
 * database yet, so the location is best effort.
 */

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\/[\d.]+/, 'Edge'],
  [/\bOPR\/[\d.]+/, 'Opera'],
  [/\bSamsungBrowser\/[\d.]+/, 'Samsung Internet'],
  [/\bFirefox\/[\d.]+|\bFxiOS\/[\d.]+/, 'Firefox'],
  [/\bChrome\/[\d.]+|\bCriOS\/[\d.]+/, 'Chrome'],
  [/\bVersion\/[\d.]+.*Safari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/Windows NT/, 'Windows'],
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

/** Readable "Chrome on Windows" / "OneAuth app on Android (Pixel 9)". */
export function describeUserAgent(userAgent: string | null): string {
  if (!userAgent) return 'Unknown browser';
  // The OneAuth app sends "OneAuth/<version> (<platform>; <model>)".
  const app = /^OneAuth\/[\d.]+ \((android|ios); ([^)]{1,60})\)/i.exec(
    userAgent,
  );
  if (app?.[1] && app[2]) {
    const platform = app[1].toLowerCase() === 'ios' ? 'iOS' : 'Android';
    return `OneAuth app on ${platform} (${app[2].replace(/[^\w .,+-]/g, '').trim()})`;
  }
  const browser = BROWSERS.find(([re]) => re.test(userAgent))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(userAgent))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  if (browser) return browser;
  if (system) return `Unknown browser on ${system}`;
  return 'Unknown browser';
}

function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a = 0, b = 0] = ip.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  const lower = ip.toLowerCase();
  if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
  return (
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80')
  );
}

/**
 * Best-effort location. Without a GeoIP database only local addresses can be
 * named; everything else is "Unknown location" (never a guess).
 */
export function describeLocation(ip: string | null): string {
  if (!ip || isIP(ip) === 0) return 'Unknown location';
  if (isPrivateIp(ip)) return 'Local network';
  return 'Unknown location';
}
