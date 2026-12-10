# Correm OneAuth — Phase Tracker

Source of truth: [Correm_OneAuth_Technical_Research.md](Correm_OneAuth_Technical_Research.md) (v2.0). Update this file at the end of every phase (CLAUDE.md rule 8).

| Phase | Name | Status |
|---|---|---|
| Setup | Project setup (monorepo, infra, tooling) | **Done — with Docker-dependent checks pending** (see below) |
| 0 | Technical spike (real devices) | Not started |
| 1 | Backend Core | **Done** — unit 1073/1073, e2e 87/87 on real PostgreSQL + Redis-protocol server (curl OTP step pending: dummy mailbox) |
| 2 | Mobile App Foundation | **Built + tested with mocks — real-device checks pending** (see below) |
| 3 | Authenticator Core (TOTP/HOTP) | **Built + tested with mocks / web preview — phone checks pending; Block 0 (key split) waiting for a backend decision** (see below) |
| 4 | Push Approval | **Built + tested (backend e2e on real PostgreSQL + Redis, mobile with mocks / web preview) — real FCM send + phone UAT pending** (see below) |
| 5 | Backup, Recovery, Device Management | **Built + tested (backend e2e on real PostgreSQL + Redis, mobile with mocks / contract / web preview) — phone UAT pending** (see below, and [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md)) |
| 6 | Web Admin + Superadmin | **Built + tested** (backend unit + e2e on real PostgreSQL + Redis, frontend component tests, Playwright against the **real** backend with a software-key phone + axe). Real-phone admin approval is still pending. See below and [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md). |
| 7 | Security Hardening (+ Stitch mobile UI) | **Built + tested** (backend unit + e2e on real PostgreSQL + Redis, mobile jest / contract / web-preview Playwright, Stitch screenshots). Real Play Integrity / App Attest / pinning on devices pending. See below and [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md) §7. |
| Final | Final phase: remaining features, APK prep, deploy guide, end-to-end verification | **Built + verified on the dev machine** (system E2E with software phones 12/12 on the real API + worker + mail sink; admin Playwright on the real backend 12/12). Phone, APK and HTTPS-host checks pending. See below and [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md) §0 (priority order). |
| 8 | Testing and Store Release | Not started |
| 9 | Future: Correm app integration | Future |

---

## Final phase — features, APK prep, deploy guide, end-to-end verification (2026-12-10)

Scope lock: **Android app + backend + web admin console**. No desktop builds. Nothing was built or tested for iOS; the existing iOS code stays as it is. The web preview is for UI testing only.

### Phase 7 decisions (approved by the user on 2026-12-10)

1. Device integrity is judged by the server only; no root / jailbreak check in the app.
2. In enforce mode Android needs Play Integrity **and** key attestation to pass.
3. Pinning ships OFF by default.
4. The Codes screen is never blocked (local data).
5. When the mode moves from monitor to enforce, devices already stored as `failed` are refused by the server on sensitive actions, approval answers included.
6. The 7 expo-doctor patch/minor upgrades were done.
7. Backend `effect` advisory: override pinned after a compatibility check.
8. The fork's lockfile integrity fields and the ±50 ms e2e timing change are accepted.

### Built — backend + admin console

- **Enforce vs. already-failed devices** (`backend/src/devices/attestation-gate.guard.ts`):
  - **Refused** with 403 `ATTESTATION_FAILED` + audit `device.integrity_blocked`: approval answers (`POST /challenges/:id/response`), all `/backups*`, `POST /me/recovery-codes`, and removing *another* device.
  - **Still allowed:** refresh, `/me`, push token, rename, removing this device, cancelling a recovery request.
- **App Attest assertion (iOS, server side only):**
  - optional header `X-OneAuth-App-Assertion`, verified in `device-signature.guard.ts` when the device has a stored App Attest key;
  - counter checked with compare-and-set;
  - failure → 401 + audit `device.app_assertion_failed`.
  - The iOS app does not send it yet (no iOS work in scope); documented in SECURITY-REVIEW, no dead client code.
- **Android attestation revocation status list** (`backend/src/attestation/attestation-status-list.ts`):
  - every certificate of the chain is checked by serial;
  - cached per Cache-Control (default 1 h, cap 24 h), stale copy kept up to 7 days;
  - monitor fails open (`revocation_unchecked`), enforce fails closed (`revocation_unavailable`);
  - env `ATTESTATION_STATUS_URL` (or `off`).
  - Checked live against Google's real list.
- **riskPolicy editor** in the admin console ("Risk & abuse rules", 13 fields, backend limits): confirmation + phone re-approval, audited with before/after.
- **Readable audit labels** for the Phase 7 / final events.
- **`effect` override** `3.22.6` (backend).
- **Fix:** the dashboard risk / token-reuse alert cards failed WCAG contrast (`text-error` on `bg-error-container/40`). They now use `text-on-error-container`. Found by axe in the real-backend Playwright run, after the system E2E had created real risk alerts.

### Built — mobile (Android)

- **Clipboard:**
  - the clear deadline is re-checked when the app returns to the foreground;
  - it clears only if the clipboard still holds the copied code.
- **Small Stitch items:**
  - "Offline - codes still work" pill;
  - HOTP "Counter-based · #14";
  - approval time "Just now" / "N min ago";
  - lock screen "Use PIN" (device credential) after a failed biometric attempt.
- **Expo patch/minor upgrades:** expo 58.1.2, react-native 0.88.2, expo-router 58.0.35, react-native-screens 4.31.0, expo-secure-store 58.0.4, expo-status-bar 58.0.6. `npm ls` clean, expo-doctor 20/20.
- **APK prep:**
  - `eas.json` preview profile → `apk`;
  - `app.config.ts` takes the API URL, package and `google-services.json` path from env;
  - release builds (`preview` / `production`) refuse a non-HTTPS API URL, so there is no cleartext in any release APK;
  - `mobile/.env.example` comments.

### Built — docs and dev tooling

- **Docs:**
  - [APK-BUILD.md](APK-BUILD.md) (Hinglish): Expo account, EAS build, signing-key backup, Firebase, backend URL options LAN / Cloudflare Tunnel / VPS, first-run checklist.
  - [DEPLOY.md](DEPLOY.md): Ubuntu VPS with Node 24, PostgreSQL 16, Valkey, Nginx + Let's Encrypt, systemd (API + worker), env permissions, backups + restore drill, logrotate, ufw, domains, production env checklist, Cloudflare Tunnel.
- **Mail sink** `scripts/dev-mail-sink.mjs`: a Mailpit replacement without Docker. It listens on 127.0.0.1 only, writes `.eml` files, and prints counts only.
- **System end-to-end test** `mobile/test/system/system.e2e.test.ts`:
  - opt-in with `SYSTEM_E2E=1`;
  - drives the real API + worker like the phone app and the admin console;
  - reads OTPs from the mail sink only (never Redis or the queue);
  - helper `test/system/nodeFetch.ts`, because jest-expo replaces the global `fetch`.
  - How to run: [RUN-LOCALLY.md](RUN-LOCALLY.md) §7.

### Tested (2026-12-10, Windows dev machine, PostgreSQL 16 :5442 + Memurai :6389, no phone)

| Check | Result |
|---|---|
| backend tsc / eslint | exit 0 / exit 0 |
| backend unit (Vitest) | 90 files, **1690 / 1690** |
| backend e2e (real PostgreSQL + Redis protocol) | 10 files, **200 / 200** (new `final-phase.e2e-spec.ts`) |
| **system E2E** (API :4711 + worker + mail sink, software phones; two runs in a row) | **12 / 12** both runs: health → admin sign-in (dev:approve) → invite + accept → phone A OTP + key registration → TOTP → B approved by A → deny → backup A / restore B → assisted recovery (re-auth, ticket, new phone E) → "This wasn't me" → policy change with re-auth + restore, audit CSV, sessions, admin logout → user logout |
| frontend tsc / eslint / unit | exit 0 / exit 0 / 10 files **92 / 92** |
| frontend Playwright, backend mocked | **3 / 3** |
| frontend Playwright, **real backend** + axe | **12 / 12** (incl. the new risk-rules test) |
| mobile tsc / eslint | exit 0 / exit 0 |
| mobile jest (`--maxWorkers=2`, after the Expo upgrades) | 36 suites, **827 passed**, 12 skipped (the opt-in system E2E file, run separately above), 0 failed |
| mobile Stitch screenshots (`STITCH_SCREENSHOTS=1`, dark + light) | **8 / 8**, 38 screenshots refreshed in `docs/stitch-compare-mobile/` |
| mobile Playwright web preview (after a fresh `web:export`) | **14 / 14** (8 Stitch screenshot tests skipped by default; run separately with `STITCH_SCREENSHOTS=1`, see below) |
| expo-doctor | **20 / 20** |
| prebuild dry run (`expo config --type introspect`, `EXPO_PUBLIC_APP_ENV=production`) | exit 0: package `com.correm.oneauth`, `allowBackup=false`, no `usesCleartextTraffic`, no `updates`; iOS ATS arbitrary loads off, local networking off |
| secrets:scan | 587 files, **0 findings** |
| lockfile:check | backend 702 / frontend 357 / mobile 1499, **0 problems** |
| npm audit `--omit=dev` | backend 0, frontend 0, mobile 24 moderate (tooling + `css-what` in react-native-svg, not reachable; see SECURITY-REVIEW) |
| revocation list live | Google list reachable (1850 entries, max-age 86400); backend parser: listed serial → revoked, unknown → ok |

### PENDING

- **Device:** everything in [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md) §0, in priority order.
- **User action:**
  - SMTP password change;
  - HTTPS host (tunnel or VPS);
  - Expo account + first APK;
  - Firebase.

### Decisions (taken by the user on 2026-12-10)

1. Recovery-request **cancel** from a failed device stays allowed in enforce mode (cancelling only protects the user).
2. Release APKs require HTTPS (no cleartext). The team deploys to a VPS with HTTPS.
3. Mobile `css-what` / jest tooling advisories: accepted (tooling only, not reachable); revisit with the next Expo SDK / Jest updates.
4. Remaining Stitch items (GeoIP, glass blur, desktop devices, ...): **none** will be built now; the owner asks if one is needed later.

Handover for the person who deploys: [DEPLOY-AND-APK-HANDOVER.md](DEPLOY-AND-APK-HANDOVER.md) (also given as a PDF).

---

## Phase 7 — Security Hardening + Stitch mobile UI (2026-12-09)

Scope: research doc 9.x / 12 (Phase 7) and the Stitch mobile designs (kept outside the repo). Review tables: [SECURITY-REVIEW.md](SECURITY-REVIEW.md) (ASVS L2 + MASVS). Stitch screen map, mismatch list and screenshots: `docs/stitch-compare-mobile/` (local only, git-ignored).

### Built — mobile UI (Part A, UI layer only)

- **Theme**: Stitch tokens added to `mobile/src/ui/theme.ts`. Old names kept as aliases.
  - Dark obsidian hero theme and a warm light theme, slate-indigo accent.
  - Radius 12/14/20/24.
  - Inter + Source Code Pro, bundled per weight and loaded while the splash is up.
- **Components**: React Native, not the Stitch HTML.
  - `components.tsx` restyled: Button with optional icon, TextField with focus ring, InfoBox `tone`, EmptyState `icon`.
  - New `kit.tsx`: Card, Badge, ListRow, IconButton, Fab, Sheet, Dialog, Skeleton, OtpBoxes, SearchField, ScreenHeader, StatusHero.
  - `otpComponents.tsx`: CountdownRing + ProgressRing, Toast.
  - Icons: `lucide-react-native`.
- **Codes hero screen**:
  - Code cards with tabular Source Code Pro digits.
  - Smooth countdown ring: one shared `Animated.Value` per period (`src/otp/ringClock.ts`), driven by the existing single ticker, one native-driver linear animation per period, transforms only, re-synced on foreground.
  - Last 5 s in red (card border, digits, ring, seconds).
  - Pulse on a new code; with "reduce motion" the ring jumps per second and there is no pulse.
  - Copy toast and haptics on copy / next HOTP code.
  - Search bar, Add FAB, skeleton loading, empty state with icon.
