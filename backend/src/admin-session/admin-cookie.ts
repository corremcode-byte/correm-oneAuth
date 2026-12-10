import type { CookieOptions } from 'express';

/**
 * Web admin session cookie (doc 9.9): `__Host-` prefix, Secure, HttpOnly,
 * SameSite=Lax, Path=/, no Domain, no Max-Age (dies with the browser; the
 * server enforces idle 15 min / absolute 12 h on its own).
 *
 * `__Host-` requires Secure. Browsers accept Secure cookies from
 * http://localhost, so local development keeps the secure name. Only
 * ADMIN_COOKIE_SECURE=false (plain-http dev on another host, refused in
 * production) switches to a plain name without Secure.
 */
export const SECURE_ADMIN_COOKIE = '__Host-oneauth_admin';
export const INSECURE_ADMIN_COOKIE = 'oneauth_admin';

/** 32 random bytes as base64url = 43 characters. */
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function adminCookieName(secure: boolean): string {
  return secure ? SECURE_ADMIN_COOKIE : INSECURE_ADMIN_COOKIE;
}

export function adminCookieOptions(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/' };
}

/** Reads one cookie from a Cookie header; null unless it looks like a session token. */
export function readAdminCookie(
  header: string | string[] | undefined,
  name: string,
): string | null {
  if (typeof header !== 'string' || header.length === 0) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    return SESSION_TOKEN.test(value) ? value : null;
  }
  return null;
}
