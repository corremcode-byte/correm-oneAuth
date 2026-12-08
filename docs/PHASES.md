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
| 5 | Backup, Recovery, Device Management | Not started |
| 6 | Web Admin + Superadmin | Not started |
| 7 | Security Hardening | Not started |
| 8 | Testing and Store Release | Not started |
| 9 | Future: Correm app integration | Future |

---

## Phase 4 — Push Approval (number matching) (2026-12-08)

Scope: backend + mobile (additive); the web admin UI comes in Phase 6 (only the backend service for admin-login challenges exists). Research doc 3.20, 3.21, 4.3, 4.6, 5.1 (A6), 5.2 (B3, B4, B7), 7.5, 9.4. Block 0 (key split) skipped as instructed. Access-token TTL is 30 min (`JWT_ACCESS_TOKEN_TTL_SECONDS=1800` in `backend/.env` + `.env.example`). Phone UAT: [mobile/UAT-PHASE4.md](../mobile/UAT-PHASE4.md). Mobile details: [mobile/README.md](../mobile/README.md#push-approvals-phase-4).

### Built — backend

- **Challenges (B4)** live in Valkey only (no table); results go to `audit_logs`.
  - Storage: hash `challenge:{userId}:<id>` (TTL = 2 min + 5 min result retention) and an open-set zset. Atomic Lua scripts handle create (max 3 open), respond (expired / answered / number mismatch with an attempts counter / failed / ok, single use) and finish.
  - Fields: id (random UUID), userId, type (`login_admin` | `device_registration` | `generic`), requestingApplication (default `oneauth-admin`), a 2-digit number, context (IP, best-effort location, user agent → "Chrome on Windows" / "OneAuth app on Android (model)"), status, attempts.
- **Endpoints**:
  - `GET /challenges/pending` and `GET /challenges/:id`: bearer + device-signed. They never return the number.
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

### Decisions taken (please confirm)

1. **Biometric prompts**:
   - `GET /challenges/pending` and `GET /challenges/:id` are device-signed as you specified. With a per-use biometric key, every list load costs one prompt, so the app never polls them in the background. An approval from a push tap therefore costs 2 prompts (load + answer).
   - Proposal: make the two GETs bearer-only (doc 4.6 only says "authenticated"). The answer stays signed. That makes it 1 prompt.
2. **The response uses one body signature instead of the X-OneAuth-Signature header**, so an answer costs one prompt instead of two. It is the same message format family and verified twice on the server. This deviates from the "every signed route uses the header" convention.
3. `requestingApplication` for a new phone is `oneauth-mobile` ("OneAuth app on a new phone").
4. **Location is best effort**: "Local network" for private IPs, otherwise "Unknown location". There is no GeoIP database yet; MaxMind or another provider would be a separate decision.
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
