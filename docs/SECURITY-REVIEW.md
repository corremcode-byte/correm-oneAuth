# Correm OneAuth: security review (Phase 7)

Reviewed: 2026-12-09. Scope: the backend API (`backend/`) and the web admin console (`frontend/`). The mobile app (`mobile/`) is covered in the MASVS section at the end.

Standard: **OWASP ASVS 4.0.3, Level 2**, chapters V1 to V14.

Status values:
- **DONE**: implemented and covered by tests.
- **PARTIAL**: implemented, with a known gap (named in the row).
- **PENDING**: not built yet.
- **N/A**: does not apply to this system.

Evidence paths are relative to the repo root. Unit tests sit next to the source file (`*.spec.ts`); e2e tests are in `backend/test/`.

## Summary

| Chapter | Status | Main gaps |
|---|---|---|
| V1 Architecture | PARTIAL | No formal threat model document yet |
| V2 Authentication | DONE | TOTP fallback skipped by decision (Phase 6) |
| V3 Session management | DONE | none |
| V4 Access control | DONE | none |
| V5 Validation, sanitization, encoding | DONE | none |
| V6 Stored cryptography | PARTIAL | KEK comes from an env variable; KMS / HSM pending |
| V7 Errors and logging | DONE | Central log shipping / SIEM pending (ops) |
| V8 Data protection | DONE | none |
| V9 Communication | PARTIAL | TLS terminates at the proxy (deployment); mobile pinning ships switched off |
| V10 Malicious code | DONE | Backend `effect` advisory fixed by an override (final phase); remaining: 2 low (dev tooling) backend, 22 moderate mobile build/test tooling (see "Dependency audit") |
| V11 Business logic | DONE | none |
| V12 Files and resources | N/A / DONE | No file uploads; backup sizes are capped |
| V13 API | DONE | none |
| V14 Configuration | PARTIAL | Production headers for the admin console must be set on the web server |

## V1 Architecture, design and threat modeling

| Control | Status | Evidence |
|---|---|---|
| Security architecture and trust boundaries documented (1.1) | PARTIAL | `docs/Correm_OneAuth_Technical_Research.md` (architecture, flows, threat list). A separate threat model document is still to be written. |
| All authentication paths use the same vetted controls (1.2) | DONE | `backend/src/accounts/auth.service.ts` (one `verifyPassword` step: lockout, Argon2id, risk rules); `backend/test/auth.e2e-spec.ts` |
| Access control enforced server-side, in one place (1.4) | DONE | `backend/src/common/auth/access-token.guard.ts`, `roles.guard.ts`, `backend/src/admin-session/admin-session.guard.ts` |
| Keys and secrets managed centrally (1.6) | PARTIAL | `backend/src/keys/keys.service.ts` (ES256 signing keys encrypted with the KEK, rotation). The KEK comes from an env variable: KMS / HSM is pending. |
| Untrusted input validated at a trusted layer (1.5) | DONE | zod schemas + `backend/src/common/zod-validation.pipe.ts` on every controller |

## V2 Authentication

