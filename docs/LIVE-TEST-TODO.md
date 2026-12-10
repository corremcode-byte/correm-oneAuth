# Live test TODO — everything still PENDING outside the dev machine

Everything here could not be checked on the shared Windows dev machine (no phone, no emulator, no Docker, no Mac). Tick an item only after it was run for real. Write the date and the result next to it. Order: do the setup items first, because the phone checks depend on them.

Status as of 2026-12-10 (end of the final phase). Scope now: **Android app + backend + web admin console**. iOS items stay listed but are not planned right now.

## 0. Priority order (do them top to bottom)

What already runs on the dev machine without a phone is **not** listed here. That includes the system end-to-end test with software phones (RUN-LOCALLY §7) and admin Playwright against the real backend.

| # | Item | Who | Section |
|---|---|---|---|
| 1 | Change the Hostinger SMTP mailbox password (it was shared in chat) | you | §1 |
| 2 | Backend reachable over **HTTPS**: Cloudflare quick tunnel (testing) or a VPS ([DEPLOY.md](DEPLOY.md)) | you | §8 |
| 3 | Expo account + first APK: `npx eas-cli build --platform android --profile preview` ([APK-BUILD.md](APK-BUILD.md)); back up the signing key (`eas credentials`) | you | §8 |
| 4 | Install the APK on an Android phone, first-run checklist (app lock, camera, notifications, battery optimisation) | you | §8 |
| 5 | Phase 2 device flows: sign-in → email OTP → registration → recovery codes; lock timeout; deep links | you + phone | §4 |
| 6 | Firebase project (FCM), then push approval UAT with two phones | you | §1, §4 |
| 7 | UAT Phase 3 (authenticator) and UAT Phase 5 (backup / recovery / devices) | you + phone | §4 |
| 8 | Admin console sign-in approved on the real phone, plus re-approval prompts | you + phone | §6 |
| 9 | Device-key checks (17) and the Android key attestation chain on a StrongBox + a TEE phone | phone | §3, §7 |
| 10 | Play Integrity: needs a Play Console app + internal testing track; then try `enforce` mode | you | §7, §8 |
| 11 | FLAG_SECURE, clipboard clear after suspend, "Use PIN", force update (426) on the phone | phone | §7, §8 |
| 12 | Certificate pinning with real pins (only after the HTTPS host is final) | you + phone | §7 |
| 13 | Stitch-vs-app visual check on the phone | you | §7 |
| 14 | Production: cookie / CSP on HTTPS domains, other browsers, screen reader | you | §6 |
| 15 | Housekeeping: D: cleanup, Docker-only checks | you | §1 |
| later | iOS build, App Attest, APNs (not in the current scope) | — | §2, §5, §7 |

## 1. Setup and housekeeping

- [ ] **Change the Hostinger SMTP mailbox password**
  - **Why:** the mailbox password used by `backend/.env` (`EMAIL_SMTP_*`, sender `noreply@corremadvisory.com`) was shared during setup. Treat it as exposed.
  - **What is needed:** access to the Hostinger email panel.
  - **How to test:**
    1. Set a new password in Hostinger.
    2. Put it in `backend/.env` only (never in git, chat or `.env.example`).
    3. Restart the API and the worker.
    4. Trigger "Forgot password" for a test account.
  - **Expected:** the email arrives. The worker log shows no SMTP auth error. The old password no longer logs in to webmail.

- [ ] **Clean up the old dev data on D:**
  - **Why:** D: was full (0 bytes free). Our data, logs and PID files were moved to `C:\Users\dev6\oneauth-dev`.
  - **What is needed:**
    - confirmation that the C: copies work (they do: PostgreSQL 5442 and Memurai 6389 run from C:);
    - a decision on the D: binaries.
  - **How to test:** with the services running from C:, delete **only our** old folders on `D:\oneauth-dev` that have a copy on C: (`pgdata16`, `memurai` data, `logs`, `avd`, old PID files). The JDK and PostgreSQL binaries are still used from D:; keep them or move them first. Never touch other developers' folders.
  - **Expected:**
    - D: has free space again;
    - `pg_ctl status -D C:\Users\dev6\oneauth-dev\pgdata16` is still running;
    - backend e2e still passes.

