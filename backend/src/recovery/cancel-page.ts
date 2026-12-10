import { createHash } from 'node:crypto';
import { escapeHtml } from '../notifications/email-templates.js';

/**
 * The "This was not me - cancel" landing page of the assisted-recovery email.
 * It works in any browser without the app (the user may have lost the phone).
 *
 * - GET shows a form and never changes anything (mail scanners prefetch links).
 * - The token travels in the URL fragment (#token=...), which browsers never
 *   send to a server; the small same-origin script copies it into the form
 *   (CSP `script-src 'self'` allows it, inline scripts stay blocked).
 * - Without JavaScript the user can paste the code from the link.
 */
export type CancelPageState = 'form' | 'cancelled' | 'not_open';

const TITLE: Record<CancelPageState, string> = {
  form: 'Cancel account recovery',
  cancelled: 'Recovery request cancelled',
  not_open: 'Nothing to cancel',
};

const BODY: Record<CancelPageState, string> = {
  form: `<p>Someone asked to recover your Correm OneAuth account. If this was not you, cancel the request. Nothing else on your account changes.</p>
<form method="post" action="cancel">
  <p id="token-row"><label for="token">Cancel code (the part after <code>#token=</code> in the email link)</label><br>
  <input id="token" name="token" autocomplete="off" spellcheck="false" maxlength="200" required></p>
  <p><button type="submit">This was not me - cancel the request</button></p>
</form>`,
  cancelled:
    '<p>The recovery request was cancelled. Nothing else changed on your account.</p><p>If you think someone is trying to take over your account, change your password and contact your administrator.</p>',
  not_open:
    '<p>This recovery request is no longer open: it was already cancelled, decided or it expired, or the link is incomplete.</p><p>If you think someone is trying to take over your account, contact your administrator.</p>',
};

const STYLE =
  'body{font-family:Arial,sans-serif;max-width:560px;margin:40px auto;padding:0 16px;line-height:1.5;color:#1a1a1a}button{padding:10px 16px;font-size:16px}input{width:100%;padding:8px;font-size:16px;box-sizing:border-box}';

/**
 * Phase 7: explicit CSP of the cancel page. Only the same-origin cancel.js may
 * run, only the one inline <style> (by hash) may apply, the form may only post
 * back to this origin, and nothing may frame the page.
 */
export const CANCEL_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  `style-src 'sha256-${createHash('sha256').update(STYLE, 'utf8').digest('base64')}'`,
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function renderCancelPage(state: CancelPageState): string {
  const title = escapeHtml(TITLE[state]);
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${title} - Correm OneAuth</title>`,
    `<style>${STYLE}</style>`,
    state === 'form' ? '<script src="cancel.js" defer></script>' : '',
    `</head><body><h1>${title}</h1>`,
    BODY[state],
    '</body></html>',
  ].join('');
}

/** Copies #token=... into the form and removes it from the address bar. */
export const CANCEL_PAGE_SCRIPT = `(function () {
  var match = /[#&]token=([A-Za-z0-9_-]{43})/.exec(window.location.hash || '');
  if (!match) return;
  var input = document.getElementById('token');
  var row = document.getElementById('token-row');
  if (input) input.value = match[1];
  if (row) row.style.display = 'none';
  if (window.history && window.history.replaceState) {
    window.history.replaceState(null, '', window.location.pathname);
  }
})();
`;