- **Other screens**:
  - Tab bar with icons, a "Codes" label and an approvals badge.
  - Welcome hero.
  - Sign-in / OTP headers; OTP uses 6 boxes with one real input, so autofill and paste still work.
  - Recovery codes as a numbered grid.
  - Approvals: list cards, and a detail screen with a details card, 2-digit boxes and Deny / Approve side by side.
  - Settings as grouped list rows with a backup badge.
  - Devices as cards with a "This phone" badge.
  - Lock screen, and status screens using StatusHero.
- **Unchanged**: every testID and accessibility label. Business logic, stores, API, crypto and device key are unchanged.

### Built — backend (Part B)

- **Attestation framework** (`backend/src/attestation/`), mode off / monitor / enforce from the policy:
  - Play Integrity verdict verification, with `requestHash` bound to the nonce.
  - Apple App Attest: CBOR, certificate chain to the Apple root, nonce, `keyId`, RP ID / AAGUID, counter; assertion verifier ready.
  - Android key attestation chain: pinned Google roots (including the 2026 ECDSA root), challenge = nonce, StrongBox / TEE level, root of trust, app id.
  - Fixtures through a test PKI.
- **Migration** `20261210100000_phase7_risk_attestation`, additive: `security_policies.risk_policy`, `devices.app_attest_public_key`, `devices.app_attest_counter`.
- **Risk rules** (`backend/src/risk/`), thresholds in `riskPolicy`; each rule writes to the audit log and alerts admins:
  - Credential stuffing → 30 min lock.
  - Many denied approvals, many new devices, impossible travel (IP prefix, no GeoIP) → alert.
  - Refresh-token reuse → superadmin email.
- **Force update**: a global guard returns 426 `APP_UPDATE_REQUIRED` on every request that has the mobile platform header.
- **`GET /app/config`** (public): `minAppVersion`, `attestation.mode`, and `certificatePinning` (`enforce` kill-switch + pins; env `CERT_PINNING_ENFORCE`, `CERT_PINNING_SPKI_SHA256`).
- **Headers**:
  - API: `default-src 'none'` CSP, HSTS, `no-referrer`, `no-store`.
  - Recovery cancel page: its own CSP.
  - Admin console: build-time `<meta>` CSP.
  - Cookie reviewed.
- **Scripts**:
  - `npm run secrets:scan`: secret scanning.
  - `npm run lockfile:check`: lockfile integrity check, `resolved` + `integrity` on every package.
  - `npm audit` summary.

### Built — mobile hardening (Part B)

- **Integrity evidence at registration** (`src/security/integrity.ts`, `integrityMessages.ts`, with vectors shared with the backend):
  - Android: Play Integrity token + Keystore attestation chain of the device key (challenge = nonce).
  - iOS: App Attest object + key id.
  - Best effort: on failure the evidence is simply missing.
- **Integrity signals** (`src/stores/integrityStore.ts`, `src/ui/IntegrityBanner.tsx`):
  - monitor + failed → warning banner;
  - enforce + failed → approvals, backup and recovery-request routes blocked;
  - `ATTESTATION_FAILED` → a clear message.
- **Certificate pinning** (`src/security/pinning.ts`):
  - Build flag, ≥ 2 SPKI pins (current + backup), default off.
  - Installed before the first request.
  - Remote kill-switch and rotation pins only from `/app/config` read over the pinned channel.
  - Fails closed if pinning was requested but cannot be installed.
- **Startup** (`src/services/networkSecurity.ts`): pins → `/app/config` → kill-switch, proactive force update, attestation mode. The existing global 426 handling is unchanged.
- **Platform**:
  - iOS ATS explicit (`NSAllowsArbitraryLoads=false`; local networking only outside production).
  - App Attest entitlement (`APP_ATTEST_ENV`).
  - iOS app-switcher blur for the whole app.
  - Android release: no cleartext, `allowBackup=false`, minSdk 24 / targetSdk 36.
  - No OTA (`expo-updates` absent).
  - Verified with `expo config --type introspect`.
- **Exact versions**: `@expo/app-integrity` 58.0.2 (not marked alpha in v58), `react-native-ssl-public-key-pinning` 1.2.6.

### Tested (2026-12-09, Windows dev machine; PostgreSQL 16 on 5442 + Memurai on 6389, no phone)

| Check | Result |
|---|---|
| backend `tsc --noEmit` / `eslint --max-warnings=0` | exit 0 / exit 0 |
| backend unit (Vitest) | 86 files, **1659 / 1659** |
| backend e2e (real PostgreSQL + Redis protocol) | 9 files, **194 / 194** (includes `phase7.e2e-spec.ts`) |
| `npm run secrets:scan` | 619 text files scanned, **0 findings** |
| `npm run lockfile:check` | backend 702 / frontend 357 / mobile 1498 packages, **0 problems** |
| `npm run scripts:test` | 8 / 8 |
| frontend tsc / eslint / unit | exit 0 / exit 0 / 8 files **83 / 83**; mocked Playwright 3/3 (CSP: 0 violations in Chromium) |
| mobile `tsc` / `eslint --max-warnings=0` | exit 0 / exit 0 |
| mobile jest (unit, component, contract vs. regenerated OpenAPI snapshot, 62 paths) | 35 suites, **810 / 810** |
| mobile Playwright web preview (incl. Stitch screenshot spec, dark + light) | **22 / 22**; 38 screenshots in `docs/stitch-compare-mobile/` |
| `expo-doctor` | 19 / 20 checks; 1 fails: patch/minor updates available for 7 existing Expo packages (not upgraded, decision 8) |
| prebuild dry run (`expo config --type introspect`, production env) | Android `allowBackup=false`, no cleartext; iOS ATS arbitrary loads off, local networking off, App Attest + time-sensitive entitlements; no `updates` |

### PENDING (device)

Listed in [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md) §7:
- real Play Integrity, key attestation and App Attest;
- pinning on a device (MITM, kill-switch, rotation);
- Stitch-vs-app comparison on a phone;
- FLAG_SECURE / app-switcher;
- force update on a device.

### Decisions (approved 2026-12-10, see the final phase)

1. Integrity is judged by the server only: no client-side root heuristics.
2. In enforce mode, Android needs Play Integrity **and** key attestation to pass; without the Play Integrity configuration every Android registration is blocked.
3. Pinning ships off; the kill-switch is honoured only over the pinned channel; a pinning build that cannot pin fails closed.
4. The codes screen is never blocked by integrity, because it is the user's own local data. Approvals, backup and recovery requests are blocked in enforce mode.
5. Approvals on a failed phone: blocked in the UI in enforce mode. Does the server also refuse signed answers from a `failed` device? The admin should confirm the policy.
6. The 19 Stitch elements we did not build (list in `stitch-compare-mobile/README.md`).
7. Backend dependency `effect` (3 high, Prisma CLI chain): wait for upstream, or add an `overrides` entry. Mobile: 22 moderate in build/test tooling.
8. expo-doctor reports patch/minor updates for 7 existing Expo packages. They were not upgraded (out of scope).
9. The backend lockfile was missing `resolved`/`integrity` fields (npm bug); they were filled in, with no version changes. A Phase 6 e2e timing assertion was loosened to ±50 ms.

### Known gaps

- No `riskPolicy` editor in the admin console (the API supports it).
- The App Attest assertion endpoint is not wired in.
- The Android attestation revocation list (CRL) is not checked.
- The clipboard clear timer cannot run while the app is suspended.
- No obfuscation / RASP (accepted).

---

## Phase 6 — Web Admin + Superadmin (2026-12-09)

Scope: backend admin authentication + admin API, and the React superadmin console (`frontend/`). Research doc 3.15, 4.6, 4.10, 4.11, 5.3 (W1), 8.2 (`admin_sessions`), 9.9, 12 (Phase 6).

Design: the Stitch designs (kept outside the repo). The screen mapping, the screenshots and the list of Stitch features the backend does not support are in `docs/stitch-compare/` (local only, git-ignored). How to run the console and sign in step by step: [docs/RUN-LOCALLY.md](RUN-LOCALLY.md).

### Built — backend

- **Migration `20261209100000_phase6_admin_sessions`** creates the `admin_sessions` table.
  - Doc fields: `id`, `session_hash` (SHA-256 of the cookie value, unique), `user_id`, `approved_by_device_id`, `ip`, `user_agent`, `idle_expires_at`, `absolute_expires_at`, `revoked_at`, `created_at`.
  - Added: `auth_method` (push | recovery_code), `last_seen_at`, `reauthenticated_at`, `revoke_reason`.
  - Additive only: the SQL-only objects of `schema_v1` are untouched.
- **Sign-in (doc 4.6 / 9.9)**:
  - `POST /admin/auth/login` checks email + password with the same lockout, rate limits and generic errors as the app.
    - Superadmin only; a normal user gets the same answer as a wrong password.
    - It creates a `login_admin` challenge (Phase 4 service) and returns `challengeId`, a `challengeToken` poll secret, the `number` (shown only in the browser), `expiresIn` and `fallback: recovery_code`.
  - `GET /admin/auth/challenge-status/:id`, with header `X-OneAuth-Challenge-Token`:
    - on approval it creates the session **once** and sets the cookie;
    - a second poll answers `completed`;
    - other answers: `pending` (with the number), `denied` (also for not-me), `expired`, `failed`.
  - `DELETE` on the same path cancels the request.
- **Cookie** `__Host-oneauth_admin`: Secure, HttpOnly, SameSite=Lax, Path=/, no Domain, no Max-Age.
  - Idle 15 min and absolute 12 h, from `session_policy.adminIdleMinutes` (5–15) and `adminAbsoluteHours` (1–12): policies can only shorten them.
  - The session is server-side; the idle expiry slides at most every 15 s.
  - `ADMIN_COOKIE_SECURE=false` (dev on a non-localhost host only, refused in production) switches to `oneauth_admin` without Secure.
  - Browsers accept Secure cookies on `http://localhost`, so local dev works with the default.
- **Fallback instead of TOTP**: recovery code (single use) + email OTP.
  - `POST /admin/auth/challenge-status/:id/fallback` takes the recovery code; a wrong code counts toward the lockout. It then emails an `admin_login` OTP.
  - `.../fallback/verify` signs in. The OTP is bound to the challenge and to the browser's poll token. The recovery code is consumed only at this step.
  - An `admin_login` OTP is refused on the app's `/auth/verify-otp`.
- **CSRF + Origin**: every POST / PUT / PATCH / DELETE needs:
  - an `Origin` that is in `CORS_ORIGINS` (a missing Origin is refused), and
  - `X-CSRF-Token` = HMAC(COOKIE_SECRETS, session id). Rotation-aware, so the token can be fetched again after a page reload from `GET /admin/me`.
  - Login, fallback and cancel also check the Origin (no login CSRF).
  - Rejections are audited (`admin.csrf.rejected`).
- **Re-approval (doc 9.9)**:
  - `POST /admin/auth/reauth` creates a `generic` challenge from "oneauth-admin", bound to the session.
  - `GET /admin/auth/reauth/:id` marks the session `reauthenticated_at` once the phone approves.
  - It is required within `ADMIN_REAUTH_SECONDS` (default 300) for: disable user, `PUT /admin/policies`, recovery approve / reject, device revoke and force sign-out. Otherwise the answer is `403 REAUTH_REQUIRED`.
- **Admin endpoints now accept the session cookie only.** Bearer tokens, including a superadmin's, get 401 (doc 4.11).
  - Migrated: users, invite, status, audit, recovery requests and admin devices.
  - Disabling a user also ends their admin sessions.
- **New endpoints**:
  - `GET /admin/me`;
  - `GET /admin/auth/session` (peek, does not extend the idle time);
  - `POST /admin/auth/keepalive` and `POST /admin/auth/logout`;
  - `GET /admin/stats`: users by status, active / attested devices, approvals / denials / failed logins today, a 30-day series, pending recovery, alerts (token reuse, not-me, pending recovery);
  - `GET/PUT /admin/policies`: strict validation, an audit row with the changed groups before / after;
  - `GET /admin/users/:id`: phone sessions, admin sessions, recovery codes left;
  - `POST /admin/users/:id/force-signout`;
  - `GET /admin/devices`: global, with filters and pagination;
  - `GET /admin/sessions` and `POST /admin/sessions/:id/revoke`;
  - `GET /admin/audit/event-types`;
  - `GET /admin/audit/export.csv`: streamed, same filters, capped at `ADMIN_AUDIT_EXPORT_MAX_ROWS`, formula-injection safe, audited.