- [ ] **Kotlin / Gradle compile of the device-key module**
  - **Why:** the Android native module (`mobile/modules/device-key`, Kotlin) has never been compiled. The Phase 2 "Native compile" result is missing.
  - **What is needed:** a machine with the Android SDK and JDK 17. This machine has both on C: (`C:\Users\dev6\oneauth-dev\android-sdk`, JDK), but a full Gradle build is very slow here.
  - **How to test:** in `mobile/`, run `npm run prebuild`, then `cd android && .\gradlew :app:assembleDebug` (or `:device-key:compileDebugKotlin` for the module only).
  - **Expected:** `BUILD SUCCESSFUL`. Paste the result into `docs/PHASES.md` (Phase 2, row 11).

- [ ] **Firebase project for push (FCM)**
  - **What is needed:**
    - a Firebase project;
    - `google-services.json` for the package `com.correm.oneauth.dev`, given to the app via `GOOGLE_SERVICES_JSON` (git-ignored path);
    - a service-account JSON for the backend: `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_PATH` in `backend/.env`.
  - **How to test:**
    1. Build the app with the file.
    2. Register a phone.
    3. Run the worker.
    4. Sign in on a second phone.
  - **Expected:** an "Approve sign-in request" notification within seconds. The worker logs `push.sent`, and `audit_logs` has `push.sent`.

- [ ] **Docker-only checks**
  - **What is needed:** a machine with Docker (`docker compose up -d`: PostgreSQL, Valkey, Mailpit).
  - **How to test:** `cd backend && npm run migrate && npm run test:e2e`.
  - **Expected:** every e2e file passes, as on the dev machine with native PostgreSQL + Memurai (Phase 5: 152/152).

## 2. Phone builds and virtual devices

- [ ] **Android APK for Appetize.io**
  - **Why:** your decision: build the APK only after the app is complete.
  - **What is needed:** a release-like build with the JS bundle embedded (`eas build -p android --profile preview` or a local `gradlew assembleRelease`) and an Appetize account.
  - **How to test:**
    1. Upload the APK.
    2. Open it in the browser.
    3. Walk through local mode: add an account by paste, codes, delete / undo, settings.
  - **Expected:** the app starts and local-mode screens work.
  - **Limits:**
    - Appetize cannot reach the LAN backend: sign-in needs a public tunnel (separate decision);
    - hardware-key checks need a real phone;
    - FCM needs Google Play services on the virtual device.

- [ ] **iOS build**
  - **What is needed:** macOS with Xcode, or EAS Build; an Apple Developer account; an APNs key for push (`APNS_*` in `backend/.env`).
  - **How to test:** `eas build -p ios --profile development`, then install on an iPhone.
  - **Expected:**
    - prebuild and build succeed;
    - Secure Enclave key (`hardwareLevel: secure_enclave`);
    - Face ID prompt on signing;
    - time-sensitive push alert.

## 3. Device-key on-device checks (17)

