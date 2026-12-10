import { createHash } from 'node:crypto';
import {
  CANCEL_PAGE_CSP,
  CANCEL_PAGE_SCRIPT,
  renderCancelPage,
} from './cancel-page.js';

describe('cancel page', () => {
  it('form: POST form to the relative "cancel" path, external script only (CSP-safe)', () => {
    const html = renderCancelPage('form');
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<form method="post" action="cancel">');
    expect(html).toContain('<input id="token" name="token"');
    expect(html).toContain('<script src="cancel.js" defer></script>');
    // no inline script body and no inline event handlers
    expect(html).not.toMatch(/<script>(?!<\/script>)/);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).toContain('noindex');
  });

  it.each([
    ['cancelled', 'The recovery request was cancelled.'],
    ['not_open', 'no longer open'],
  ] as const)('%s page has no form and no script', (state, text) => {
    const html = renderCancelPage(state);
    expect(html).toContain(text);
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<script');
  });

  it('script only accepts a 43-char base64url token and strips the fragment', () => {
    expect(CANCEL_PAGE_SCRIPT).toContain('[A-Za-z0-9_-]{43}');
    expect(CANCEL_PAGE_SCRIPT).toContain('history.replaceState');
    expect(CANCEL_PAGE_SCRIPT).not.toContain('innerHTML');
    expect(CANCEL_PAGE_SCRIPT).not.toContain('fetch(');
  });

  it('Phase 7: has a strict CSP that allows exactly its own inline style', () => {
    const style = /<style>([^<]*)<\/style>/.exec(renderCancelPage('form'))?.[1];
    const hash = createHash('sha256')
      .update(style ?? '', 'utf8')
      .digest('base64');
    expect(CANCEL_PAGE_CSP).toContain(`style-src 'sha256-${hash}'`);
    expect(CANCEL_PAGE_CSP).toContain("default-src 'none'");
    expect(CANCEL_PAGE_CSP).toContain("script-src 'self'");
    expect(CANCEL_PAGE_CSP).toContain("form-action 'self'");
    expect(CANCEL_PAGE_CSP).toContain("frame-ancestors 'none'");
    expect(CANCEL_PAGE_CSP).not.toContain('unsafe-inline');
  });
});