- **New filters**: the audit list takes `userId` (actor or target), `deviceId` and `ip`, and returns actor / target emails; the recovery list takes `userId`.
- **Audit**: login (failure / approval requested / success), fallback, logout, session expired / revoked, re-approval, CSRF rejected, force sign-out, policy updated, audit exported. New error codes: `ADMIN_SESSION_EXPIRED`, `CSRF_INVALID`, `ORIGIN_NOT_ALLOWED`, `REAUTH_REQUIRED`.
- **Rate limits**:
  - `adminLogin`: 10/min per IP, 5/min per IP + account, 20/hour per account;
  - challenge status: 90/min;
  - fallback: 5/min;
  - re-approval: 10 per 5 min per user;
  - CSV export: 5 per 5 min.
- **Dev helper `npm run dev:approve`** (scripts/dev-approve.ts, logic + tests in `src/dev-tools`): a software P-256 key plays the superadmin's phone over the real HTTP API (`enroll`, `list`, `approve [--number NN | --auto | --deny | --not-me]`, `remove`).
  - It refuses anything but `NODE_ENV=development`.
  - Its state file `backend/.dev-device.json` is git-ignored.
- **Mobile** (additive): a `generic` request is titled "Confirm an admin action?" on the phone.
- **OpenAPI snapshot** for the mobile contract test regenerated: 61 paths, additions only.

### Built — frontend (`frontend/`)

- **Design system** extracted from Stitch:
  - tokens in `src/theme/tokens.css` (light + dark CSS variables) and the `@theme` block in `src/index.css`;
  - typography in Inter + JetBrains Mono (self-hosted);
  - Lucide icons (no CDN).
- **Reusable components**: Button (double-submit safe), fields, Switch, Badge, Card / StatCard, states (empty / error / skeleton / notice), DataTable + Load more, Modal / ConfirmDialog (focus trap), Toast, Tabs.
- **App shell** as in Stitch:
  - 240 px sidebar, with a drawer below 1024 px and a pending-recovery badge;
  - 64 px top bar with the theme toggle and a profile menu;
  - API health shown in the sidebar footer.
- **Route guard and session handling** (`RequireAuth`, `AuthProvider`, `SessionWatcher`):
  - the CSRF token is kept in memory only;
  - a 401 leads to `/login?reason=expired&next=…`;
  - idle warning with "Stay signed in" (keepalive), and a notice before the 12-hour limit.
- **Re-approval** (`ReauthProvider`): the "Confirm on your phone" dialog with the number and a countdown, polling every 2 s.
  - It runs before the action unless an approval is still valid, and again on `403 REAUTH_REQUIRED`.
  - Cancel or deny means the action is not sent.
- **Screens**: Login (all steps), Dashboard, Users + detail, Devices, Recovery, Audit, Policies, Admin sessions, Settings, 404 / 403, and `/status` (API health). The list is in `frontend/README.md`.

### Tested

Run on 2026-12-09 on this machine (PostgreSQL 16 :5442, Memurai :6389, API :4710 from `dist/`, dev DB).

| # | Check | Result |
|---|---|---|
| 1 | backend `tsc --noEmit` | PASS: 0 errors |
| 2 | backend `eslint` | PASS: 0 problems |
| 3 | backend unit (Vitest) | PASS: 77 files, **1538/1538** (Phase 5: 1418) |
| 4 | backend e2e (Supertest, real PostgreSQL + Redis) | PASS: 8 files, **184/184** (Phase 5: 152). New `admin-console.e2e-spec.ts` (31 tests). Phase 1 / 5 admin tests migrated to the session cookie. |
| 5 | frontend `typecheck` + `lint` | PASS: 0 errors, 0 warnings |
| 6 | frontend unit / component (Vitest + Testing Library) | PASS: 7 files, **78/78**. Coverage: statements 82.8 %, branches 74.0 %, functions 83.3 %, lines 86.1 %. |
| 7 | frontend Playwright with the backend mocked (`/status`) | PASS: **3/3** |
| 8 | frontend Playwright against the **real backend**, phone = `dev:approve` software key, axe WCAG 2.1 A/AA on 9 screens | PASS: **11/11**, no serious or critical axe findings |
| 9 | frontend production build | PASS: JS 389 kB (117.6 kB gzip), CSS 50.8 kB (15.9 kB gzip), 1.39 MB on disk in total (fonts 0.96 MB in 65 files; the browser loads only the unicode ranges it needs) |
| 10 | mobile typecheck / lint / Jest after the `generic` title change (+ contract test with the new 61-path OpenAPI snapshot) | typecheck 0, lint 0. Jest `--maxWorkers=2`: 737/738. The one failure is the known first-render timeout under machine load in `accountsScreens.test.tsx` (the API and Vite were running); the same file alone passes **43/43**. No Phase 6 code is involved. |
| 11 | Real phone approving an admin sign-in | **PENDING (device)**, see LIVE-TEST-TODO section 6 |

What the new backend e2e file covers:

- full sign-in with cookie attributes (`__Host-`, HttpOnly, Secure, SameSite=Lax, no Domain / Max-Age); the DB stores only the hash; the session is created once;
- the phone never sees the number;
- a non-superadmin gets the same answer as a wrong password;
- Origin needed for login;
- validation;
- no-phone → 409;
- wrong / foreign poll token → 404;
- deny, expired, wrong number 3x → failed, cancel;
- lockout / rate limit → 429;
- recovery-code fallback (wrong code, OTP, single use);
- CSRF missing / wrong → 403 and audited; Origin foreign / missing → 403;
- no or garbage cookie and bearer → 401;
- idle and absolute expiry → 401, revoked and audited;
- sliding vs peek;
- logout (cookie cleared, a second logout → 401);
- concurrent sessions + revoke; own revoke → 400;
- demoted admin → 401;
- re-approval required, expired after 5 min, bound to its session, denial;
- stats; policy validation + audit + restore;
- user detail + recovery filter;
- force sign-out (needs re-approval; refresh dies, sessions end);
- disabling a superadmin ends their sessions;
- devices list filters;
- audit filters + emails;
- CSV (headers, formula injection neutralised, audited);
- every admin action audited.

The frontend component tests cover, per screen, UAT style:

- loading, empty, error + retry;
- validation;
- 403 permission message;
- expired session → login;
- double click → one request;
- confirmation dialogs (cancel sends nothing);
- re-approval approved / denied / cancelled;
- server `REAUTH_REQUIRED` → retry;
- the idle warning (keepalive, then sign-out);
- theme persistence;
- CSV download.

Fixed while testing:

- `useCountdown` showed 02:02 for a moment. It is now capped at the server's `expiresIn`.
- Form labels clashed with field labels on the recovery-code step.
- The e2e "Deny" test run three times locked the dev superadmin. That is correct behaviour (3 denials → 15 min lock), so the real-backend e2e setup now resets that lock and the admin-login counters in the **dev** store only.
- A stale Vite lock file pointed to a PID that now belongs to another user's process. Only our lock file was removed; the other process was not touched.

### PENDING

- **Real phone:** admin sign-in and re-approval approved on a real phone; the fallback email in a real inbox.
- **Production setup:** HTTPS domains with production cookie / CSP; other browsers (Safari: Secure cookie on localhost not verified); a screen-reader pass.
- The full list with how to test and the expected results is in [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md), section 6.

### Decisions

1. **TOTP fallback skipped (as you asked).** The admin fallback is a single-use recovery code + email OTP. The backend has no admin TOTP secret yet. Adding real TOTP for admins (enrolment, encrypted secret, verify) would be a separate decision.
2. **CSRF is session-bound**: an HMAC of the session id with `COOKIE_SECRETS`, rather than a double-submit cookie. The console and API are on different origins (5710 / 4710, later admin. / auth.), so JavaScript could not read a double-submit cookie. The token can be fetched again after a reload and survives secret rotation.
3. **Admin session timeouts are editable but capped** (idle 5–15 min, absolute 1–12 h) in `session_policy`. Stitch showed one "Admin session timeout (hrs)" field; the doc's AAL3 limits stay the maximum.
4. **Re-approval uses a `generic` challenge** ("Confirm an admin action?" on the phone). One approval covers 5 minutes of sensitive actions in that session (`ADMIN_REAUTH_SECONDS`).
5. **Force sign-out** revokes the user's app refresh tokens and admin sessions. Their phones stay registered but must sign in again. Signing yourself out everywhere keeps the current console session.
6. **Icons and fonts are self-hosted** (Lucide, @fontsource) instead of the Stitch CDN Material Symbols / Google Fonts, for CSP and no third parties.
7. **Stitch features without backend support were not built.** They are listed in `docs/stitch-compare/README.md` (local only): global search, roles beyond user / superadmin, bulk actions, trends, Reset MFA, GeoIP location, helpdesk ticket ids, admin password change, the Lock-account button, etc. Please decide which ones to add.
8. **The real-backend Playwright suite changes dev data** (invites `e2e.*@example.com` users and a recovery request; policy changes are restored) and resets the dev-only lock / rate-limit counters of the seed superadmin before each run.

### Known gaps

- No CSP header of its own for the console yet (it is static files; the hosting layer sets it in Phase 7). The backend sends Helmet headers.
- No Docker-based run of the real-backend Playwright suite (this machine runs native PostgreSQL + Memurai).

---

## Phase 5 — Backup, Recovery, Device Management (2026-12-08)

