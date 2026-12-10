# Correm OneAuth — Admin console (Phase 6)

Superadmin web console (research doc 4.11 / 5.3 W1 / 9.9): React 19 + Vite + Tailwind CSS 4 + React Router.

To run it and sign in step by step (including the dev phone helper), see [docs/RUN-LOCALLY.md](../docs/RUN-LOCALLY.md#4-sign-in-to-the-admin-console-yourself-step-by-step).

## Screens

| Route | Screen |
|---|---|
| `/login` | Sign-in in steps: password → "Approve on your phone" (big 2-digit number, 2-minute countdown) → expired / denied / blocked → recovery code + email OTP. |
| `/` | Dashboard: stat cards, approvals vs denials over 30 days (SVG chart), critical alerts (token reuse, "this wasn't me", pending recovery), recent events. |
| `/users`, `/users/:id` | Users: search, filters, cursor pagination, invite, resend invite. Detail page with tabs (devices, sessions, audit, recovery) and actions (force sign-out, unlock, disable / enable). |
| `/devices` | All devices: owner, OS, app version, hardware key, attestation, last seen, revoke. |
| `/recovery` | Assisted recovery queue: safety-delay timer, the user's reason, approve / reject with identity-check notes. |
| `/audit` | Audit logs: filters (event type, user email or ID, device, result, date range, IP), expandable JSON, CSV export. |
| `/policies` | Security policies: grouped form, validation, sticky save / discard bar, confirmation with the changed groups. Final phase: **Risk & abuse rules** group (master switch, credential-stuffing thresholds / window / lock, denial and new-phone alert thresholds, impossible-travel alerts, superadmin alert e-mails and their interval) with the same limits as the backend `riskPolicySchema`; saved with the rest of the policy (phone re-approval, audited as the `riskPolicy` group). Older servers without `riskPolicy` show an explanation instead of the fields. |
| `/sessions` | Admin console sessions: current session marked, revoke one, revoke all others. |
| `/settings` | Profile, theme (light / dark / system), my approved phones, sign out. |
| `/status` | Public API health page. |

## Security model (doc 9.9)

- **Session:** an opaque `__Host-oneauth_admin` cookie (Secure, HttpOnly, SameSite=Lax), set by the API. JavaScript never sees it.
  - No tokens are kept in `localStorage` or `sessionStorage`; only the theme preference is stored.
- **CSRF:** the session's CSRF token is kept in memory and sent as `X-CSRF-Token` on POST, PUT, PATCH and DELETE.
  - The server also checks `Origin`.
  - After a page reload the console gets the token again from `GET /admin/me`.
- **Sensitive actions** need a fresh phone approval valid for 5 minutes: disable user, policy change, recovery approve / reject, device revoke, force sign-out.
  - `ReauthProvider` asks for the approval first, and again if the server answers `403 REAUTH_REQUIRED`.
  - Cancelling or denying the approval means nothing is sent.
- **Session end:**
  - Any 401 `ADMIN_SESSION_EXPIRED` sends the console to `/login?reason=expired`, which keeps the page you were on.
  - The idle warning appears 2 minutes before the 15-minute idle timeout.
  - A notice appears 5 minutes before the 12-hour limit.
- **UI safety:**
  - Every destructive action has a confirmation dialog.
  - Buttons that start a request ignore double clicks.
  - `/login?next=` only accepts in-app paths, so it cannot redirect to another site.

## Security headers (Phase 7)

`npm run build` puts a strict Content-Security-Policy `<meta>` tag into `dist/index.html` (built by `src/lib/csp.ts`, injected by the `oneauth-csp` plugin in `vite.config.ts`):

```
default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data:; img-src 'self' data:;
connect-src 'self' <origin of VITE_API_BASE_URL>; object-src 'none'; base-uri 'none'; form-action 'self';
frame-src 'none'; worker-src 'none'; manifest-src 'self'   (+ upgrade-insecure-requests for an https API)
```

- No inline scripts and no `eval`. Fonts are self-hosted. `connect-src` allows only the API origin given at build time, so rebuild when `VITE_API_BASE_URL` changes.
- The dev server (`npm run dev`) has no CSP: hot reload needs inline scripts.
- A `<meta>` CSP cannot set `frame-ancestors`. The web server that serves `dist/` must also send these headers:

```
Content-Security-Policy: <same policy as the meta tag>; frame-ancestors 'none'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: no-cache            (index.html only; hashed /assets/* may be cached for a long time)
```

## Design system

- **Source:** the Stitch designs (kept outside the repo).
- **Tokens:** [`src/theme/tokens.css`](src/theme/tokens.css) holds the CSS variables for light and `.dark`. The `@theme` block in [`src/index.css`](src/index.css) maps them to Tailwind utilities such as `bg-surface`, `text-on-surface-variant`, `bg-success-container`, `text-headline-lg` and `rounded-card`.
  - To restyle, replace these two files.
- **Components:** [`src/components/ui`](src/components/ui):
  - `Button` (busy state, double-submit safe);
  - fields: text, password, select, textarea, switch;
  - `Badge`, `Card`, `StatCard`, `PageHeader`;
  - states: empty / error / skeleton, `Notice`;
  - `DataTable` + `LoadMore`;
  - `Modal` + `ConfirmDialog` (focus trap, Escape, focus restored);
  - `Toast`, `Tabs` (arrow keys).
- **Icons and fonts:** Lucide icons and self-hosted Inter / JetBrains Mono. No CDN or third-party requests.
- **Comparison with Stitch:** `npm run test:e2e:admin` writes screenshots and the comparison notes to `docs/stitch-compare/` (local only, git-ignored).

## Scripts

| Command | What |
|---|---|
| `npm run dev` / `npm run build` / `npm run preview` | Vite dev server (:5710), production build, preview (:5711). |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint (React hooks / compiler rules). |
| `npm test` / `npm run test:cov` | Vitest + Testing Library: every screen's loading, empty, error, validation, 403, expired session, double click, confirmations and re-approval. |
| `npm run test:e2e` | Playwright with the backend mocked (`/status` health page). |
| `npm run test:e2e:admin` | Playwright against the **real** backend. The software-key phone (`npm run dev:approve`) answers the sign-in and re-approval requests. Includes axe accessibility checks (WCAG 2.1 A/AA, no serious / critical issues allowed) and writes screenshots to `docs/stitch-compare/`. |

## Configuration

`VITE_API_BASE_URL` and `VITE_API_TIMEOUT_MS` are documented in [.env.example](.env.example). There are no secrets in `VITE_*` variables.