| Control | Status | Evidence |
|---|---|---|
| Passwords at least 12 characters, up to 128, breached / common list (2.1.1-2.1.7) | DONE | `backend/src/credentials/password-policy.ts`, `common-passwords.ts` (+ specs) |
| Password storage: Argon2id with pepper, rehash on login (2.4) | DONE | `backend/src/credentials/password-hasher.service.ts` (+ spec) |
| Anti-automation: per-IP / per-account rate limits and progressive delays (2.2.1) | DONE | `backend/src/rate-limit/auth-rate-limits.ts`, `backend/src/accounts/lockout.service.ts`; `backend/test/security.e2e-spec.ts` |
| Credential stuffing: many accounts from one IP, or many IPs on one account, cause a temporary lock and an alert (2.2.1) | DONE (Phase 7) | `backend/src/risk/risk.service.ts` (+ spec); `backend/test/phase7.e2e-spec.ts` "credential stuffing" |
| No user enumeration: generic errors, dummy hash, shadow counters (2.2 / 3.x) | DONE | `backend/src/accounts/auth.service.ts`; `auth.service.spec.ts` "the exact same error" |
| Multi-factor: device key (P-256, hardware-backed) + push approval with number matching (2.7 / 2.8) | DONE | `backend/src/challenges/*`, `backend/src/devices/device-signature.guard.ts`; `backend/test/challenges.e2e-spec.ts` |
| MFA fatigue protection (2.2) | DONE | `backend/src/challenges/approval-fatigue.service.ts`; Phase 7 alert rule `approval_denials` |
| OTP codes: short-lived, single use, attempt-limited, never logged (2.7.x) | DONE | `backend/src/accounts/otp.service.ts` (+ spec); `backend/src/logging/logger.config.ts` redaction |
| Recovery: hashed one-time codes, assisted recovery with a delay (2.5) | DONE | `backend/src/recovery/*`; `backend/test/backups-recovery.e2e-spec.ts` |
| Device attestation (Play Integrity, Android key attestation, App Attest) | DONE (Phase 7) | `backend/src/attestation/*` (+ specs with synthetic certificate chains); policy `attestationMode` off / monitor / enforce |
| Enforce mode also applies to devices that ALREADY failed (registered while in monitor): approvals (approve / deny / not-me), backups (list / download / upload / delete / restored), recovery-code regeneration and removing OTHER devices answer 403 `ATTESTATION_FAILED` + audit `device.integrity_blocked` | DONE (final phase) | `backend/src/devices/attestation-gate.guard.ts` (+ spec); `backend/test/final-phase.e2e-spec.ts`. Still allowed on purpose: token refresh, profile, push token, rename, cancelling a recovery request, removing THIS device (they only protect the user). |
| Android key attestation revocation status list (every certificate of the chain, by serial) | DONE (final phase) | `backend/src/attestation/attestation-status-list.ts` (+ spec), wired in `platform-attestation.verifier.ts` (+ `platform-attestation.revocation.spec.ts`), e2e with a fake status server. URL `ATTESTATION_STATUS_URL` (default Google's list, `off` to disable). Cache per Cache-Control (1 h default, 24 h cap), stale copy up to 7 days, 5 s timeout, 5 MB cap, 60 s back-off. List unavailable: monitor fails open (`revocation_unchecked`), enforce fails closed (`revocation_unavailable`). Live check 2026-12-10 against Google's real list (HTTP 200, `Cache-Control: public, max-age=86400`, 1850 entries): a listed serial → `revoked`, an unknown one → `ok`, leading zeros normalised. |
| App Attest assertions on device-signed requests (iOS) | PARTIAL (final phase) | Optional header `X-OneAuth-App-Assertion` checked in `device-signature.guard.ts` for devices with a stored App Attest key: clientData = the exact signed message, counter strictly increasing (compare-and-set), failures 401 + audit `device.app_assertion_failed` (`device-signature.app-assertion.spec.ts`, e2e). **The iOS app does not send it yet** (no iOS work in scope), so it is not required; requiring it for iOS devices is a later policy switch. |
| Admin TOTP fallback | N/A | Skipped by decision (Phase 6): admins sign in with password + phone approval only |

## V3 Session management

| Control | Status | Evidence |
|---|---|---|
| App tokens: short ES256 access token + rotating device-bound refresh token, reuse detection (3.2 / 3.3) | DONE | `backend/src/tokens/refresh-token.service.ts` (+ spec); Phase 7 emails superadmins on reuse |
| Idle and absolute timeouts (3.3.1 / 3.3.2) | DONE | `sessionPolicy` in `backend/src/policies/policy.schema.ts`; admin 15 min idle / 12 h absolute |
| Admin cookie `__Host-` prefix, Secure, HttpOnly, SameSite=Lax, Path=/ (3.4.1-3.4.5) | DONE | `backend/src/admin-session/admin-cookie.ts`; env check forces `ADMIN_COOKIE_SECURE=true` in production. Reviewed in Phase 7: Lax (not Strict) is kept so the console still opens from links; the HMAC CSRF token and the Origin check cover unsafe methods. |
| Logout and admin force sign-out revoke server-side state (3.3.3) | DONE | `backend/src/admin-session/admin-session.service.ts`; `backend/test/admin-console.e2e-spec.ts` |
| Re-authentication for sensitive actions (3.7.1) | DONE | 5-minute push re-approval (`ADMIN_REAUTH_SECONDS`), `admin-session.guard.ts` |
| CSRF protection (4.2.2 / 13.2.3) | DONE | Session-bound HMAC CSRF token + Origin check, `admin-session.guard.ts` (+ spec) |

## V4 Access control

| Control | Status | Evidence |
|---|---|---|
| Deny by default, least privilege, roles checked on the server (4.1) | DONE | `roles.guard.ts`, `admin-session.guard.ts`; `backend/test/admin.e2e-spec.ts` (permission denied cases) |
| Object-level checks (IDOR): users only see their own devices, backups and challenges (4.2.1) | DONE | `backend/src/devices/devices.service.ts`, `backups.service.ts`; e2e "other user" cases |
| Admin cannot disable or modify their own account (4.x) | DONE | `admin-users.service.ts`; frontend `UserDetailPage` test "own account" |
| Signed device requests (timestamp + nonce + signature) against replay (4.x) | DONE | `backend/src/devices/device-signature.guard.ts` (+ spec) |

## V5 Validation, sanitization and encoding

| Control | Status | Evidence |
|---|---|---|
| Strict schema validation (unknown keys refused) on every input (5.1) | DONE | `*.schemas.ts` + `zod-validation.pipe.ts`; Phase 7 attestation fields in `devices.schemas.ts` (+ `devices.schemas.spec.ts`) |
| Body size limits (32 KB; backups capped) (5.1.4) | DONE | `backend/src/app.setup.ts` (+ spec) |
| Output encoding in HTML (emails, cancel page) (5.3) | DONE | `escapeHtml` in `backend/src/notifications/email-templates.ts`; `cancel-page.ts` |
| Parameterized database queries only (5.3.4) | DONE | Prisma, plus tagged-template `$queryRaw` |
| Hostile binary input (DER, CBOR) parsed with bounds, depth and size limits | DONE (Phase 7) | `backend/src/attestation/der.ts`, `cbor.ts`; `der-cbor.spec.ts` |

## V6 Stored cryptography

| Control | Status | Evidence |
|---|---|---|
| Approved algorithms only: Argon2id, AES-256-GCM, ES256 / P-256, SHA-256 (6.2) | DONE | `password-hasher.service.ts`, `backend/src/keys/key-encryption.ts`, `keys.service.ts` |
| Secure random values for tokens and nonces (6.3) | DONE | `backend/src/common/crypto.ts` (`randomToken`) |
| Secrets encrypted at rest with a key-encryption key; key rotation (6.4) | PARTIAL | `key-encryption.ts`, signing-key rotation. KEK source is `KEK_SOURCE=env`; KMS / HSM is pending. |
| Refresh tokens, recovery codes, action tokens stored only as hashes (6.x) | DONE | `refresh-token.service.ts`, `recovery-codes.service.ts` |
| Backups end-to-end encrypted on the device; the server stores ciphertext only (6.x) | DONE | `backend/src/backups/*` |

## V7 Error handling and logging

| Control | Status | Evidence |
|---|---|---|
| Generic error responses (code + message + request id), no stack traces (7.4) | DONE | `backend/src/common/all-exceptions.filter.ts` (+ spec) |
| No secrets in logs: passwords, tokens, OTPs, cookies and auth headers are redacted (7.1) | DONE | `backend/src/logging/logger.config.ts`; `backend/test/logs.e2e-spec.ts` |
| Security events audited, append-only, partitioned (7.1.3 / 7.3) | DONE | `backend/src/audit/*`, SQL triggers in `prisma/migrations/20261207100000_schema_v1`. Phase 7 adds `device.attestation_checked`, `risk.alert`, `risk.lock_applied`. |
| Alerts on suspicious activity (7.x) | DONE (Phase 7) | Risk alerts on the dashboard (`AdminAlert.kind = 'risk'`), rate-limited emails to superadmins |
| Central log shipping / SIEM | PENDING | Deployment / ops |

## V8 Data protection

| Control | Status | Evidence |
|---|---|---|
| Sensitive responses not cached (8.2.1) | DONE (Phase 7) | Global `Cache-Control: no-store` + `Pragma: no-cache` default in `app.setup.ts`. Routes opt in explicitly: JWKS, `cancel.js`, `/app/config`. Tested in `app.setup.spec.ts`. |
| No sensitive data in URLs (8.3.1) | DONE | Recovery cancel token in the URL fragment only (`cancel-page.ts`) |
| Admin console keeps no tokens in browser storage (8.2.2) | DONE | `frontend/README.md` "Security model"; CSRF token in memory |
| Minimal personal data; audit export capped (8.3) | DONE | `ADMIN_AUDIT_EXPORT_MAX_ROWS` |

## V9 Communication

| Control | Status | Evidence |
|---|---|---|
| TLS for all traffic; HSTS 1 year + subdomains (9.1) | PARTIAL | HSTS header in `app.setup.ts` (Phase 7, tested). `PUBLIC_BASE_URL` must be https in production (env check). TLS itself terminates at the reverse proxy (deployment). |
| Mobile certificate pinning with a backup pin and a remote kill-switch (9.x / MASVS-NETWORK-2) | PARTIAL | Server side DONE: `GET /app/config` serves the pins; `CERT_PINNING_SPKI_SHA256` needs at least 2 pins when enforcing (`env.schema.ts` + spec). Off by default. Device testing pending (LIVE-TEST-TODO). |
| Outbound calls (FCM, APNs, Play Integrity, SMTP) over TLS with timeouts | DONE | `backend/src/push/*`, `backend/src/attestation/play-integrity.ts` (10 s timeout) |

## V10 Malicious code

| Control | Status | Evidence |
|---|---|---|
| Lockfiles committed: v3, registry-only sources, sha512 integrity, in sync with package.json (10.3 / 14.2) | DONE (Phase 7) | `scripts/lockfile-check.mjs` (`npm run lockfile:check` in backend/), `scripts/tests/lockfile-check.test.mjs` |
| No secrets in the repository (10.x / 14.x) | DONE (Phase 7) | `scripts/secret-scan.mjs` (`npm run secrets:scan`), `scripts/tests/secret-scan.test.mjs` |
| Known-vulnerable dependencies reviewed | DONE | See "Dependency audit" below (backend high advisory fixed by an override; remaining items are low / dev or build tooling) |
| No dynamic code execution (`eval`, `new Function`) | DONE | Admin console CSP has no `unsafe-eval` |

## V11 Business logic

| Control | Status | Evidence |
|---|---|---|
| Steps in order, single-use tickets (registration, recovery) (11.1.1) | DONE | `registration-ticket.service.ts`, `assisted-recovery.service.ts` |
| Business limits: max devices, rate limits, delays (11.1.4) | DONE | `policies`, `auth-rate-limits.ts` |
| Abuse detection: device bursts, impossible travel without GeoIP (/16 or /48 network change), denials (11.1.8) | DONE (Phase 7) | `backend/src/risk/risk.service.ts` (+ spec). Limitation: impossible travel is a network-change heuristic, not a distance, so it raises alerts only and never blocks. |
| Force update of outdated apps on every request (426 APP_UPDATE_REQUIRED) | DONE (Phase 7) | `backend/src/app-client/app-version.guard.ts` (+ spec); `phase7.e2e-spec.ts` |

## V12 Files and resources

| Control | Status | Evidence |
|---|---|---|
| File upload controls (12.1-12.4) | N/A | The API has no file uploads. Encrypted backups are JSON with capped size (`BACKUP_MAX_BYTES`). |
| SSRF: no user-supplied URLs fetched (12.6) | DONE | Outbound URLs are fixed provider endpoints from configuration |

## V13 API and web service

| Control | Status | Evidence |
|---|---|---|
| Same encoding and error format everywhere (13.1) | DONE | `all-exceptions.filter.ts` |
| Strict CORS: explicit origins, credentials only for the console (13.2) | DONE | `CORS_ORIGINS` (no `*`), `app.setup.ts` (+ spec) |
| JSON API CSP denies everything; HTML page with its own strict CSP (13.x / 14.4.3) | DONE (Phase 7) | `API_CSP_DIRECTIVES` in `app.setup.ts`; `CANCEL_PAGE_CSP` (style by hash) in `recovery/cancel-page.ts` (+ spec) |
| OpenAPI never exposed in production | DONE | `app.setup.ts` (`/docs` outside production only) |

## V14 Configuration

| Control | Status | Evidence |
|---|---|---|
| Configuration validated at startup; production-only rules (14.1) | DONE | `backend/src/config/env.schema.ts` (+ spec) |
| Security headers: CSP, HSTS, nosniff, frame options, Referrer-Policy `no-referrer` (14.4) | DONE (API) | helmet configuration in `app.setup.ts`, tested in `app.setup.spec.ts` and `backend/test/phase7.e2e-spec.ts` |
| Admin console CSP (no inline scripts, `connect-src` = API origin) | PARTIAL | Build-time `<meta>` CSP: `frontend/src/lib/csp.ts` + `vite.config.ts` (+ `csp.test.ts`); checked in Chromium on the built app with 0 violations. `frame-ancestors` and HSTS must be sent by the web server: see `frontend/README.md` "Security headers". |
| Dev-only features off in production (seed skip-policy, Swagger) | DONE | `env.schema.ts` production checks |

## Dependency audit (npm audit, read-only, 2026-12-09; backend re-run 2026-12-10 after the `effect` override)

`npm audit fix` was NOT run.

| Package | `--omit=dev` | Full | Advisories |
|---|---|---|---|
| backend | 0 | 2 low | `effect` <= 3.22.0 ReDoS (GHSA-7589-6fvf-x4pw) via `prisma` / `@prisma/config` (CLI only): **fixed (final phase)** with `"overrides": { "effect": "3.22.6" }` in `backend/package.json` (same 3.x line as `@prisma/config` 7.10.1 pins: 3.20.0). Checked: `prisma generate`, `prisma validate`, `prisma migrate status` on the dev DB, full unit + e2e suites. low: `minimatch` 11.0.6-11.0.9 cache-key issue (GHSA-3924-r96c-gp9w) via `@nestjs/cli` (dev). |
| frontend | 0 | 0 | none |
| mobile | 24 moderate (re-run 2026-12-10 after the Expo patch upgrades) | 26 moderate | **New since Phase 7:** `css-what` 2.0.0-8.0.0 (nested-selector stack overflow / selector re-emit) via `css-select` → `react-native-svg` (also reached through `lucide-react-native`); npm offers no fix. Exposure: react-native-svg parses CSS only from SVG markup the app itself ships (`SvgXml`/`SvgCss`); the app renders Lucide icons and its own ring as React elements and never parses untrusted SVG, so the code path is not reachable with attacker input. Earlier ones: `glob` (GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-c6wh-w8c3-cv3g) and `minimatch` (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4) via `expo` / `@expo/fingerprint` (build tooling) and `jest` / `jest-expo` (tests). npm's fixes are major changes (expo 52 downgrade, jest 30, jest-expo 56). |

Decision taken (final phase): backend `effect` pinned via `overrides` after the compatibility check above. Remove the override once `@prisma/config` depends on `effect` >= 3.22.1. Mobile: build/test tooling only; waiting for the Expo SDK / Jest updates.

## MASVS (mobile)

Standard: **OWASP MASVS v2** (groups STORAGE, CRYPTO, AUTH, NETWORK, PLATFORM, CODE, RESILIENCE, PRIVACY). Reviewed 2026-12-09 on the Expo app (`mobile/`). Tests are in `mobile/test/`.

Status: **DONE** = implemented + automated test; **PARTIAL** = implemented, device verification pending (LIVE-TEST-TODO §7) or a documented limit; **GAP (accepted)** = consciously not built.

| Group | Control (summary) | Status | Evidence (code / test) | Notes / gaps |
|---|---|---|---|---|
| **STORAGE-1** | Sensitive data stored securely | DONE | `src/security/secureStorage.ts` (SecureStore `WHEN_UNLOCKED_THIS_DEVICE_ONLY`), vault AES-256-GCM `src/vault/*`; `test/security/secureStorage.test.ts`, `test/vault/*` | Access token memory-only; refresh token / vault key / backup key in Keychain / Keystore-backed storage |
| **STORAGE-2** | No leakage (logs, backups, clipboard, keyboard, screenshots) | DONE / PARTIAL | logger redaction (`test/security/logger.test.ts`); `allowBackup=false` + backup rules; clipboard clear 30 s (`src/security/clipboard.ts`); secret fields: secureTextEntry, autoCorrect/spellCheck off, `importantForAutofill="no"` on setup keys; FLAG_SECURE on code / recovery / backup / scan screens; iOS app-switcher blur (`enableAppSwitcherProtection`) | Final phase: the clear deadline is stored, checked again when the app returns to the foreground (AppState `active`), and the clipboard is cleared only if it still holds the copied code (`clipboardRelative.test.ts`). Remaining: while the app stays suspended no JS runs, so a code can sit on the clipboard until the next resume; Android 13 "sensitive clip" flag not exposed by expo-clipboard |
| **CRYPTO-1** | Strong, standard crypto | DONE | P-256 ECDSA device key in Secure Enclave / StrongBox / TEE; AES-256-GCM vault; Argon2id/scrypt backup KDF (`src/backup/format.ts`); RFC 4226/6238 self-test (`settings-self-test`) | No custom crypto primitives |
| **CRYPTO-2** | Key management | DONE | `modules/device-key` (non-exportable keys, per-use user auth, invalidated on biometric enrolment change); vault key random 32 B | Biometric change ⇒ `ERR_DEVICE_KEY_INVALIDATED` ⇒ session ends (`key_invalidated`), sign in again |
| **AUTH-1** | Secure auth protocol with the backend | DONE | password + email OTP + hardware-key registration; device-signed refresh (`ONEAUTH-SIG-V1`); `test/api/client.test.ts`, contract tests | — |
| **AUTH-2** | Local auth (biometrics) done right | DONE / PARTIAL | key-bound biometrics (crypto-object style: signing needs auth), app lock overlay (`LockScreen`) | Partial: app lock itself is an overlay (UI gate); the security boundary is the key + server |
| **AUTH-3** | Step-up for sensitive operations | DONE | approvals / device removal / recovery codes / backup signed with the biometric-gated key (PROMPTS) | — |
| **NETWORK-1** | TLS everywhere | DONE | production refuses non-https API URL (`src/config/env.ts`); Android release no cleartext (only debug manifests); iOS ATS `NSAllowsArbitraryLoads=false`, local networking only in non-production (`test/security/appConfigPlatform.test.ts`) | — |
| **NETWORK-2** | Identity pinning | PARTIAL | `src/security/pinning.ts` (react-native-ssl-public-key-pinning 1.2.6, SPKI pins ≥ 2 incl. backup, remote kill-switch via pinned `/app/config`, fail-closed if requested but unavailable); `test/security/networkSecurity.test.ts` | Default **off** until real pins exist; device test pending (LIVE-TEST §7) |
| **PLATFORM-1** | IPC / deep links safe | DONE | invite / reset tokens in URL fragment, moved to memory (`app/+native-intent.tsx`); no exported components besides the launcher / links | — |
| **PLATFORM-2** | WebViews | N/A | no WebView in the app | — |
| **PLATFORM-3** | UI protects sensitive data | DONE | FLAG_SECURE screens, app-switcher protection, codes only while the vault is unlocked, masked secrets, toasts never contain secrets | — |
| **CODE-1** | Up-to-date platform | DONE | Expo SDK 58 / RN 0.88, minSdk 24, targetSdk 36 (compileSdk 37), iOS ATS defaults | — |
| **CODE-2** | Update mechanism / force update | DONE | 426 `APP_UPDATE_REQUIRED` on any request ⇒ update screen; startup `/app/config` minimum-version check; **no OTA** (`expo-updates` not installed — asserted by test) | If OTA is ever added: code signing required (decision) |
| **CODE-3** | Dependencies checked | PARTIAL | exact pins for security-critical native packages (`@expo/app-integrity` 58.0.2, pinning 1.2.6); `npm audit` in the review; lockfile committed | Mobile `npm audit`: see "Dependency audit" (build / test tooling only) |
| **CODE-4** | Input validation | DONE | zod on every API response; otpauth parser validation (`src/otp/otpauth.ts`); form validation | — |
| **RESILIENCE-1** | Platform integrity (root / jailbreak / tamper) | DONE / PARTIAL | server-verified evidence: Play Integrity (nonce-bound requestHash), Android key attestation of the device key, App Attest (`src/security/integrity.ts`); monitor ⇒ warning, enforce ⇒ registration refused + approvals / backup / recovery requests blocked (`IntegrityGate`); `test/security/integrity*.test.*` | No client-side root heuristics (by design, bypassable); real verdicts pending device tests |
| **RESILIENCE-2** | Anti-tampering | PARTIAL | Play Integrity `appIntegrity` / App Attest app id checks on the server | No code obfuscation / RASP (decision: not in scope) |
| **RESILIENCE-3** | Anti-static analysis | GAP (accepted) | Hermes bytecode only | Accepted: secrets are never in the binary |
| **RESILIENCE-4** | Anti-dynamic analysis | GAP (accepted) | — | Accepted: server-side verification is the control |
| **PRIVACY-1** | Data minimisation | DONE | no analytics / ads SDKs; device info limited to model / OS / app version / name | — |
| **PRIVACY-2** | Identifiers | DONE | no advertising id; install id is local only | — |
| **PRIVACY-3** | Transparency | PARTIAL | permission strings (camera, Face ID), notifications explained | Store privacy labels pending release |
| **PRIVACY-4** | User control | DONE | sign out with "keep / erase accounts", backup off + delete, remove devices | — |

### Mobile decisions (Phase 7)

1. **No client-side root / jailbreak heuristics.** The app collects platform-signed evidence (Play Integrity, Android key attestation of the device key, App Attest); the server verifies it and applies `attestationMode`. Client checks are trivially bypassed and would give a false sense of security.
2. **Monitor ⇒ warn, enforce ⇒ block.** Monitor shows a banner (Codes, Settings). Enforce: registration is refused (`ATTESTATION_FAILED`), and on an already registered phone whose verdict is `failed` the approvals, backup and recovery-request screens are blocked. Codes keep working (local data the user owns).
3. **Pinning default off**, enabled per build with ≥ 2 SPKI pins (current + backup). Pins are installed before the first request; the kill-switch / extra pins come only from `/app/config` read over the pinned channel. A build that asks for pinning but cannot install it fails closed.
4. **No OTA updates** (`expo-updates` not installed). If OTA is ever added, code signing is mandatory.
5. **Exact versions** for `@expo/app-integrity` 58.0.2 and `react-native-ssl-public-key-pinning` 1.2.6. v58 docs / package do not mark `@expo/app-integrity` as alpha (older SDK docs and the launch blog did); its Android side uses `com.google.android.play:integrity:1.4.0` (Standard requests).

