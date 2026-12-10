import { apiOrigin, buildContentSecurityPolicy, cspMetaTag } from './csp';

describe('admin console CSP (Phase 7)', () => {
  it('allows only same-origin scripts and styles, and the API origin for fetch', () => {
    const csp = buildContentSecurityPolicy('http://localhost:4710');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("connect-src 'self' http://localhost:4710");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('uses only the origin of the API URL and upgrades requests for https', () => {
    const csp = buildContentSecurityPolicy('https://auth.correm.com/api/v1');
    expect(csp).toContain("connect-src 'self' https://auth.correm.com;");
    expect(csp).toContain('upgrade-insecure-requests');
  });

  it('falls back to same-origin only for a missing or invalid API URL', () => {
    for (const value of [undefined, '', 'not a url', 'javascript:alert(1)']) {
      expect(apiOrigin(value)).toBeNull();
      expect(buildContentSecurityPolicy(value)).toContain("connect-src 'self';");
    }
  });

  it('renders a meta tag', () => {
    expect(cspMetaTag('http://localhost:4710')).toMatch(
      /^<meta http-equiv="Content-Security-Policy" content="default-src 'self'; .*" \/>$/,
    );
  });
});
