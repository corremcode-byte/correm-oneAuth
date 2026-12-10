/**
 * Phase 7: Content-Security-Policy of the built admin console.
 *
 * Injected into dist/index.html as a <meta http-equiv> tag by the Vite plugin
 * in vite.config.ts (production build only: the dev server needs inline
 * scripts for hot reload). The API origin comes from VITE_API_BASE_URL at
 * build time, so connect-src allows exactly that backend.
 *
 * A <meta> CSP cannot carry frame-ancestors: the web server must also send
 * it as a header (see frontend/README.md, "Security headers").
 */
export function apiOrigin(apiBaseUrl: string | undefined): string | null {
  if (!apiBaseUrl) return null;
  try {
    const url = new URL(apiBaseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(apiBaseUrl: string | undefined): string {
  const api = apiOrigin(apiBaseUrl);
  const directives: [string, string][] = [
    ['default-src', "'self'"],
    // No inline scripts, no eval: Vite emits only same-origin module files.
    ['script-src', "'self'"],
    // Tailwind CSS is one same-origin file; React style props use the CSSOM
    // (allowed without 'unsafe-inline').
    ['style-src', "'self'"],
    // Self-hosted fonts (@fontsource); tiny assets may be inlined as data:.
    ['font-src', "'self' data:"],
    ['img-src', "'self' data:"],
    ['connect-src', api ? `'self' ${api}` : "'self'"],
    ['object-src', "'none'"],
    ['base-uri', "'none'"],
    ['form-action', "'self'"],
    ['frame-src', "'none'"],
    ['worker-src', "'none'"],
    ['manifest-src', "'self'"],
  ];
  if (api?.startsWith('https://')) directives.push(['upgrade-insecure-requests', '']);
  return directives.map(([name, value]) => (value ? `${name} ${value}` : name)).join('; ');
}

/** The <meta> tag the build plugin injects into <head>. */
export function cspMetaTag(apiBaseUrl: string | undefined): string {
  const policy = buildContentSecurityPolicy(apiBaseUrl).replace(/"/g, '&quot;');
  return `<meta http-equiv="Content-Security-Policy" content="${policy}" />`;
}