Scope: backend + mobile (additive); admin screens come in Phase 6 (admin API only, bearer + superadmin role). Research doc 3.17, 3.18, 4.7, 4.8, 4.9, 8.2, 9.8, 9.12. Phone UAT: [mobile/UAT-PHASE5.md](../mobile/UAT-PHASE5.md). Everything still needing a phone / real service: [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md). Mobile details: [mobile/README.md](../mobile/README.md#backup-recovery-and-devices-phase-5).

### Built — backend

- **Encrypted backups** (`src/backups`, table `backups`, migration `20261208100000_phase5_backup_recovery`; SQL-only objects of `schema_v1` untouched). The server stores only ciphertext + wrapped key + KDF parameters and validates their **shape**:
  - format version 1, `AES-256-GCM`;
  - KDF allow-list: Argon2id 19–256 MiB, t 2–10, p 1–4, or scrypt 2^15–2^20 (r 8–16), salt 16–64 bytes;
  - wrapped key exactly 60 bytes;
  - strict base64.
- **Backup endpoints**:
  - `PUT /backups`: device-signed; optimistic concurrency with `baseVersion` (409 `BACKUP_VERSION_CONFLICT` + `latestVersion`); 413 `BACKUP_TOO_LARGE`; the route body limit follows `BACKUP_MAX_BYTES`; keeps the newest `BACKUP_KEEP_VERSIONS` (5) and prunes the rest.
  - `GET /backups`: bearer only, metadata only (never ciphertext).
  - `GET /backups/latest` and `GET /backups/:version`: device-signed, rate limited 10/h per device + 30/day per user.
  - `POST /backups/:version/restored`: audit.
  - `DELETE /backups`: device-signed; deletes every version and sends an email.
  - Every upload, download, restore, delete and prune is audited.
- **Devices**:
  - `PATCH /devices/:id` rename: signed, 1–64 characters, no control characters.
  - The device list has `isCurrent` and `revokeReason`.
  - A revoked device gets **`401 DEVICE_REVOKED` with `details.wipe`** on any call (bearer or signed refresh). The phone wipes itself.
  - Admin: `GET /admin/users/:id/devices` and `POST /admin/devices/:id/revoke` (idempotent, audited, emails the user).
- **Recovery codes**: `GET /me/recovery-codes/status` returns `{remaining, total, low}`. Using a recovery code revokes all other devices (they wipe on their next call) and emails "recovery completed".
- **Superadmin-assisted recovery** (`src/recovery`):
  - `POST /auth/recovery/request`: anonymous; same 202 for any email; rate limited per IP + per account. It emails the user (with a **cancel link**) and every active superadmin.
  - Admin list / approve / reject. Approval is allowed only after `recoveryPolicy.assistedDelayHours` (24 h; 409 `RECOVERY_DELAY_NOT_ELAPSED`). Approving emails a **one-time recovery ticket** (48 h, stored hashed).
  - `POST /auth/recovery/use` with `recoveryTicket` → OTP → new device; all old devices are revoked.
  - User-side cancel:
    - `GET /me/recovery-requests` and `POST /me/recovery-requests/:id/cancel` (signed);
    - the email link opens a **backend HTML page** (`GET/POST /auth/recovery/cancel`; the page works under the Helmet CSP with an external same-origin script; the token travels in the URL fragment / form body, never in a logged URL).
  - Undecided requests expire after 7 days (maintenance job).
  - Policy `recoveryPolicy` lives in `security_policies`. Audit `recovery.*`. 8 new email templates.
- **Postgres session time zone fix**: `PrismaService` + seed connect with `options: '-c TimeZone=UTC'` (`PG_SESSION_OPTIONS`). `@prisma/adapter-pg` mis-read `timestamptz` on a non-UTC server (this dev PostgreSQL runs in Asia/Calcutta → 5.5 h shift; found by the expiry e2e tests). There is a regression e2e test. Rows written earlier in the dev DB may be shifted (dev data only).
- `npm run openapi:snapshot`: tsc build + `SwaggerModule` → `mobile/test/contract/openapi.snapshot.json` (42 paths). `.openapi-build/` is git-ignored.
- New env: `BACKUP_MAX_BYTES` (262144) and `BACKUP_KEEP_VERSIONS` (5), in `env.schema.ts` and `.env.example`.

### Built — mobile

- **Backup crypto** (`src/backup/format.ts`):
  - a random backup key (BK) encrypts the vault document (AES-256-GCM);
  - BK is wrapped with Argon2id(passphrase NFKC, m=19 MiB, t=2, p=1) via `@noble/hashes` (async + progress; scrypt accepted on restore);
  - KDF allow-list (mirrors the backend);
  - `benchmarkKdf`;
  - format version 1 checks (`unsupported_format` vs `corrupt`).
  - The passphrase is never stored or sent.
- **`BackupService`**:
  - turn on / change passphrase (same BK, new salt) / turn off (signed DELETE, then the local key is deleted);
  - auto-backup debounced 5 s on content changes only, single flight;
  - offline queue with retry after 30 s / 2 min / 10 min and when back online;
  - conflict state with overwrite;
  - restore: prepare (download + unwrap + preview), then complete (merge / replace / discard an unreadable vault); `markRestored`; adopts the BK and continues from the newest server version.
  - BK + state live in SecureStore and are wiped on sign-out.
- **`VaultService`**: `exportBackup`, `inspectBackup`, `restoreBackup` (merge dedups by secret or issuer + name, HOTP counter only forward), `contentRevision`.
- **Screens**:
  - backup status + versions;
  - turn on / change passphrase: big warning, confirm, strength meter, "I understand", KDF progress;
  - restore: wrong passphrase, preview, merge / replace confirm, damaged vault;
  - recovery codes status: remaining, low, none, regenerate;
  - recovery requests: cancel;
  - assisted recovery (ask an administrator);
  - recovery ticket mode;
  - devices: rename, *This phone* badge, key protection / app check;
  - sign-out choices (keep / erase accounts);
  - "This phone was removed" + wipe;
  - Accounts "Restore from backup" when the vault is damaged.
- **Web preview demo account** (browser only): an in-browser fake backend, so the signed-in Phase 5 screens can be clicked with the real vault + backup crypto. It refuses to start on Android / iOS.
- Android `allowBackup="false"` verified in the generated manifest.

### Tested

Run on 2026-12-08 on the Windows dev machine, with PostgreSQL 16 on port 5442 and Memurai on port 6389. No Docker, no phone.

| # | Check | Result |
|---|---|---|
| 1 | backend `tsc --noEmit` | PASS: 0 errors |
| 2 | backend `eslint` | PASS: 0 problems |
| 3 | backend unit tests (Vitest) | PASS: 70 files, **1418/1418** (Phase 4: 1260) |
| 4 | backend e2e tests (Supertest, real PostgreSQL + Redis protocol) | PASS: 7 files, **152/152** (Phase 4: 112). New file `backups-recovery.e2e-spec.ts` has 38 tests (see the list below the table). |
| 5 | mobile `npm run typecheck` | PASS: 0 errors |
| 6 | mobile `npm run lint` | PASS: 0 errors, 0 warnings |
| 7 | mobile Jest (`--coverage --maxWorkers=2`) | PASS: 29 suites, **738/738** (Phase 4: 598). Coverage: statements 91.21 %, branches 85.11 %, functions 86.73 %, lines 92.54 %. |
| 8 | Crypto cross-platform vectors (part of #7) | PASS. Checked against node:crypto: Argon2id and scrypt byte for byte, AES-GCM key wrap and backup document both ways, NFKC passphrases, the KDF allow-list, a format from the future. A backup sealed with node:crypto restores in the app and gives the RFC 6238 code 287082 at T=59 s. |
| 9 | Contract test over real HTTP (part of #7) | PASS. Uses the backend's own schemas: `uploadBackupSchema`, `renameDeviceSchema`, `recoveryRequestSchema`, `recoveryUseSchema` (ticket). Signed backup and device routes are checked like `DeviceSignatureGuard`. Every route the app called exists in a fresh OpenAPI snapshot (42 paths). |
| 10 | Playwright web preview (Chromium) | PASS: **14/14**. The 8 earlier tests plus 6 new Phase 5 tests (see the list below the table). |
| 11 | `npx expo-doctor` | PASS: 20/20 |
| 12 | `npx expo prebuild --no-install --platform android` | PASS. The generated manifest has `android:allowBackup="false"` plus the SecureStore backup / data-extraction rules. `android/` is git-ignored; `local.properties` was restored afterwards. |
| 13 | Real phone: KDF speed, biometric prompts, wipe-on-reconnect, Google backup exclusion | **PENDING (device)**. See UAT-PHASE5 and LIVE-TEST-TODO. |

What the new backend e2e file covers:

- the clock regression (adapter time zone);
- backups: round trip, 404 when empty, 409 conflict and concurrent uploads, pruning to 5, 413 and the body limit, malformed bodies, permissions, cross-user 404, 429 on download, restored audit, DELETE;
- recovery codes: status, and a used code revoking the old device (it then gets `DEVICE_REVOKED`);
- assisted recovery: the generic 202 answer, validation, duplicates, IP rate limit, the full flow with a ticket, reject, admin permissions, expiry, the HTML cancel page, in-app cancel;
- devices: list fields, rename, deleting your own device (`DEVICE_REVOKED`), admin revoke (idempotent) and its permissions.

The 6 new Playwright tests use the demo account (in-browser fake backend):

- devices: badge, rename with validation, remove;
- recovery codes: low warning, regenerate, codes shown once;
- recovery requests: cancel;
- backup: weak passphrase refused, turn on with the real Argon2id in the browser, wrong passphrase, merge restore, turn off;
- assisted recovery request (backend mocked with `page.route`);
- recovery-ticket mode, ending on the OTP screen.

The mobile unit and screen tests cover these UAT cases:

- happy paths;
- validation: passphrase rule, confirm, checkbox, device name, ticket format, reason length;
- empty states: no versions, no requests;
- loading states;
- permission / biometric cancel: blocked upload, regenerate, back up now;
- expired session;
- double taps: back up now, assisted request;
- network failure / 5xx / 429 with retry;
- conflict;
- damaged vault;
- leaving restore forgets the key;
- the passphrase is never stored or sent.

Fixed while testing:

- **Postgres session time zone** (see Built — backend).
- **Duplicate screens on web.** "Done" after turning on backup, restore and "Back to sign in" used `router.replace`, so the same screen ended up twice in the stack: Playwright found two `backup-on` elements, and Back led to a copy. They now use `router.dismissTo`. The backup screen also reloads its versions list when the backup state changes.
- **Jest under load.** A full run with coverage on all cores timed out the first render of 4 screen suites (155 s each on this machine). The same suites alone pass 172/172; the full run with `--maxWorkers=2` passes 738/738.
- The first Playwright run also timed out 2 demo tests, because backend tests were running at the same time. The rerun with nothing else running passed.

### PENDING (device) — phones / real services

- [mobile/UAT-PHASE5.md](../mobile/UAT-PHASE5.md) on two phones: real Argon2id speed on a mid-range phone, auto-backup with real biometric prompts, restore on a second phone, wipe of a removed phone, emails in a real inbox, Android Google-backup exclusion, iOS.
- The full list with how to test and expected results: [LIVE-TEST-TODO.md](LIVE-TEST-TODO.md).

### Decisions

1. **APPROVED (you): backup upload is a signed `PUT`**, and the email cancel link opens a **backend HTML page**.
2. **Passphrase rule**: at least 14 characters and strength score ≥ 3 (0–4 estimate: length, character variety, repeats / sequences, service words, the user's name / email). The doc only says "strong"; the exact threshold is my choice.
3. **KDF**: Argon2id m=19 MiB, t=2, p=1 (OWASP minimum). Under Jest one run takes ~5 s; the real phone time is **PENDING (device)**. If it is > 3 s on a mid-range phone, a lower memory needs a decision: 19 MiB is the floor of the allow-list on the server and the app (format change).
4. **Backup state is wiped on sign-out** (with the session). After signing in again: restore, or turn backup on again.
5. **`GET /backups` is bearer only** (metadata, no ciphertext), like the Phase 4 GETs. Downloads stay device-signed.
6. **Admin recovery / device endpoints are bearer + superadmin role** until the Phase 6 admin login (with its push approval) exists.
7. **Recovery alerts use email + the in-app list**, not push (the user's phone is usually the lost one).
8. **Web preview demo account**: there is no hardware key on the web, so the signed-in screens run against an in-browser fake backend (never on phones; no real account).
9. **PostgreSQL session TimeZone=UTC** (bug fix, see above).

### Known gaps

- No admin web UI for recovery requests / device revoke (Phase 6; the admin API exists).
- No real-phone verification of KDF speed, biometric prompt count, wipe-on-reconnect or Google backup exclusion.
- The conflict screen offers restore or overwrite. There is no automatic three-way merge.
- `npm run format:check` (mobile) still reports older Phase 2/3 files (unchanged); the new Phase 5 files are Prettier-formatted.

---

## Phase 4 — Push Approval (number matching) (2026-12-08)

Scope: backend + mobile (additive); the web admin UI comes in Phase 6 (only the backend service for admin-login challenges exists). Research doc 3.20, 3.21, 4.3, 4.6, 5.1 (A6), 5.2 (B3, B4, B7), 7.5, 9.4. Block 0 (key split) skipped as instructed. Access-token TTL is 30 min (`JWT_ACCESS_TOKEN_TTL_SECONDS=1800` in `backend/.env` + `.env.example`). Phone UAT: [mobile/UAT-PHASE4.md](../mobile/UAT-PHASE4.md). Mobile details: [mobile/README.md](../mobile/README.md#push-approvals-phase-4).

### Built — backend

- **Challenges (B4)** live in Valkey only (no table); results go to `audit_logs`.
  - Storage: hash `challenge:{userId}:<id>` (TTL = 2 min + 5 min result retention) and an open-set zset. Atomic Lua scripts handle create (max 3 open), respond (expired / answered / number mismatch with an attempts counter / failed / ok, single use) and finish.
  - Fields: id (random UUID), userId, type (`login_admin` | `device_registration` | `generic`), requestingApplication (default `oneauth-admin`), a 2-digit number, context (IP, best-effort location, user agent → "Chrome on Windows" / "OneAuth app on Android (model)"), status, attempts.
- **Endpoints**:
  - `GET /challenges/pending` and `GET /challenges/:id`: **bearer-only** (access token; revoked device / disabled user → 401), rate limited 60/min per device (device id from the token). No device signature, so loading costs no biometric prompt. They never return the number.
  - `POST /challenges/:id/response` `{decision approve|deny|not_me, number?, signature}`. **One body signature** over `ONEAUTH-CHALLENGE-V1\nid\ndecision\nnumber\ntimestamp\nnonce`. The headers carry device id, timestamp and nonce (nonce single use). `ChallengeResponseSignatureGuard` checks it and the service checks it again.
  - `GET` / `DELETE /auth/challenge-status`: the new phone polls or cancels with the `X-OneAuth-Challenge-Token` header (never in a URL).
  - `PATCH /devices/me/push-token`: set, move or clear the token, device-signed.
  - `POST /challenges` is **service-only** (`ChallengesService.create`), not exposed over HTTP.
- **Error handling**: expired 410, replayed nonce 401, wrong number 400 with `remainingAttempts` (3 tries, then `failed`), another user's or an unknown id 404 (no oracle), revoked device 401, double answer 409.
- **MFA-fatigue protection**:
  - max 3 open challenges per user;
  - creation limited to 10 per 15 min;
  - rate limits on read, respond, status and push-token;
  - 3 denials (or failed number checks) in 15 min lock the account for 15 min;
  - **not_me** cancels all open requests, locks the account for 30 min, emails every active superadmin (`approval_not_me_admin`) and the user (`approval_lock`), and is audited.
  - All values are in the policy `lockout` (`approvalMaxDenials`, `approvalDenialWindowSeconds`, `approvalLockSeconds`, `notMeLockSeconds`) and in env (`CHALLENGE_*`).
- **New-device approval (B3)**: `POST /auth/login` for an account with devices:
  - at `max_devices` → 409 `MAX_DEVICES_REACHED`;
  - otherwise it creates a `device_registration` challenge and answers `approval_required` with challengeId, challengeToken, number, expiresIn, expiresAt and `fallback: recovery_code`, instead of the old 501.
  - When the request is approved, the status endpoint hands out a registration ticket (`approved_device`) **once**.
  - The recovery-code path is unchanged. `first_device` registration with existing devices → 409 `APPROVAL_REQUIRED`.
- **Admin login challenge**: `AdminLoginApprovalService` (service only; the UI comes in Phase 6).
- **Push (B7)** runs in the worker (`push` queue, BullMQ retries with exponential backoff, 4 attempts).
  - **FCM HTTP v1**: OAuth via a jose RS256 JWT-bearer grant from the service-account file, with a cached token. The message has `android.priority HIGH`, a TTL equal to the remaining challenge lifetime, channel `approvals`, and data `{kind, challengeId}` only, with generic text.
  - `UNREGISTERED` / 404 → the token is cleared (only if unchanged) and audited. 429 / 5xx → retry. Other errors → fail without retry.
  - **APNs**: HTTP/2 with an ES256 provider JWT (refreshed every 40 min), `time-sensitive` alerts, 410 / BadDeviceToken handling. Tested with a local h2c fake server; no real Apple send.
  - Push is best effort: a challenge works without it (pull).
- **Audit events**: `challenge.created/approved/denied/not_me/number_mismatch/failed/expired/cancelled/response_rejected`, `push.sent/failed`, `device.push_token_updated/invalidated`. Logs redact the challenge token, poll token and device signature.

### Built — mobile

- **API**:
  - `login` returns `otp_required | approval_required`;
  - typed endpoints for pending / single challenge, body-signed response (`ApiClient` option `signedBody`: one device signature = **one biometric prompt** per answer), challenge-status / cancel (token header) and push-token;
  - new error codes;
  - `challengeResponseMessage` byte-identical to the backend's.
- **Push** (`src/push`): a `PushPlatform` interface with an expo-notifications implementation and a web/test stub.
  - Native FCM / APNs device token. Android channel `approvals` (max importance, private on the lock screen). Permission asked once (Android 13+ runtime).
  - The token is sent with `POST /devices` at registration, and later only when it changes (signed PATCH; the last sent value is kept in SecureStore and wiped on sign-out). There is a token-change listener.
  - Foreground banner; a foreground push refreshes an open Approvals tab.
  - A tap — including the cold-start tap, and taps while the app lock is shown — opens the request after unlock (dedupe per notification).
  - `app.config.ts`:
    - `GOOGLE_SERVICES_JSON` (git-ignored file; a missing path stops the build);
    - `expo-notifications` plugin with `defaultChannel: approvals` and `mode` from `APP_APNS_MODE`;
    - iOS `time-sensitive` entitlement.
- **Approvals tab**: list (first visit, pull-to-refresh / Refresh, on push), with loading / empty / error / local-mode states.
  - Detail screen: app, browser / device, location, IP, time, countdown; 2-digit input; Approve / Deny / "This wasn't me" (with a confirmation step).
  - States: wrong number with attempts left, blocked, already answered, expired (server or local countdown), no longer waiting, network / 429 / cancelled biometric (retry possible), double tap → one request.
  - Opening from a notification with an empty list loads it once.
- **New phone**: "Waiting for approval on your other phone". It shows the number and a countdown, and polls every 2.5 s.
  - Approved → Register this phone.
  - Denied, blocked, cancelled or expired → Sign in again.
  - Cancel and "Use a recovery code" cancel the request. Offline → "Still trying…".
  - With no pending request (old 501 / 409) it shows the recovery-code fallback.
- **Web preview**: "Simulate incoming request" (local only, nothing is sent or signed).

### Tested (2026-12-08, Windows dev machine; PostgreSQL 16 on 5442 + Memurai on 6389, no Docker, no phone)

| # | Check | Result |
|---|---|---|
| 1 | backend `tsc --noEmit` | PASS — 0 errors |
| 2 | backend `eslint` | PASS — 0 problems (one `no-base-to-string` in the new guard spec fixed) |
| 3 | backend unit (Vitest) | PASS — 63 files, **1260/1260** (Phase 1: 1073) |
| 4 | backend e2e (Supertest, real PostgreSQL + Redis protocol, real BullMQ worker + fake FCM server) | PASS — 6 files, **112/112** (incl. `challenges.e2e-spec.ts` 25 tests; Phase 1: 87) |
| 5 | mobile `npm run typecheck` | PASS — 0 errors |
| 6 | mobile `npm run lint` | PASS — 0 errors, 0 warnings |
| 7 | mobile Jest (unit, screens, push hook, contract) | PASS — 23 suites, **598/598** (Phase 3: 473). Coverage: statements 90.65 %, branches 85.02 %, functions 86.24 %, lines 91.97 % |
| 8 | Contract test (real HTTP): the app's ApiClient against the backend's own zod schemas (`challengeResponseSchema`, `pushTokenSchema`, `challengeTokenSchema`); body signature verified with the backend `challengeResponseMessage` + `verifyP256Signature`; every called route exists in a fresh `/docs-json` snapshot | PASS (part of #7) |
| 9 | Playwright web preview (Chromium) incl. 2 new approval tests (simulate → wrong number → approve; not-me confirm; 2-min expiry with a fake clock) | PASS — **8/8** |
| 10 | `npx expo-doctor` | PASS — 20/20 |
| 11 | `npx expo prebuild --no-install --platform android --clean` | PASS — with a dummy `google-services.json`: the google-services Gradle plugin is applied and the file is copied. Without it: a clean build without FCM. `default_notification_channel_id = approvals`; POST_NOTIFICATIONS comes from the expo-notifications manifest; a missing `GOOGLE_SERVICES_JSON` path is a clear error. The dummy file was removed and `android/` regenerated without it. |
| 12 | iOS config | PASS (config only) — `com.apple.developer.usernotifications.time-sensitive: true`, `aps-environment` mode `development`; an invalid `APP_APNS_MODE` is rejected. Prebuild / build PENDING (macOS or EAS). |
| 13 | **Real FCM send to a phone** | **PENDING (device)** — needs a Firebase project + service account + a phone build (UAT-PHASE4 A–D) |
| 14 | Real APNs send | PENDING — needs an Apple developer key + iPhone (code + h2c-mock tests only) |

Unit / e2e coverage of the cases:

- **Backend**:
  - expiry, replay, wrong number ×3, wrong user, revoked device, double response race `[200, 409, 409]`;
  - copied body signature on another request, approve without a number, extra field;
  - max 3 open, 3 denials → lock, not_me → lock + superadmin email + cancel, respond rate limit;
  - max_devices at login and at registration, push-token set / move / clear;
  - push job contains ids only;
  - real worker: 503 then 200 (2 attempts), UNREGISTERED → token cleared, answered challenge → skipped;
  - FCM / APNs gateway errors and token cache.
- **Mobile**:
  - all screen states above;
  - expired session, offline, 429, cancelled biometric, key invalidated → session ends, double tap;
  - token unchanged → no PATCH, token rotation, permission denied / undetermined, tap dedupe, cold-start tap, taps while locked.

Fixed while testing:

- Answering removed the request from the list, and the detail screen then reloaded the list (an extra biometric prompt). It now loads only when it was opened without the request.
- An old Phase 3 test expected the "Phase 4" placeholder text.
- The new approval route was inside the signed-in guard, so simulated requests could not open in the web preview's local mode.

### PENDING (device) — phones / Appetize

- Everything in [mobile/UAT-PHASE4.md](../mobile/UAT-PHASE4.md):
  - real FCM delivery and tap;
  - Android 13+ permission prompt;
  - channel settings;
  - killed app, lock screen, battery saver / Doze, airplane mode;
  - two-phone new-device approval;
  - not-me emails;
  - 3-denial lock;
  - iOS time-sensitive alert.
- Needed for that:
  - a Firebase project: `google-services.json` for the app, plus a service account for the backend (`FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_PATH`);
  - a phone build;
  - the worker running.
- Appetize: FCM needs Google Play services on the virtual device. The LAN backend also needs a public tunnel.
- APK: built only after the app is complete (your instruction).

### Decisions (1–4 approved by you)

1. **APPROVED — the two GETs are bearer-only.** `GET /challenges/pending` and `GET /challenges/:id` need only the access token (doc 4.6 says "authenticated"). `POST /challenges/:id/response` stays device-signed + biometric. An approval from a push tap now costs **1 prompt** (the answer); loading the list costs none.
2. **APPROVED — the response keeps one body signature** instead of the X-OneAuth-Signature header, so an answer costs one prompt instead of two. It is the same message format family and verified twice on the server. This deviates from the "every signed route uses the header" convention.
3. **KEPT AS IS** — `requestingApplication` for a new phone is `oneauth-mobile` ("OneAuth app on a new phone").
4. **KEPT AS IS** — **Location is best effort**: "Local network" for private IPs, otherwise "Unknown location". There is no GeoIP database yet; MaxMind or another provider would be a separate decision.
5. FCM `INVALID_ARGUMENT` / `SENDER_ID_MISMATCH` do **not** delete the token. They fail the job without retry and are audited. Only `UNREGISTERED` / 404 deletes it.
6. `Retry-After` from FCM / APNs is parsed but the retry timing is BullMQ's exponential backoff (2 s, 4 s, 8 s), which fits within the 2-minute life.
7. **Admin disable / device revoke** makes open challenges unanswerable: the signature is rejected and they expire. They are not explicitly cancelled.
8. **The new phone polls `GET /auth/challenge-status` every 2.5 s.** The server limit is 90/min per IP, so the last ~3 s before expiry can be missed. The user then simply signs in again.
9. The push notification text is generic ("OneAuth" / "Approve sign-in request"). It contains no number, email or IP, so nothing leaks on the lock screen.

### Known gaps

- No admin web UI for login challenges (Phase 6). There is no `POST /challenges` HTTP endpoint for other internal services yet (service-only).
- No GeoIP. No real FCM / APNs sends verified. iOS not built.
- `npm run format:check` (mobile) reports ~99 older Phase 2/3 files that were never Prettier-formatted (not part of lint). The new Phase 4 files are formatted.

---

## Phase 3 — Authenticator Core (TOTP / HOTP) (2026-12-08)

Scope: mobile/ only (additive). Research doc 3.8, 3.9, 4.4, 4.5, 5.1 (A3–A5), 6.2, 7.3, 9.1, 9.6. Details: [mobile/README.md](../mobile/README.md#authenticator-phase-3). Phone UAT script: [mobile/UAT-PHASE3.md](../mobile/UAT-PHASE3.md).

### Block 0 — refresh key split: STOPPED (needs a backend change, not made)

Goal (approved): two device keys — **approval** (biometric on every use: approvals, remove device, new recovery codes) and **session** (hardware-bound, no biometric: `/auth/refresh`).
Why it stops: the backend stores ONE public key per device (`devices.public_key`) and `DeviceSignatureGuard` verifies every signed route with it (`POST /auth/refresh`, `DELETE /devices/:id`, `POST /me/recovery-codes`). A second key cannot be registered or used without backend changes. The mobile side was therefore **not** changed (the app still signs refresh with the single biometric key, as in Phase 2).

**Exact backend proposal (for approval):**
1. Migration `20261208xxxxxx_device_session_key`: `ALTER TABLE devices ADD COLUMN session_public_key text NULL;` — Prisma `sessionPublicKey String? @map("session_public_key")` (nullable → existing devices keep working). Review the diff so the SQL-only objects are not dropped.
2. `POST /devices` (`registerDeviceSchema`): optional `sessionPublicKey` (same `publicKeyInputSchema`, must differ from `publicKey`) + `sessionSignature` over the same `ONEAUTH-DEVICE-REGISTRATION-V1\n<nonce>` (proof of possession); both or neither (zod refine). Service verifies it like `signature`.
3. `DeviceSignatureGuard`: a route decorator `@DeviceKeyPurpose('session' | 'approval')` (default `approval`). `POST /auth/refresh` = `session`: verify with `sessionPublicKey` when present (and then ONLY with it), else fall back to `publicKey` (old installs). `DELETE /devices/:id`, `POST /me/recovery-codes` and future approval endpoints = `approval`: always `publicKey`; a session-key signature is rejected. `device.signature_failed` audit gains `keyPurpose`.
4. Optional `PUT /devices/current/session-key` (signed with the approval key) to add / rotate the session key for devices registered in Phase 2.
5. Tests: guard unit tests (key choice, fallback, cross-key rejection), e2e (register with both keys, refresh with the session key OK / with the approval key rejected once a session key exists, delete-device with the session key rejected), OpenAPI snapshot refresh for the mobile contract test.
6. Mobile, after the backend lands: `device-key` module gets an `alias` (`approval` | `session`; session = `requireUserAuthentication=false`, StrongBox/TEE / Secure Enclave, `WhenUnlockedThisDeviceOnly`); ApiClient signs refresh with the session key; web stub and the software test key get two aliases; tests updated.
Trade-off to accept: anyone holding the unlocked phone can refresh without a biometric prompt (mitigated by the app lock and hardware binding); approvals stay biometric-gated.

### Built

- **OTP core** (`src/otp/`): strict `otpauth://` parser (types, duplicate / unknown params, base32 normalisation, digits 6/8, period 15–120, SHA1/256/512, HOTP counter, `Issuer:account` labels with percent-decoding, control / bidi characters rejected, length limits, URI ≤ 2048, messages never contain the secret) + manual-entry validation; base32 (RFC 4648); HOTP/TOTP on `@noble/hashes` HMAC (pure JS — see decisions); shared 1-second ticker (one timer, stops in the background); clock drift via `/health/live` `Date` header (> 30 s → warning, offline → none); on-device self-test (22 RFC vectors) in Settings.
- **Vault** (`src/vault/`, doc 6.2): random 256-bit key in SecureStore (`oneauth.vault.key.v1`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`; covered by the existing reinstall wipe); AES-256-GCM via expo-crypto, fresh nonce per write, AAD; ciphertext file in app Documents (atomic temp + move); typed `VaultError` (`locked`, `key_missing`, `tampered`, `corrupt`, `storage`, `not_found`, `invalid`) with clear messages, never overwrites damaged data; decrypted only while unlocked (opens on unlock, zeroes the key on lock); single-writer mutations applied in memory only after a successful write; summaries without secrets for the UI; staged add-flow input behind an opaque token (no secret in route params / stores / logs); HOTP counter persisted before the code is shown; remove + undo buffer; reorder; duplicate detection (same secret or same issuer + name). Works in local and signed-in mode. Bootstrap also deletes the vault file on a new install.
- **Screens**: Accounts list (FlatList; icon, issuer, name, `482 913`, SVG ring red in the last 5 s, optional next code, tap-to-copy + haptic + toast + 30 s clipboard clear, HOTP *Get code*, search, reorder mode with arrows + drag handle + screen-reader actions, undo banner, drift banner, local-mode banner, locked / loading / empty / no-match / damaged-vault states, screenshot block); Add account chooser; QR scan (expo-camera, QR only, permission explain / blocked → Settings, overlay frame, torch, invalid-QR error that keeps scanning, duplicate frames ignored); manual entry (advanced: type, algorithm, digits, period, counter; no autofill / password saving); paste setup link; confirm (issuer, name, icon, duplicate warning, details); edit (issuer / name / icon) and remove (confirmation + biometric re-prompt, doc 9.6). Settings → Codes (next code toggle, self-test); sign-out text says codes stay.
- **Web preview** (UI harness, NOT secure): `.web.ts` fallbacks for SecureStore + vault file (localStorage) and the device-key module (stub), app lock skipped on web, permanent red "WEB PREVIEW - not secure" banner, production builds refuse to start on web; `npm run web:export` / `web:serve` (127.0.0.1:5712) / `test:web` (Playwright). Phase 2 had no web preview; this was added now.

### Tested (2026-12-08, Windows dev machine, no phone)

| # | Check | Result |
|---|---|---|
| 1 | `npm run typecheck` | PASS — 0 errors |
| 2 | `npm run lint` | PASS — 0 errors, 0 warnings |
| 3 | `npm test` (Jest) | PASS — 19 suites, **473/473** tests (Phase 2: 239). Coverage: statements 90.5 %, branches 84.9 %, functions 86.5 %, lines 91.7 %. One run on the loaded machine (Gradle in parallel) had a first-render timeout; the rerun passed |
| 4 | RFC 4226 App. D (10) + RFC 6238 App. B (18 × 8 and 6 digits) | PASS |
| 5 | Interop: 1000 random secrets / times / algorithms / digits / periods vs a `node:crypto` reference (no backend TOTP exists) | PASS |
| 6 | Vault: encrypt / decrypt, fresh nonce, tampered ciphertext / tag / nonce, wrong key, missing key, corrupt envelope / document / key, storage failure, failed write leaves memory unchanged, lock, wipe, reinstall | PASS |
| 7 | Screens: list 0 / 1 / 50 accounts, search, QR success / invalid / duplicate / permission denied + blocked, manual validation, paste, confirm (incl. double-tap Save, lock while confirming), copy + clipboard clear (fake timers), 30 s rollover + red last 5 s, HOTP double-tap, delete + undo, undo window expiry, cancelled biometric, edit, locked, damaged vault, drift banner, offline, network failure, reorder | PASS |
| 8 | Performance: 100 accounts — vault reopen + 100 current/next codes; render list + one tick | PASS (see Jest) |
| 9 | Playwright web preview (Chromium): add via paste, code changes after 30 s with a fake clock (checked against a node:crypto reference), invalid link, copy + clipboard clear, delete + undo + expiry, drift banner, reload keeps the (encrypted) vault | PASS — **6/6** (`npm run test:web`, 39.6 s) |
| 10 | `npx expo-doctor` | PASS — 20/20 |
| 11 | `npx expo prebuild --no-install --platform android` | PASS — CAMERA added; RECORD_AUDIO / storage permissions removed |
| 12 | Release APK for Appetize (`assembleRelease`, x86_64 + arm64-v8a, JS embedded) | PENDING — build was stopped on user request (2026-12-08: "finish the app first, then build the APK"). Command: see mobile/README.md |
| 13 | iOS prebuild / build | PENDING — needs macOS or EAS Build |

Fixed while testing: `router.navigate('/accounts')` pushed a second Accounts screen (Expo Router ≥ 4 `navigate` behaves like push) → `router.dismissTo('/accounts')` (found by Playwright); the confirm screen kept a stale preview after lock/unlock → preview re-checked on every render (regression test); jest-hoist rejects TS parameter properties / function-type parameter names inside `jest.mock` factories → plain fields; overlapping `act()` scopes (concurrent `fireEvent`s) broke later renders → taps one macrotask apart.

### PENDING (device) — phone / Appetize

- Camera QR scan of real Google / GitHub / AWS codes and acceptance on the site; torch; permission dialogs (UAT steps 3–11).
- Haptics; screenshot / screen-recording block and app-switcher preview; clipboard clear on Android 13+ / iOS paste notices.
- Hermes: the generator self-test on the device (Settings → Codes) — the JS engine is not verified on this machine.
- Keystore / Keychain: vault key access class, reinstall wipe, app lock → vault closed.
- Drag-to-reorder gesture (PanResponder) feel; TalkBack / VoiceOver actions; 100-account scrolling.
- Wrong phone clock warning against the real backend (Appetize cannot reach the LAN backend without a tunnel).

### Decisions taken (please confirm)

1. Own HOTP/TOTP on `@noble/hashes` instead of otplib v13: same audited HMAC, pure JS, no Hermes-specific crypto plugin to verify; RFC + 1000-case interop tests; on-device self-test. `otplib` stays in package.json (unused) until you decide to remove it.
2. The vault is kept on sign-out and on device revoke (local codes belong to the user); only reinstall wipes it.
3. A damaged / tampered vault shows a message only — no "reset vault" button (restore arrives in Phase 5). Only `storage` errors offer "Try again".
4. Drag reorder uses React Native's PanResponder + arrows + accessibility actions (no extra native library such as reanimated / gesture-handler).
5. Duplicate (same secret or same issuer + name) is a warning, not a block (websites sometimes re-issue keys).
6. Removing an account re-prompts biometrics when the app lock is on (doc 9.6); undo window 5 s.
7. Screenshots are blocked while the Accounts tab is mounted (tabs stay mounted → effectively app-wide after visiting it). Safer; revisit if it annoys users.
8. The web preview's drift check only works if the backend exposes the `Date` header to browsers (`Access-Control-Expose-Headers: Date`); without it the web preview simply shows no warning. Phones are not affected.
9. Local mode is not remembered across app launches (Phase 2 behaviour): after a restart the user taps "Use without an account" again; the vault is still there.

### Known gaps

- Block 0 (key split) waits for the backend decision above.
- No export / import / backup (Phase 5). No icons from issuers' logos (trademarks) — coloured initials only.
- Appetize: local mode only (no backend tunnel); the device needs a screen-lock PIN or the lock screen blocks the app; no camera.

---

## Phase 2 — Mobile App Foundation (2026-12-08)

No separate earlier "Phase 2" prompt was found in the repo or history; scope comes from the research doc + the Phase 2 request. All work is in `mobile/` (plus the small backend fixes listed under Phase 1). Details: [mobile/README.md](../mobile/README.md).

### Built

- **Project**: Expo SDK 58 (expo 58.1.1, React Native 0.88.1, React 19.3.0), TypeScript 6 strict (+ `noUncheckedIndexedAccess`), Expo Router (typed routes), development builds (`expo-dev-client`, not Expo Go). `app.config.ts` takes bundle id / package / name / scheme / link host / EAS project id from env (placeholder `com.correm.oneauth.dev`); `eas.json` with development / preview / production profiles (no secrets). Android: `allowBackup=false`, SecureStore backup rules, `USE_BIOMETRIC`; RECORD_AUDIO, SYSTEM_ALERT_WINDOW, READ/WRITE_EXTERNAL_STORAGE blocked.
- **Custom module `modules/device-key`** (Swift + Kotlin, Expo Modules API): Secure Enclave P-256 key (iOS); Android Keystore EC P-256 with StrongBox → TEE fallback, per-use user authentication via BiometricPrompt (CryptoObject), invalidation on new biometric enrollment, attestation certificate chain. JS API `generateKey / getPublicKey / sign / deleteKey / getHardwareLevel` with typed error codes. `DeviceKeyProvider` interface + a node-crypto software fake for tests. README with 17 on-device checks.
- **API layer** (`src/api`): `ApiClient` — access token in memory only; single-flight refresh signed with the device key (`ONEAUTH-SIG-V1`); `X-App-Version` / `X-App-Platform`; typed `ApiError` (http / offline / network / timeout / invalid_response); timeout via AbortController; retries for GET only (network, timeout, 502–504); offline detection; 426 → update-required; session-ending 401s → revoked; key invalidated → re-login; certificate-pinning hook. zod response schemas that tolerate extra fields.
- **Security**: SecureStore wrapper (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, wipe + key delete on a fresh install), redacting logger (tokens, JWTs, codes, passwords, long blobs; `no-console` lint rule elsewhere), clipboard auto-clear (30 s, only if unchanged), screenshot blocking on sensitive screens, no secrets in navigation params or URLs (invite / reset tokens travel in the `#fragment` and are moved to memory by `+native-intent`).
- **State**: zustand stores `auth`, `settings` (persisted), `lock`, `appStatus`.
- **Screens**: onboarding (local mode or sign in); sign-in → email OTP (resend cooldown, expiry) → device registration → recovery codes shown once with a confirm checkbox; APPROVAL_NOT_AVAILABLE explanation + recovery-code path; invite / reset-password deep links with password hints and policy details; forgot password; app lock (biometric / device PIN, default timeout 1 min, iOS "inactive" ignored); tabs Accounts / Approvals (Phase 3 / 4 empty states) / Settings (profile, change password, devices list + signed remove, regenerate recovery codes, sign out, version); status screens for force-update (426) and device-revoked; offline banner. Accessible UI kit (48 dp targets, labels, Dynamic Type).
- **Tooling**: ESLint 9 (`eslint-config-expo` + prettier, `--max-warnings=0`), Prettier, Jest + jest-expo + React Native Testing Library 14, `typecheck`, `smoke`, `doctor`, `prebuild` scripts.

### Tested (2026-12-08, Windows dev machine, no emulator / phone)

| # | Check | Result |
|---|---|---|
| 1 | `npm run typecheck` | PASS — 0 errors (app, src, test, modules, scripts + the backend sources used by the contract tests) |
| 2 | `npm run lint` | PASS — 0 errors, 0 warnings |
| 3 | `npm test` (Jest) | PASS — 13 suites, **239/239** tests, no console errors / warnings |
| 4 | Coverage | statements 87.8 %, branches 85.6 %, functions 82.0 %, lines 88.8 % (api 96.8 %, features 97.5 %, stores 98.6 %, screens 94.4 %, ui 94.8 %) |
| 5 | Contract test (`test/contract`) | PASS — the app's real ApiClient talks HTTP to a server that applies the backend's own zod schemas and the DeviceSignatureGuard checks; every endpoint used exists in the backend OpenAPI snapshot |
| 6 | Signing cross-check | PASS — signatures from the app's signing code verify with backend `verifyP256Signature` (DER + raw) |
| 7 | `npm run smoke` against the real backend (PostgreSQL + Redis-protocol server) | PASS — 7/7: health, `INVALID_CREDENTIALS`, `VALIDATION_FAILED`, `OTP_INVALID`, `REGISTRATION_TICKET_INVALID`, local refusal without session, device-signed refresh rejected with `DEVICE_SIGNATURE_INVALID`. Full OTP flow (`--full`) PENDING: needs a real mailbox |
| 8 | `npx expo-doctor` | PASS — 20/20 checks |
| 9 | `npx expo prebuild --no-install` (Android) | PASS — `android/` generated (git-ignored); package `com.correm.oneauth.dev`; `device-key` module autolinked |
| 10 | `expo prebuild` (iOS) | PENDING — Expo CLI does not generate iOS projects on Windows (needs macOS or EAS Build) |
| 11 | Gradle compile of the Kotlin device-key module | see "Native compile" below |

Fixed while verifying (root causes):
- 13/13 suites failed to start: `babel-preset-expo` was only nested under `expo/` → added as a devDependency (Expo docs: required with a custom `babel.config.js`). Adding it hit ERESOLVE because npm had picked `react-dom@19.3.1` (needs `react@^19.3.1`) while SDK 58 pins `react`/`react-dom` 19.3.0 → `react-dom@19.3.0` added as a direct dependency (as in Expo's template).
- Lint (React Compiler rule `set-state-in-effect`): `useCountdown` now derives the value during render; Devices / Settings apply fetch results from promise callbacks and ignore them after unmount (also fixes a set-state-after-unmount bug).
- Tests: jest-expo replaces `globalThis.fetch` with a stub → the contract test passes a small `node:http` fetch; RNTL 14 `toHaveTextContent('x')` matches the whole text → substring assertions use `{ exact: false }`; RNTL 14 `fireEvent` resolves only when the handler's promise does → the double-tap test starts taps one macrotask apart (no overlapping `act`); first render per screen file can exceed 5 s on this machine → `testTimeout` 15 s.

### PENDING (device) — needs a real phone or an emulator

- Everything in the [device-key on-device checklist](../mobile/modules/device-key/README.md) (StrongBox / TEE level, BiometricPrompt, key invalidation after a new fingerprint, attestation chain, Secure Enclave on iPhone).
- End-to-end UI on a device: sign-in → OTP → registration → recovery codes, app lock timeout, screenshot block, clipboard clear, offline banner, deep links (invite / reset), force-update and device-revoked screens.
- iOS: everything (EAS Build development profile; see mobile/README.md).

### PENDING (admin) — system-wide changes, not done by the agent

- **Android emulator**: installed (emulator 37.3, API 35 Google APIs x86_64 image, AVD `oneauth_api35`, all on C:) but it cannot boot: "x86_64 emulation currently requires hardware acceleration". The hypervisor is running and `WinHvPlatform.dll` exists, but the Windows features must be enabled by an administrator, then reboot:
  `Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart` and `Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All -NoRestart`, then `Restart-Computer` (affects every user of the shared machine).
  **User decision (2026-12-08): not pursued.** UI checks on a virtual device will use **Appetize.io** (an APK built here with the JS bundle embedded, run in the browser). A cloud device cannot reach the LAN backend: login flows there need a public tunnel (separate decision); hardware-key checks still need a real device.
- Windows Firewall inbound rule for port 4710 (only needed for a real phone on Wi-Fi; `adb reverse tcp:4710 tcp:4710` avoids it over USB).
- **D: drive is full** (0 bytes free; ~2 GB of it was ours). PostgreSQL failed with "could not write init file". Our dev data, logs and PID files were moved to `C:\Users\dev6\oneauth-dev` (PostgreSQL data, Memurai data/config, Android SDK, AVD, logs, PID files); the JDK and PostgreSQL binaries stay on D: (read-only use). The old copies on D: can be deleted once the new ones are confirmed.

### Known gaps / decisions to make

- **Decisions**: final bundle id / Android package (cannot change after the first store release); Expo account + EAS project id; Apple Developer account for iOS builds.
- Every device-signed call (refresh, remove device, regenerate codes) needs a biometric prompt, because the key requires user authentication per use (research doc). Refresh happens about every 10 minutes of use → frequent prompts; confirm this UX or use a time-bound auth window (deviation from the doc, needs a decision).
- Native module (written by a sub-agent) deviations from the spec, to confirm on device: StrongBox fallback on any exception; API 28–30 report "strongbox" from a stored flag; `UnrecoverableKeyException` → KEY_INVALIDATED; lock-screen removal → AUTH_UNAVAILABLE first; iOS with all biometrics removed → KEY_INVALIDATED; other BiometricPrompt errors → FAILED; a concurrent `sign` is rejected.
- Coverage is lower for `app/` routes (33.8 %, guard/layout files), `src/services` (64.2 %, bootstrap wiring) and `src/security` (74.4 %, thin native adapters); these are exercised on a device.
- ESLint stays on 9.x: `eslint-config-expo` 58 plugins do not support ESLint 10 yet (npm marks 9.39.5 deprecated).
- npm reports deprecated transitive `glob@10.5.0` (from Expo / Jest tooling, dev only).

---

## Phase 1 — Backend Core (2026-12-07)

### Built (backend only; no mobile app / web admin UI)

- **Schema v1** (`prisma/migrations/20261207100000_schema_v1`): users, devices, refresh_tokens, recovery_codes, action_tokens, security_policies, audit_logs, signing_keys. UUID v7 PKs, created_at/updated_at everywhere, constraints/indexes per doc 8.5 (partial indexes via the Prisma `partialIndexes` preview feature).
  - SQL-only objects (hand-edited migration, NOT in schema.prisma): `UNIQUE (lower(email))`; audit_logs monthly RANGE partitioning (partitions live in schema `audit_partitions`); append-only triggers (UPDATE/DELETE/TRUNCATE refused); `audit_partitions.ensure_audit_log_partitions(n)`. Review every future `prisma migrate dev` diff so it does not try to drop them.
  - `audit_logs.application_id` is nullable/reserved. vault_backups / admin_sessions are NOT created (later phases).
- **Seed** (`npm run seed`, logic in `src/seed/run-seed.ts`): idempotent. One security_policies row (self_signup=false, max_devices=3, attestation=off, password min 12, lockout, session, min_app_version) + a superadmin from `SEED_SUPERADMIN_EMAIL` / `SEED_SUPERADMIN_PASSWORD` (policy-checked, never logged, never reset if it already exists).
- **Modules** (`src/<module>/`): accounts, credentials, tokens, devices, recovery, keys, policies, audit, notifications, rate-limit, common, admin-api, maintenance, seed.
  - Credentials: Argon2id (19 MiB, t=2, p=1) over HMAC-SHA256(PASSWORD_PEPPER, NFKC(password)), PHC strings, rehash on login, dummy verify for unknown users. Policy: 12..128 chars, no composition rules, bundled 96k common-password list (no network / HIBP), leet and edge variants, sequences, personal info.
  - Keys: ES256 keys encrypted with the KEK (AES-256-GCM, AAD = kid + KEK_ID) in signing_keys; rotation every JWT_KEY_ROTATION_DAYS (advisory lock); retired keys verify until access TTL + 5 min; `GET /.well-known/jwks.json`.
  - Tokens: access JWT ES256 (10 min, typ at+jwt, sub/did/scope/iss/aud/iat/exp/jti, alg allow-list). Refresh: opaque 256-bit, hash-only, device-bound, rotated on every use; reuse after the 10 s grace → family revoke + audit + alert email; idle 30 d / absolute 180 d; race-safe (conditional update, one wins).
  - Endpoints: `/auth/login`, `/auth/register`, `/auth/verify-otp`, `/auth/otp/resend`, `/auth/refresh` (device-signed), `/auth/logout`, `/auth/password/{change,forgot,reset}`, `/auth/invite/accept`, `/auth/recovery/use`, `GET /me`, `POST /me/recovery-codes` (device-signed), `POST /devices`, `GET /devices`, `DELETE /devices/:id` (device-signed). Admin (superadmin): `POST /admin/users/invite`, `GET /admin/users`, `PATCH /admin/users/:id/status`, `GET /admin/audit`. A later device on login → 501 `APPROVAL_NOT_AVAILABLE`.
  - Device-signature guard: METHOD + path + timestamp + nonce, ECDSA P-256 (DER or raw), ±60 s skew, nonce single-use in Valkey.
  - Lockout: per account (DB, progressive delay, capped) + per IP (Valkey) + shadow counters for unknown emails. Email OTP: HMAC-hashed in Valkey, 5 min TTL, 5 attempts, single use, resend cooldown + max resends.
  - Rate limiting: global per-IP limit with Valkey storage (fails open) + per-route auth rules by ip / account (email hash) / device / user (fail closed → 503). Health probes never throttled. Retry-After on 429.
  - Notifications: BullMQ `email` queue with AES-GCM-encrypted payloads; worker process `npm run worker` (nodemailer SMTP → Mailpit); templates invite / otp / password_reset / new_device / refresh_reuse / lockout / signup_attempt; retries with exponential backoff; no secrets in logs.
  - Maintenance (worker): BullMQ job schedulers — audit partitions (daily), signing-key rotation check (hourly), expired-token cleanup (daily, 30 d retention).
  - Common: global exception filter `{statusCode, error:{code,message,details?}, requestId}` (no stack traces; DB down → 503), zod pipe (strict bodies, values never echoed), 32 kb body limit, request id on every response, Swagger at `/docs` outside production.

### Tested

- **Unit (Vitest): 54 files, 1067 tests, all passing.** Statement coverage: accounts 90.7 %, tokens 98.0 %, credentials 96.9 %, keys 98.3 %, devices 93.0 %, recovery 93.1 %, rate-limit 96.8 %, common 99.1 %, common/auth 86.1 %; all files 91.3 %.
- The unit tests found 7 real bugs, all fixed with regression tests:
  1. A cached retired signing key kept verifying after its verifyUntil.
  2. Leet variant + digit suffix (`footb@ll2024`) escaped the common-password check.
  3. An invalid domain allow-list crashed PoliciesService. It now falls back to `[]` and switches self sign-up off.
  4. During recovery-code guessing, the correct password reset the failure counter, so the account never locked.
  5. The GCM auth-tag length was not enforced on queue payloads.
  6. Code-like audit metadata keys (`inviteCode`, …) were not redacted.
  7. A corrupt stored key or ticket gave a 500 instead of a 401 / invalid ticket.
- **e2e (Supertest) — written, PENDING (no DB/Redis on this machine):** `test/auth.e2e-spec.ts`, `admin.e2e-spec.ts`, `security.e2e-spec.ts`, `logs.e2e-spec.ts`, plus an updated `app.e2e-spec.ts`. They cover:
  - happy paths and validation errors;
  - wrong password, lockout, disabled accounts;
  - expired, used and invalid tokens;
  - duplicate submits and races;
  - 429 with Retry-After; 401 / 403; expired access token;
  - refresh reuse → family revoke; max devices;
  - enumeration timing; SQL-injection-style input; oversized body; invalid JSON;
  - append-only audit and partitions;
  - no secrets in logs (stdout capture).
- **Smoke test** (built API, no DB/Redis):
  - `/health/live` 200; `/health` 503;
  - jwks 503 `SERVICE_UNAVAILABLE`;
  - `/me` 401;
  - bad JSON → 400 `INVALID_JSON` with X-Request-Id; 40 kB body → 413;
  - auth route with Valkey down → 503 (fail closed);
  - `/docs` 200.

  The worker starts without Valkey and logs one short line per minute (no stack dumps).

### Verification with real PostgreSQL + Valkey-compatible Redis (2026-12-07, no Docker)

Docker is not installed, so the infra runs as **portable user processes** (no admin, no services): PostgreSQL 16 binaries on port 5442 and Memurai (Redis-protocol, developer edition) on port 6389, both started from `D:\oneauth-dev` with PID files. On 2026-12-08 D: ran full, so their data, logs and PID files moved to `C:\Users\dev6\oneauth-dev` (see Phase 2 → PENDING (admin)). Mailpit is not running (SMTP goes to the real provider configured in `backend/.env`).

| # | Check | Result |
|---|---|---|
| 1 | `npm run migrate` | PASS — `20261207000000_init` + `20261207100000_schema_v1` applied |
| 2 | `npm run seed` (twice) | PASS — 1st run creates the policy row + superadmin; 2nd run: "already exists (left unchanged)", password not reset |
| 3 | `npm run test:e2e` | PASS — 5 files, **87/87** tests |
| 4 | `npm run dev` + `npm run worker:dev`, curl flow | PARTIAL — health ok, login → `otp_required`, OTP email queued and sent by the worker. The rest (verify-otp → POST /devices → refresh → /me → logout) is **PENDING**: the seeded superadmin address is a dummy mailbox, so the OTP cannot be read (by design it is never readable from Redis/the queue). The same flow is covered by the e2e suite. |
| 5 | backend typecheck / lint after the fixes below | PASS / PASS |

Fixed while running the e2e suite against real infra:
- **App bug**: an empty `APP_LINK_BASE_URL=` in `.env` produced `Invalid URL` in invite / reset emails (ConfigService returns `''`, `??` kept it). New `linkBaseFrom(config)` falls back to `PUBLIC_BASE_URL` for blank values; regression tests in `password.service.spec.ts` and `admin-users.service.spec.ts`.
- Test infra: the TEST_REDIS_URL ≠ REDIS_URL guard broke in vitest workers (they inherit the env already overridden by globalSetup) → marker env var `ONEAUTH_E2E_DEV_REDIS_URL`.
- Test infra: requests right after `app.init()` hit "Stream isn't writeable" (Redis offline queue disabled) → `waitForRedisReady()` (15 s; 5 s flaked once on the loaded machine).
- Test fixes (the tests were wrong, not the app): lockout email is checked before `flushRedis` (the flush wiped the BullMQ queue); a registration signature made with a different key → 401 `DEVICE_SIGNATURE_INVALID` (the contract), not 400; `max_devices = 0` is clamped to 1 by the policy, so the first device registers (201).

### Known gaps / decisions to confirm

- Device approval (Phase 4) is not built: a 2nd device gets 501. `max_devices` can only take effect once approval exists (the policy clamps it to ≥ 1, so the first device always registers).
- The admin API uses the admin phone's bearer access token until Phase 6 (server-side admin sessions + push approval).
- min_app_version is checked only at device registration. Attestation is a stub: `off` → not_checked, otherwise `unverified`, and `enforce` blocks.
- The security_policies "single row" rule is a convention (the seed creates it, the oldest row is read), not a DB constraint.
- The registration ticket is consumed even when registration then fails (approval_required / max devices): the user signs in again.
- `SEED_SUPERADMIN_SKIP_POLICY=true` (dev only, refused when NODE_ENV=production): user decision to seed the superadmin with a password that breaks the policy. Set a policy-compliant password and turn the flag off before production.
- A wrong password for a disabled account still counts towards lockout, so a lockout email can go to a disabled user. Harmless; decide later.

---

## Setup phase — project setup (2026-12-07)

### Built

- **Monorepo**: `backend/`, `frontend/`, `mobile/` (placeholder), `docs/`, `docker-compose.yml`, `CLAUDE.md`, root `.gitignore`/`.gitattributes`.
- **Infra (docker-compose)**: PostgreSQL 16 (+ `oneauth_test` created by init script), Valkey 9.2 (AOF on, `noeviction` for BullMQ, password), Mailpit v1.34. Healthchecks, named volumes, ports bound to 127.0.0.1. Values read from `backend/.env` (`--env-file backend/.env`); no root `.env` (user decision).
- **Backend**: NestJS 12.6 (ESM, Express 5 adapter), TypeScript 6.0 strict (+ `noUncheckedIndexedAccess`), zod env validation that fails fast and never prints values, nestjs-pino with redaction and query-string stripping, helmet, CORS allow-list (no `*`), global rate limit (`@nestjs/throttler`), Prisma 7.10 (driver adapter `@prisma/adapter-pg`, client generated into `src/generated`), baseline migration, seed script, ioredis client, BullMQ root connection, `/health` (DB + Redis, 200/503, generic error reasons) and `/health/live`.
- **Frontend**: React 19 + Vite 8 + Tailwind 4 + React Router 8, typed fetch API client (timeout, abort, typed errors), shell page "Correm OneAuth Admin" showing backend health (loading / ok / degraded / unreachable / timeout / HTTP error / bad response, retry with duplicate-click guard), 404 page, Vitest + RTL, Playwright config + e2e specs (backend mocked).
- **Env files**: `backend/.env.example`, `frontend/.env.example` (every variable commented). Real local `.env` files generated with Node crypto, git-ignored.

### Tested

- Backend unit tests (Vitest): env validation (fail-fast, no values in errors, missing/invalid/cross-field rules), Redis URL parsing, logger redaction / request id / query stripping, health service (ok / down / timeout) and controller (200 / 503, no-store).
- Backend e2e (Supertest, real PostgreSQL + Valkey — needs Docker): health 200, live, security headers, request id, CORS allow-list, 404, migration applied to `oneauth_test`, rate limit 429, dependencies down → 503.
- Frontend component/unit tests (Vitest + RTL): config parsing, API client (timeout, abort, network, HTTP, parse errors), health UI states (loading, ok, degraded, unreachable, timeout, HTTP error, bad response, retry + duplicate-click guard), routing + 404.
- Frontend e2e (Playwright, backend mocked): healthy shell page, degraded 503, network failure then retry.

### Verification results (2026-12-07, Windows dev machine without Docker)

| # | Check | Result |
|---|---|---|
| 1 | backend `npm run prisma:generate` | PASS (Prisma Client 7.10.1 generated) |
| 2 | backend `npm run typecheck` | PASS (0 errors) |
| 3 | backend `npm run lint` | PASS (0 errors, 0 warnings) |
| 4 | backend `npm test` | PASS — 5 files, 49/49 tests |
| 5 | backend `npm run build` | PASS |
| 6 | backend `npm start` on 4710: `GET /health/live` / `GET /health` | PASS — 200 `{"status":"ok"}` / 503 with database + redis `down` (`unreachable`), `Cache-Control: no-store`; no secret values in logs |
| 7 | backend start with `KEK` removed from `.env` | PASS — exit code 1, `KEK: is required when KEK_SOURCE=env`, no values printed; `.env` restored |
| 8 | frontend `npm run typecheck` | PASS (0 errors) |
| 9 | frontend `npm run lint` | PASS (0 errors, 0 warnings) |
| 10 | frontend `npm test` | PASS — 4 files, 28/28 tests |
| 11 | frontend `npm run build` | PASS (JS 263.9 kB, gzip 84.2 kB) |
| 12 | frontend dev server on 5710 | PASS — HTTP 200, title "Correm OneAuth Admin" |
| 13 | frontend `npm run test:e2e` (Playwright, Chromium) | PASS — 3/3 |
| 14 | `git ls-files` contains no `.env`, `node_modules`, `.pem`, `.key`, `dist/` | PASS (only `.env.example` files tracked) |

Fixed during verification (root causes):
- Interrupted/concurrent `npm install` runs on the slow HDD left packages with missing files (e.g. `vary/index.js`, `@prisma/config/dist/index.d.ts`) → found by comparing installed files with the registry tarballs, removed the broken folders, reinstalled.
- Backend lint: plain-JS config files linted without type info; `cause` attached in the e2e global setup error.
- Backend typecheck: e2e spec used a wrong generic (`NestExpressApplication<App>`).
- Env error formatting (zod 4): a missing enum variable (`NODE_ENV`, `KEK_SOURCE`) is now reported as "is required but missing", and list items are reported under the variable name (`COOKIE_SECRETS: item #2 …`). Regression tests added.
- Frontend lint: unnecessary type assertions; `setState` inside an effect in `use-health.ts` (refactored).

**PENDING — needs a machine with Docker** (run from repo root / `backend/`):
1. `docker compose --env-file backend/.env up -d` → all 3 services `healthy`
2. `npm run migrate` (applies `20261207000000_init`)
3. `npm run seed`
4. `npm run test:e2e` (backend; currently fails fast with `Prisma P1001 … start the dev infrastructure first`, as designed)
5. `GET http://localhost:4710/health` → 200 with database + redis `up`

### Known gaps / follow-ups

- Docker is not installed on the current dev machine (user decision). Not yet verified here: `docker compose up` health, `npm run migrate`, `npm run seed`, backend `test:e2e`, `/health` returning 200.
- Rate-limit counters are in memory; Phase 1 moves them to Valkey (custom `ThrottlerStorage`; the community Redis storage package does not support NestJS 12 yet) and adds strict per-route limits on auth endpoints.
- `KEK_SOURCE` supports only `env`; secret-manager source is a later phase.
- No CI pipeline yet.
- Dev machine: the repo is on drive C: (HDD, shared by many users), so `npm install` is very slow and interrupted installs can leave packages half-extracted. Moving the repo to D: (NVMe SSD) is recommended.