From [mobile/modules/device-key/README.md](../mobile/modules/device-key/README.md#on-device-test-checklist). Tick each when done on a real phone. Android needs one StrongBox phone (Pixel 3+) and one TEE-only phone. iOS needs an iPhone, and #17 needs the simulator.

- [ ] 1: generate → base64 SPKI, `hardwareLevel` = `secure_enclave` / `strongbox` / `tee`
- [ ] 2: `getPublicKey()` / `getHardwareLevel()` → same values as step 1
- [ ] 3: sign → the system prompt shows; POST /devices accepts the signature
- [ ] 4: cancel the prompt → `ERR_DEVICE_KEY_USER_CANCELED`
- [ ] 5: wrong finger once, then right finger → success
- [ ] 6: too many wrong attempts → `ERR_DEVICE_KEY_AUTH_FAILED`
- [ ] 7: double tap → exactly one prompt; the second call → `ERR_DEVICE_KEY_FAILED`
- [ ] 8: new fingerprint / re-enrolled Face ID → `ERR_DEVICE_KEY_INVALIDATED`, the app asks to sign in again
- [ ] 9: screen lock removed → `ERR_DEVICE_KEY_AUTH_UNAVAILABLE`, then `ERR_DEVICE_KEY_INVALIDATED` after a new lock
- [ ] 10: no screen lock → `ERR_DEVICE_KEY_AUTH_UNAVAILABLE`
- [ ] 11: reinstall → key gone
- [ ] 12: StrongBox vs non-StrongBox → `strongbox` / `tee`, both verify
- [ ] 13: attestation chain contains the challenge
- [ ] 14: `deleteKey()` twice → `true`, `false`; `sign` → `ERR_DEVICE_KEY_NOT_FOUND`
- [ ] 15: invalid input → `ERR_DEVICE_KEY_INVALID_INPUT`
- [ ] 16: background while the prompt is open → cancelled; the next `sign` works
- [ ] 17: iOS simulator → `software`, signature verifies

**Expected:** every row matches the README "Expected" column. Each signature is verified with the backend `verifyP256Signature` (`npm run smoke` against a backend the phone can reach).

## 4. Phone UAT scripts

Run each script on real phones (Android first, then iOS) and fill in its Result column.

- [ ] **UAT Phase 3: authenticator** ([mobile/UAT-PHASE3.md](../mobile/UAT-PHASE3.md))
  - **Needs:** one phone.
  - **Covers:** QR scan with the camera, codes against a reference (e.g. GitHub 2FA test), app lock, screenshot block, clipboard clear, vault survives restart.
  - **Expected:** all PASS.

- [ ] **UAT Phase 4: push approval** ([mobile/UAT-PHASE4.md](../mobile/UAT-PHASE4.md))
  - **Needs:** two phones, FCM (section 1), the worker.
  - **Covers:** number matching, deny / not-me / lock emails, killed app, Doze, airplane mode, pull fallback.
  - **Expected:** all PASS. Write down the Doze delay (step 23).

- [ ] **UAT Phase 5: backup, recovery, devices** ([mobile/UAT-PHASE5.md](../mobile/UAT-PHASE5.md))
  - **Needs:** two phones, a superadmin token for the admin API, Mailpit or the real inbox.
  - **Covers:**
    - backup on / auto / offline / conflict / restore (merge, replace, old version) / damaged vault / off;
    - devices rename / remove / wipe;
    - sign-out choices;
    - recovery codes low / regenerate;
    - assisted recovery with the 24 h delay and the cancel link;
    - Android `allowBackup=false`.
  - **Expected:** all PASS. Record the passphrase KDF time (steps 5–6). If a mid-range phone takes more than 3 s, decide whether to lower the Argon2id memory (needs a format decision, see PHASES Phase 5 decisions).

- [ ] **Phase 2 device flows** (PHASES Phase 2 "PENDING (device)")
  - **Covers:** sign-in → OTP → registration → recovery codes, app-lock timeout, deep links (invite / reset), force-update and device-revoked screens.
  - **Expected:** all work on a real phone.

## 5. Backend items that need real services

- [ ] **Full OTP smoke** (`npm run smoke -- --full`)
  - **Needs:** a reachable mailbox (Mailpit or Hostinger).
  - **Expected:** sign-in → OTP from the inbox → registration → refresh, all OK.

- [ ] **Real APNs send**
  - **Needs:** an Apple key and an iPhone.
  - **Expected:** delivered, and `push.sent` is audited.

- [ ] **Recovery emails in a real inbox**
  - **Covers:** assisted-recovery request (user + every superadmin), approval ticket, rejection, cancel page, recovery completed, backups deleted, device removed by admin.
  - **Expected:**
    - each email arrives and renders;
    - the cancel link works once;
    - no secret is in any URL except the one-time cancel token.

## 6. Phase 6: web admin console

- [ ] **Admin sign-in approved on a real phone** (instead of `npm run dev:approve`)
  - **Needs:** a superadmin account with the OneAuth app registered on a real phone (and FCM for the push, section 1).
  - **How to test:**
    1. Sign in at the console.
    2. The push arrives on the phone ("Are you trying to sign in?", OneAuth admin panel).
    3. Type the number from the browser and approve with your fingerprint.
    4. Repeat with Deny and with "This wasn't me".
  - **Expected:**
    - Approve: dashboard within about 2 s.
    - Deny: "Sign-in denied".
    - "This wasn't me": the account is locked for 30 min and the other superadmins are emailed.

- [ ] **Re-approval prompt on the phone**
  - **How to test:** disable a user, or save a policy change.
  - **Expected:**
    - The phone shows **"Confirm an admin action?"** (OneAuth admin panel).
    - Approving lets the action through.
    - Denying leaves it blocked: the console says "The request was denied on your phone".

- [ ] **Recovery-code fallback with a real inbox**
  - **Needs:** the email worker running (`npm run worker`) and a real mailbox (Hostinger, after the password change in section 1).
  - **How to test:** console → "Use recovery code instead" → code → 6-digit email code.
  - **Expected:**
    - Signed in, and the session shows "recovery code + email code".
    - The same recovery code fails on a second try.

- [ ] **Production cookie and CSP on HTTPS domains**
  - **Needs:** the console and the API on HTTPS hosts of the same site (e.g. `admin.correm.com` and `auth.correm.com`), and `CORS_ORIGINS=https://admin.correm.com`.
  - **How to test:**
    1. Sign in and check the cookie in DevTools.
    2. Post to an admin endpoint from another origin.
  - **Expected:**
    - The cookie is `__Host-oneauth_admin` with `Secure`, `HttpOnly` and `SameSite=Lax`, no Domain attribute.
    - The other origin gets `403 ORIGIN_NOT_ALLOWED`.
    - No console errors from CSP.
    - Decide the console's own CSP headers at the hosting layer (Phase 7).

- [ ] **Other browsers**
  - **Needs:** Firefox, Safari and Edge.
  - **How to test:** sign in, the idle warning (wait 13 min), theme toggle, CSV download.
  - **Expected:** the same behaviour as in Chromium. Safari: check whether the `Secure` cookie is accepted on `http://localhost` (not verified); if it is not, test Safari over HTTPS.

- [ ] **Screen reader pass**
  - **Needs:** NVDA (Windows) or VoiceOver.
  - **How to test:** sign in, approve, invite a user, the confirmation dialogs.
  - **Expected:**
    - Dialogs are announced with their title.
    - The countdown is readable.
    - Toasts are announced.
    - (axe already reports no serious / critical issues on the main screens.)

- [ ] **Decisions open from Phase 6**: see PHASES.md, Phase 6, "Decisions": TOTP fallback, the Stitch-only features list, and admin password change.

## 7. Phase 7: Stitch mobile UI + security hardening

- [ ] **Real Play Integrity verdict (Android)**
  - **Needs:**
    - Play Console app linked to a Google Cloud project, with the Play Integrity API enabled.
    - `EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER` in the build.
    - The backend's Play Integrity decryption keys / service account (see backend `.env.example`).
    - A Play-distributed build (internal testing track). Appetize cannot produce a valid verdict.
  - **How to test:** register a phone in `monitor` mode, then in `enforce` mode; also from a rooted / emulator phone.
  - **Expected:**
    - A genuine phone shows device `attestationStatus=passed`, and the audit has the per-check results.
    - A rooted phone or emulator gets `failed`. In monitor mode it sees the warning banner. In enforce mode registration is refused with the "did not pass the security check" message.

- [ ] **Android key attestation chain on a real phone**
  - **Needs:** a StrongBox phone (Pixel 6+) and a TEE-only phone.
  - **How to test:** register and read the audit / device row.
  - **Expected:**
    - The chain verifies to a pinned Google root.
    - The challenge equals the nonce.
    - The security level is StrongBox or TEE and matches `keyHardwareLevel`.
    - A software-only emulator fails the check.

- [ ] **Real App Attest (iOS)**
  - **Needs:**
    - An Apple Developer account with the App Attest capability.
    - `APP_ATTEST_ENV=development` for dev builds and `production` for TestFlight.
    - A physical iPhone (the simulator is not supported).
  - **How to test:** register in monitor mode, then in enforce mode.
  - **Expected:** the attestation object verifies (Apple root, nonce, `keyId`, AAGUID matching the environment), and the device shows `passed`.

- [ ] **Certificate pinning on a device**
  - **Needs:**
    - An HTTPS API host.
    - The SPKI hashes of the current key and of a backup key.
    - `EXPO_PUBLIC_CERT_PINNING=on` plus the pins in a release build.
  - **How to test:**
    1. Use the app normally.
    2. Put a MITM proxy (mitmproxy / Charles with a user CA) in front of the phone.
    3. Set backend `CERT_PINNING_ENFORCE=false` and restart the app (kill-switch).
    4. Publish an extra pin in `CERT_PINNING_SPKI_SHA256` and rotate the server key to it.
  - **Expected:**
    - Step 1 works.
    - Step 2: every API call fails, and the log shows "Certificate pinning blocked a connection" with the host only.
    - Step 3: the app connects through the proxy again.
    - Step 4: the app keeps working.
  - Also verify that a build with wrong pins cannot reach the API. This is why a backup pin is required.

- [ ] **Stitch vs app visual comparison on a phone**
  - **Needs:**
    - An Appetize / Android phone build.
    - The screenshots in `docs/stitch-compare-mobile/` (web preview).
  - **How to test:** compare every screen in dark and light against the Stitch HTML, including the native-only screens (QR scanner, lock screen, OS biometric prompt).
  - **Expected:**
    - Same colours, typography (Inter / Source Code Pro), spacing, radius and icons.
    - The countdown ring is smooth and does not stutter while scrolling 50 accounts.
    - The last 5 s are red, with a pulse on the new code.
    - Haptic on copy.
    - With "Remove animations" (Android) / "Reduce motion" (iOS) on, the ring jumps per second and there is no pulse.
    - Dynamic font at 200% does not clip the codes.

- [ ] **FLAG_SECURE and app-switcher snapshot**
  - **Needs:** an Android phone and an iPhone.
  - **How to test:** open Codes, Recovery codes, Backup and Scan, then take a screenshot and open recent apps.
  - **Expected:**
    - Android: the screenshot is blocked and the recents preview is blank.
    - iOS: the recents snapshot is blurred, on every screen.

- [ ] **Force update (426) on a device**
  - **How to test:** raise the policy `minAppVersion` above the installed version.
  - **Expected:** the next API call, or the next app start (`/app/config`), shows "Update OneAuth" and nothing else is reachable.

## 8. Final phase: APK, server reachability, new checks

- [ ] **Backend over HTTPS for the phone**
  - **Why:** release APKs (`preview` / `production` EAS profiles) contain no cleartext exception and refuse to build without an `https://` API URL (`assertReleaseApiUrl` in `mobile/app.config.ts`).
  - **Options:** (b) a Cloudflare quick tunnel for testing, or (c) a VPS with Nginx + Let's Encrypt. See [APK-BUILD.md](APK-BUILD.md) and [DEPLOY.md](DEPLOY.md).
  - **How to test:** open `https://<host>/health` from the phone's browser.
  - **Expected:** `{"status":"ok", ...}` with database and redis `up`.

- [ ] **First APK build and install**
  - **Needs:** an Expo account (`npx eas-cli login`), `EXPO_PUBLIC_API_BASE_URL` set to the HTTPS host as an EAS env variable.
  - **How to test:**
    1. `npx eas-cli build --platform android --profile preview`.
    2. Download the APK on the phone and allow "Install unknown apps" for the browser.
    3. Run `eas credentials` and back up the keystore.
  - **Expected:** the build finishes, the app installs and opens on Welcome. The Kotlin device-key module is compiled by this build (this closes the §1 "Kotlin / Gradle compile" item).

- [ ] **First-run checklist on the phone**
  - **Expected:**
    - the app lock is offered and works;
    - the camera permission prompt appears on "Scan QR";
    - notifications are allowed (Android 13+ prompt);
    - battery optimisation is set to "Unrestricted" for OneAuth (so approvals arrive in Doze).

- [ ] **Enforce mode against a phone that failed attestation**
  - **How to test:**
    1. With the policy in `monitor`, register a phone that fails (emulator or rooted). It shows the warning banner.
    2. Switch the policy to `enforce`.
    3. On that phone: answer an approval, open Backup, create new recovery codes.
  - **Expected:** each one is refused with "This phone did not pass the security check" (server 403 `ATTESTATION_FAILED`, audit `device.integrity_blocked`). The Codes screen keeps working. Refresh, rename and "remove this phone" still work.

- [ ] **Revocation status list from the production server**
  - Already checked from the dev machine on 2026-12-10 against Google's real list (1850 entries; a listed serial is reported as revoked).
  - **How to test:** on the VPS, register a real phone in `monitor` mode and read the audit entry.
  - **Expected:** no `revocation_unchecked` reason, which means the server can reach `android.googleapis.com`.

- [ ] **Clipboard clear after suspend**
  - **How to test:** copy a code, switch to another app for more than 30 s, come back to OneAuth, then paste somewhere.
  - **Expected:** the clipboard is empty. If you copied something else in between, that text is kept.

- [ ] **Lock screen "Use PIN"**
  - **How to test:** lock the app, fail the fingerprint once, tap "Use PIN".
  - **Expected:** the system prompt for the phone PIN / pattern / password opens, and the right PIN unlocks the app.
