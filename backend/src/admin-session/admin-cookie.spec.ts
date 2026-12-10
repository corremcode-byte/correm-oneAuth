import {
  adminCookieName,
  adminCookieOptions,
  INSECURE_ADMIN_COOKIE,
  readAdminCookie,
  SECURE_ADMIN_COOKIE,
} from './admin-cookie.js';

const TOKEN = 'A'.repeat(43);

describe('admin session cookie', () => {
  it('uses the __Host- prefix whenever the cookie is Secure', () => {
    expect(adminCookieName(true)).toBe('__Host-oneauth_admin');
    expect(adminCookieName(true)).toBe(SECURE_ADMIN_COOKIE);
    expect(adminCookieName(false)).toBe(INSECURE_ADMIN_COOKIE);
  });

  it('attributes: HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, no Max-Age', () => {
    expect(adminCookieOptions(true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(adminCookieOptions(false).secure).toBe(false);
  });

  it.each([
    [`__Host-oneauth_admin=${TOKEN}`, TOKEN],
    [`a=1; __Host-oneauth_admin=${TOKEN}; b=2`, TOKEN],
    [`  __Host-oneauth_admin = ${TOKEN}  `, TOKEN],
  ])('reads %j', (header, expected) => {
    expect(readAdminCookie(header, SECURE_ADMIN_COOKIE)).toBe(expected);
  });

  it.each([
    [undefined],
    [''],
    [`oneauth_admin=${TOKEN}`],
    ['__Host-oneauth_admin=short'],
    [`__Host-oneauth_admin=${TOKEN}x`],
    [`__Host-oneauth_admin=${'A'.repeat(42)}%`],
    [`__Host-oneauth_admin`],
    [['array', 'header']],
  ])('refuses %j', (header) => {
    expect(readAdminCookie(header as never, SECURE_ADMIN_COOKIE)).toBeNull();
  });
});
