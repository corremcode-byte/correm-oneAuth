# OneAuth Mobile (Phase 2 — App Foundation, Phase 3 — Authenticator, Phase 4 — Push Approval, Phase 5 — Backup, Recovery, Devices, Phase 7 — Stitch UI + Security Hardening)

React Native + Expo SDK 58 (TypeScript strict, Expo Router, **development builds — not Expo Go**) plus a custom Expo module, [`modules/device-key`](modules/device-key/README.md), that keeps the device signing key in the Secure Enclave (iOS) or the Android Keystore (StrongBox → TEE).

Source of truth: [`docs/Correm_OneAuth_Technical_Research.md`](../docs/Correm_OneAuth_Technical_Research.md). Progress: [`docs/PHASES.md`](../docs/PHASES.md).

## What is in here

| Path | What |
|---|---|
| `app/` | Expo Router routes: `(onboarding)`, `(auth)`, `(app)` with tabs Accounts / Approvals / Settings, plus `update-required` and `device-revoked` status screens. `_layout.tsx` guards the groups with `Stack.Protected`. |
| `src/api/` | `ApiClient` (access token in memory only, single-flight refresh signed by the device key, `X-App-Version`/`X-App-Platform`, typed `ApiError`, timeout, GET-only retry, offline detection, certificate-pinning hook), endpoint wrappers, zod response schemas (extra fields tolerated), request-signing helpers. |
| `src/security/` | Redacting logger, SecureStore wrapper (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, wipe on reinstall), device-key adapter + error mapping, biometrics, clipboard auto-clear (30 s), screenshot blocking. |
| `src/stores/` | zustand stores: `auth`, `settings` (persisted), `lock`, `appStatus`. |
| `src/features/` | Device registration, deep links (`#token=` fragment), password hints, form validation, user-facing error messages. |
| `src/screens/`, `src/ui/` | Screens and accessible UI kit (48 dp touch targets, labels, Dynamic Type). |
| `modules/device-key/` | Swift + Kotlin native module (hardware key, biometric-gated signing, attestation chain). Its README lists the on-device test steps. |
| `test/` | Jest + jest-expo + React Native Testing Library. Native modules are mocked; a software P-256 key (`test/fakes/softwareDeviceKey.ts`) replaces the hardware key. |
| `scripts/smoke.ts` | e2e smoke test of the app's API layer against a real backend. |
| `src/otp/` | Phase 3: strict `otpauth://` parser + manual-entry validation, base32, HOTP/TOTP on `@noble/hashes` (RFC 4226 / 6238 vectors), shared 1-second ticker, clock-drift check, on-device self-test. |
| `src/vault/` | Phase 3: encrypted account vault (`VaultService`: AES-256-GCM, key in SecureStore, ciphertext file in app storage), icons, search / reorder helpers, lifecycle (open on unlock, forget on lock). `.web.ts` files = web-preview fallbacks. |
| `e2e/`, `playwright.config.ts`, `scripts/serve-web.mjs` | Playwright tests of the **web preview** (not secure, UI harness only). |
| `UAT-PHASE3.md` | Step-by-step phone UAT for the authenticator. |
| `src/push/` | Phase 4: OS push behind a `PushPlatform` interface (expo-notifications: FCM / APNs device token, Android channel `approvals`, permission, tap / foreground listeners), token sync (`PATCH /devices/me/push-token` only when the token changed), `usePushNotifications` hook. |
| `src/features/approvals/`, `src/stores/approvalsStore.ts` | Phase 4: load pending requests, answer them (outcomes: approved / denied / reported / wrong number / blocked / already answered / expired / gone), web-preview simulated requests. |
| `UAT-PHASE4.md` | Two-phone UAT for push approvals (number match, deny, not-me, expiry, killed app, battery saver, airplane mode). |

## Setup

> Windows dev machine: npm is slow here. Use the flags from the root `CLAUDE.md`:
> `NODE_OPTIONS=--dns-result-order=ipv4first npm install --fetch-timeout=30000 --fetch-retries=5`

```bash
cd mobile
cp .env.example .env          # then edit EXPO_PUBLIC_API_BASE_URL
npm install
```

`EXPO_PUBLIC_API_BASE_URL` must be reachable **from the phone**: use the PC's LAN IP (e.g. `http://192.168.1.10:4710`), not `localhost`. The phone and the PC must be on the same Wi-Fi/LAN. Windows Firewall may block inbound port 4710; adding a rule needs an administrator:

```powershell
# run as Administrator (affects the whole machine)
New-NetFirewallRule -DisplayName "OneAuth API 4710 (dev)" -Direction Inbound -Protocol TCP -LocalPort 4710 -Action Allow -Profile Private
```

Alternative without a firewall rule (USB only): `adb reverse tcp:4710 tcp:4710` and set `EXPO_PUBLIC_API_BASE_URL=http://localhost:4710`.

Release builds require `https://` (enforced in `src/config/env.ts` when `EXPO_PUBLIC_APP_ENV=production`).

## Scripts

| Command | What |
|---|---|
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm run lint` | ESLint (`eslint-config-expo` + prettier, `no-console`), 0 warnings allowed |
| `npm test` | Jest unit + screen + contract tests |
| `npm run smoke -- --base http://<ip>:4710` | Smoke test against a running backend (see below) |
| `npm run doctor` | `npx expo-doctor` |
| `npm run prebuild` | `expo prebuild --no-install` (generates `android/` + `ios/`, git-ignored) |
| `npm run web:export` | Phase 3: export the web preview to `dist/` (git-ignored) |
| `npm run web:serve` | Serve `dist/` on `127.0.0.1:5712` (`WEB_PREVIEW_PORT`) |
| `npm run test:web` | Playwright tests of the web preview (starts `web:serve` itself) |
| `npm start` | Metro for the development build (`expo start --dev-client`) |
| `npm run android` | Build + install the development build on a USB-connected phone |

## Running on a real Android phone (no emulator on this machine)

The dev PC has no hardware virtualization, so there is no emulator. Use a real phone:

1. On the phone: **Settings → About phone → tap "Build number" 7 times** → Developer options → turn on **USB debugging**.
2. Connect it by USB and accept the "Allow USB debugging?" prompt (tick "Always allow from this computer").
3. In a terminal with the SDK on `PATH`:
   ```powershell
   $env:ANDROID_HOME = "C:\Users\dev6\oneauth-dev\android-sdk"   # moved from D: (D: is full)
   $env:JAVA_HOME    = "D:\oneauth-dev\jdk17"
   $env:Path = "$env:ANDROID_HOME\platform-tools;$env:JAVA_HOME\bin;$env:Path"
   adb devices          # must list the phone as "device" (not "unauthorized")
   ```
4. `cd mobile; npx expo run:android` — the first build downloads Gradle, the NDK/build-tools it needs and compiles the native modules (slow on this machine). It installs the dev build and starts Metro.
5. Open the app, choose **Sign in** and use an account created by the superadmin (invite). The OTP arrives by email.

Then work through the device checklist in [`modules/device-key/README.md`](modules/device-key/README.md) (StrongBox/TEE level, biometric prompt, key invalidation after a new fingerprint, attestation chain, screenshot block, app lock).

## Android emulator (installed, needs an administrator once)

An emulator and a virtual device are already installed on C: (D: is full):

- SDK: `C:\Users\dev6\oneauth-dev\android-sdk` (emulator 37.3, system image `android-35;google_apis;x86_64`)
- AVD: `oneauth_api35` (Pixel 7) in `C:\Users\dev6\oneauth-dev\avd`

It does not boot yet: "x86_64 emulation currently requires hardware acceleration". The hypervisor runs, but the Windows features must be enabled **by an administrator, followed by a reboot of the shared machine**:

```powershell
# Administrator PowerShell
Get-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform, Microsoft-Hyper-V | Select-Object FeatureName, State
Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart
Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All -NoRestart
Restart-Computer
```

Afterwards (no admin needed):

```powershell
$env:ANDROID_HOME     = "C:\Users\dev6\oneauth-dev\android-sdk"
$env:ANDROID_AVD_HOME = "C:\Users\dev6\oneauth-dev\avd"
$env:JAVA_HOME        = "D:\oneauth-dev\jdk17"
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd oneauth_api35 -no-snapshot -gpu swiftshader_indirect
# in mobile/.env: EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:4710   (10.0.2.2 = the PC from inside the emulator)
npx expo run:android
# simulate a fingerprint for BiometricPrompt: adb -e emu finger touch 1
```

An emulator key is software-backed (no StrongBox / real TEE attestation), so the hardware items of the device-key checklist still need a real phone.

## iOS (nothing to install on this Windows machine)

iOS builds need a Mac or EAS Build (cloud). With an Expo account and a paid Apple Developer account:

1. `npm install -g eas-cli` → `eas login`
2. `eas init` (writes the project id; put it into `EAS_PROJECT_ID` in `.env`, never commit credentials)
3. Set `APP_BUNDLE_ID` (e.g. `com.correm.oneauth.dev`) and register the device: `eas device:create` (opens a link to install a profile on the iPhone)
4. `eas build --profile development --platform ios` → install from the link/QR code
5. `npx expo start --dev-client` on the PC and open the project from the dev build

Secure Enclave needs a real iPhone (the simulator has no Secure Enclave).

## Smoke test against the real backend

Start the backend (`backend/`: `npm run dev` + `npm run worker:dev`), then:

```bash
npm run smoke -- --base http://192.168.1.10:4710
```

It drives the app's **own** `ApiClient`, endpoints and device-registration code with a software P-256 key and checks health, the error contract (`INVALID_CREDENTIALS`, `VALIDATION_FAILED`, `OTP_INVALID`, `REGISTRATION_TICKET_INVALID`) and a device-signed refresh rejected with `DEVICE_SIGNATURE_INVALID`.

The full sign-in flow needs a real mailbox for the OTP:

```bash
SMOKE_PASSWORD='…' npm run smoke -- --base http://… --email you@example.com --full
```

You type the OTP from the email; it then registers a software "device", calls `/me` and `/devices`, refreshes (device-signed) and logs out. The password comes from the environment only; tokens and recovery codes are never printed.

## Configuration

`app.config.ts` reads build-time values from the environment (see `.env.example`):

| Variable | Default | Notes |
|---|---|---|
| `APP_BUNDLE_ID` / `APP_ANDROID_PACKAGE` | `com.correm.oneauth.dev` | **Decision pending** — final ids must be chosen before the first store build; they cannot change later. |
| `APP_DISPLAY_NAME` | `OneAuth (Dev)` | |
| `APP_SCHEME` | `oneauth` | Custom scheme for deep links (`oneauth://invite#token=…`). |
| `APP_LINK_HOST` | empty | Set to enable Universal Links / App Links (needs `apple-app-site-association` + `assetlinks.json` on that host). |
| `EAS_PROJECT_ID` | empty | From `eas init`. |
| `GOOGLE_SERVICES_JSON` | empty | Phase 4: path to the Firebase **Android** config (`google-services.json`, git-ignored) for FCM. Empty = build without FCM (approvals by pull only). A path to a missing file stops the build with a clear error. On EAS: a file environment variable. |
| `APP_APNS_MODE` | `development` | Phase 4: `aps-environment` of the iOS build (`production` for TestFlight / App Store). |

`eas.json` has `development`, `preview` and `production` profiles. It holds no secrets.

## Authenticator (Phase 3)

- **Add an account**: Accounts → Add → *Scan QR code* (expo-camera, QR only, torch, permission flow with a Settings link) / *Enter setup key* (manual form, advanced: algorithm, digits, period, counter) / *Paste setup link* (`otpauth://…`, also handy on Appetize where there is no camera) → *Check the account* (edit issuer / name / icon, duplicate warning) → Save.
- **Parser rules** (`src/otp/otpauth.ts`): only `otpauth://totp|hotp/…`; base32 secret (lowercase, spaces, hyphens and correct `=` padding accepted; 80–1024 bits); digits 6 or 8; period 15–120 s; SHA1 / SHA256 / SHA512; HOTP needs `counter`; label `Issuer:account`, percent-decoded, issuer parameter wins; control / bidi characters and over-long labels rejected; duplicate parameters rejected; unknown parameters ignored; max 2048 characters. Error messages never contain the secret.
- **Vault** (`src/vault/VaultService.ts`): random 256-bit key in SecureStore (`oneauth.vault.key.v1`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`); AES-256-GCM, fresh 96-bit nonce per write, AAD `oneauth-vault-v1`; ciphertext in `Documents/oneauth-vault.v1.json` (atomic temp-file + move). Decrypted only while the app is unlocked; locking zeroes the key in memory. Tampered data / wrong key / missing key / corrupt file → a typed error with a clear message; the file is never overwritten or "repaired" (restore comes in Phase 5). Screens and stores only see `AccountSummary` (no secret); staged QR / manual input stays inside the vault behind an opaque token, so secrets never reach navigation params, stores or logs. Reinstall: the install check wipes the key and the file. Sign-out and device revoke keep the vault (local codes belong to the user).
- **Codes**: one shared timer (stops in the background) drives every row; code shown as `482 913`, ring countdown (red in the last 5 s), optional next code (Settings → Codes). Tap = copy the code only + haptic + toast, clipboard cleared after 30 s. HOTP: *Get code* persists `counter + 1` before showing the code; the button ignores a second tap while the first is running. Clock drift: `GET /health/live` `Date` header vs phone time; warning above 30 s; no warning offline or without a `Date` header.
- **Edit / remove / reorder**: ⋯ on a row → edit issuer / name / icon or remove (confirmation + biometric / PIN prompt, doc 9.6) → 5 s **Undo** on the list. *Reorder* mode: arrows, a drag handle (PanResponder) and screen-reader actions; the order is saved.
- **Screenshots** are blocked on the accounts list and the add screens.
- **Self-test**: Settings → Codes → *Check the code generator* runs the 22 RFC vectors on the device (verifies the JS engine, e.g. Hermes on a phone / Appetize).

## Push approvals (Phase 4)

Doc 3.20 / 3.21 / 4.3 / 4.6. Backend: `backend/src/challenges`, `backend/src/push`.

- **Approving phone** (Approvals tab): the list loads on the first visit, on pull-to-refresh / *Refresh* and when a push arrives while the app is open. Loading is a plain bearer GET (`GET /challenges/pending`, no device signature, no biometric prompt; retried on 503 / network like other GETs). Only the answer asks for the fingerprint / PIN. A request shows the app, browser / device, location (best effort), IP, time and a countdown (2 minutes, from the server's `expiresIn`, so a wrong phone clock does not matter). Type the **2-digit number** shown on the sign-in screen → **Approve**, or **Deny**, or **This wasn't me** (with a confirmation step: it blocks the sign-in, locks the account for a while and emails the superadmins).
- **One biometric prompt per answer**: `POST /challenges/:id/response` carries ONE device signature in the body over `ONEAUTH-CHALLENGE-V1\nid\ndecision\nnumber\ntimestamp\nnonce` (number empty for deny / not-me); `X-OneAuth-Device-Id / -Timestamp / -Nonce` are headers, `X-OneAuth-Signature` is not sent (`ApiClient` option `signedBody`).
- **Answer states**: wrong number (attempts left, input cleared), blocked after the 3rd wrong number, already answered, expired (server 410 or the local countdown), no longer waiting (404), network / 429 / cancelled biometric (message, the request stays, try again). One answer at a time (double taps do nothing).
- **New phone** (`/approval-required`): `POST /auth/login` answers `approval_required` when the account already has a phone. The screen shows the number + countdown and polls `GET /auth/challenge-status` every 2.5 s with the `X-OneAuth-Challenge-Token` header (the token is memory only, never in a URL or log). Approved → the server hands out a registration ticket once → **Register this phone**. Denied / blocked / cancelled / expired → *Sign in again*. *Cancel* and *Use a recovery code* cancel the request (`DELETE /auth/challenge-status`, best effort). Offline → "Still trying…" until the deadline.
- **Push**: Android: native FCM token (not an Expo push token), channel `approvals` (max importance, private on the lock screen), runtime permission on Android 13+ asked once (during registration, or on the first signed-in start). iOS: APNs device token, `time-sensitive` entitlement. The token goes with `POST /devices` at registration (no extra prompt) and later only when it changes (`PATCH /devices/me/push-token`, signed = one prompt; the last sent value is kept in SecureStore and wiped on sign-out). The push carries only the challenge id; tapping it opens the request (after the app lock); a push in the foreground shows a banner and refreshes an open Approvals tab. Without permission / FCM the Approvals tab still works (pull).
- **Web preview**: no push in a browser; the Approvals tab has **Simulate incoming request** (local, nothing is sent or signed; the hint shows the number to type).
- **FCM setup** (dev): Firebase console → project → add an Android app with the package from `APP_ANDROID_PACKAGE` → download `google-services.json` to a git-ignored place (e.g. `mobile/google-services.json`) → `GOOGLE_SERVICES_JSON=./google-services.json` in `mobile/.env` → `npx expo prebuild --clean`. Backend: a service-account JSON (Firebase → Project settings → Service accounts) at `FCM_SERVICE_ACCOUNT_PATH` + `FCM_PROJECT_ID` in `backend/.env`, and the worker running.

## Backup, recovery and devices (Phase 5)

Doc 3.17 / 3.18 / 4.7 / 4.8 / 9.8 / 9.12. Backend: `backend/src/backups`, `backend/src/recovery`, `backend/src/devices`. Phone UAT: [UAT-PHASE5.md](UAT-PHASE5.md).

- **End-to-end encrypted backup** (Settings → *Encrypted backup*, `src/backup`, screens in `src/screens/BackupScreens.tsx`):
  - A random 32-byte **backup key** encrypts the vault export (AES-256-GCM, aad `oneauth-backup-data-v1`; document `{format:'oneauth-backup', version:1, createdAt, entries}`).
  - The backup key is wrapped (AES-256-GCM, aad `oneauth-backup-key-v1`, 60 bytes) with a key derived from the **backup passphrase**: **Argon2id m=19 MiB, t=2, p=1** (`@noble/hashes`, async with progress; scrypt N=2^15 accepted on restore). The passphrase is NFKC-normalised.
  - The passphrase is **never stored or sent**. Only ciphertext, the wrapped key and the KDF parameters go to `PUT /backups` (device-signed, one prompt).
  - A downloaded backup's KDF parameters are checked against an allow-list (no OOM / weak parameters from a hostile server).
  - Passphrase rules: at least 14 characters, strength score ≥ 3 (repeats, sequences, service words, the user's name / email lower the score). There is a strength meter and a confirm field, and the user must tick "I understand it cannot be reset".
  - Format version 1. A newer format or another cipher → "made by a newer version of OneAuth".
- **Auto-backup**: every saved change (not lock / unlock) schedules **one** upload after 5 s (debounced).
  - Offline / 5xx → retry after 30 s, 2 min, 10 min, and again when the phone is back online.
  - A cancelled biometric prompt → waits for *Back up now*.
  - 409 (a newer backup from another phone) → **conflict**: the user chooses *Restore and merge* or *Keep this phone's accounts* (overwrite). There is no automatic retry.
  - 413 → "too large". The server keeps the newest **5** versions.
- **Restore** (Settings, Accounts when the vault is damaged, or a version from the list):
  1. The passphrase unwraps the key (wrong → "not correct", nothing changes).
  2. A preview shows the version, date and account count.
  3. The user picks **Add to this phone** (merge: duplicates by secret or issuer + name are skipped, an HOTP counter only moves forward) or **Replace** (with a confirmation).
  - A damaged local vault (key missing / unreadable) offers only *Restore this backup*, which writes a new vault key.
  - After a restore, backup is on with the same backup key; if the restored version is not the newest, the next upload continues from the newest.
  - Downloads are device-signed and rate limited (10 / hour / device).
- **Change passphrase**: same backup key, new salt. Old versions still open with the old passphrase.
- **Turn off**: a signed `DELETE /backups` deletes **every** version, then the local key is deleted.
- **Sign-out**: the backup key and settings are wiped with the session. *Sign out and keep accounts* (default) or *Sign out and erase accounts*.
- **Devices**:
  - a *This phone* badge (`isCurrent` from the server);
  - rename (signed `PATCH /devices/:id`, 1–64 characters, no control characters);
  - remove (signed).
  - A removed phone gets `401 DEVICE_REVOKED` on its next call and **wipes itself**: vault, keys and session (`SessionEndReason 'device_revoked'`, "This phone was removed").
- **Recovery**:
  - Settings → *Recovery codes*: N of 10 left, a low warning at ≤ 2, regenerate with a confirmation (signed). The new codes are shown once.
  - Settings → *Recovery requests*: my assisted-recovery requests; an unexpected one can be cancelled (signed).
  - Lost phone without codes: Sign in → recovery → **Ask an administrator** (`POST /auth/recovery/request`; the same answer for any email). After a superadmin approves (not before 24 h), a one-time **recovery ticket** arrives by email and is used in the recovery screen's ticket mode (`recoveryTicket`, 4 × 5 characters). A cancel link in the email opens a backend HTML page.
- **Web preview demo account** (browser only): *Preview signed-in screens (demo account)* on the Welcome screen uses an in-browser fake backend (`src/preview/previewBackend.ts`, no signatures, no real account). It runs the REAL vault + backup crypto, so devices, recovery codes / requests and backup can be clicked through. It refuses to start on Android / iOS.
- **OpenAPI snapshot** for the contract test: `cd backend && npm run openapi:snapshot` (writes `mobile/test/contract/openapi.snapshot.json`).
- **Android**: `allowBackup="false"` (Google auto-backup / adb backup never copies OneAuth data); iOS Keychain items are `THIS_DEVICE_ONLY`.

### APK for Appetize.io (virtual phone in the browser)

Release-style APK with the JS bundle embedded (no Metro needed), signed with the debug keystore (testing only). PowerShell on this machine:

```powershell
$env:JAVA_HOME = "D:\oneauth-dev\jdk17"; $env:ANDROID_HOME = "C:\Users\dev6\oneauth-dev\android-sdk"
$env:GRADLE_USER_HOME = "C:\Users\dev6\oneauth-dev\gradle-home"; $env:Path = "$env:JAVA_HOME\bin;$env:Path"
npx expo prebuild --no-install --platform android     # then restore android/local.properties (sdk.dir=C:/Users/dev6/oneauth-dev/android-sdk)
cd android; .\gradlew.bat assembleRelease "-PreactNativeArchitectures=x86_64,arm64-v8a" --no-daemon
# -> android/app/build/outputs/apk/release/app-release.apk  (upload to Appetize)
```

On Appetize: set a screen-lock PIN in the device settings first (otherwise the OneAuth lock screen reports "no screen lock"); use **local mode** (the LAN backend is unreachable without a public tunnel); add accounts with *Paste setup link* (no camera).

### Web preview (UI harness only — NOT secure)

`npm run web:export` builds `dist/` (git-ignored); `npm run test:web` serves it on `127.0.0.1:5712` and runs Playwright (backend mocked with `page.route`). In the browser: SecureStore and the vault file fall back to `localStorage` (`*.web.ts`), the device key is a stub (local mode only), the app lock is skipped and a red **"WEB PREVIEW - not secure"** banner is always shown. A build with `EXPO_PUBLIC_APP_ENV=production` refuses to start on web. Phones never use these fallbacks (Metro picks `.web.ts` only for the web platform).

## Stitch UI (design system)

- Tokens: [`src/ui/theme.ts`](src/ui/theme.ts) — Stitch colours (dark obsidian hero + warm light), Inter / Source Code Pro (bundled via `@expo-google-fonts/*`, loaded in `app/_layout.tsx` while the splash is up), radius 12/14/20/24, 48 dp touch targets. Old token names are kept as aliases.
- Components: [`src/ui/components.tsx`](src/ui/components.tsx) (Button, TextField, InfoBox, EmptyState …), [`src/ui/kit.tsx`](src/ui/kit.tsx) (Card, Badge, ListRow, IconButton, Fab, Sheet, Dialog, Skeleton, OtpBoxes, SearchField, ScreenHeader, StatusHero), [`src/ui/otpComponents.tsx`](src/ui/otpComponents.tsx) (CountdownRing, ProgressRing, Toast). Icons: `lucide-react-native`.
- Countdown ring: ONE `Animated.Value` per TOTP period ([`src/otp/ringClock.ts`](src/otp/ringClock.ts)) driven by the shared second ticker; one linear native-driver animation per period roll (two clipped half rings rotated — transforms only), re-synced on foreground, per-second jumps with "reduce motion". Last 5 s red, pulse on a new code, haptics on copy / next HOTP code.
- Screen map + the list of Stitch elements we did not build: `docs/stitch-compare-mobile/README.md` (local only, git-ignored). Screenshots: `npm run web:export` then `STITCH_SCREENSHOTS=1 npx playwright test e2e/stitch-screens.spec.ts`.

## Security hardening (Phase 7)

- **Integrity evidence at registration** ([`src/security/integrity.ts`](src/security/integrity.ts), `@expo/app-integrity` **58.0.2 exact**): Android sends a Play Integrity token (Standard request, `requestHash = hex(SHA-256("ONEAUTH-INTEGRITY-V1
" + nonce))`, needs `EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER`) plus the Keystore **key-attestation chain of the device key** (challenge = nonce, via `modules/device-key`); iOS sends an App Attest object + key id (challenge = nonce; entitlement from `APP_ATTEST_ENV`). The app never judges "rooted" itself: the server verifies and applies the admin policy. Failures are swallowed (no evidence ⇒ server policy decides).
- **Signals**: the server's verdict (`attestationStatus`) + mode (`GET /app/config`) drive the UI — monitor ⇒ warning banner on Codes / Settings; enforce ⇒ approvals, backup and recovery-request screens show "Blocked on this phone" (the server refuses them too); registration refused with `ATTESTATION_FAILED` shows a clear message.
- **Certificate pinning** ([`src/security/pinning.ts`](src/security/pinning.ts), `react-native-ssl-public-key-pinning` **1.2.6 exact**): `EXPO_PUBLIC_CERT_PINNING=on` + ≥ 2 SPKI SHA-256 pins (current + backup), **default off**. Pins are installed before the first request (the ApiClient hook waits); `GET /app/config` is then read over the pinned channel and can switch pinning off (remote kill-switch) or add rotation pins. A pinning build whose native module is missing fails closed. Not available in Expo Go / web.
- **Force update**: every API call carries `X-App-Version` / `X-App-Platform`; any 426 `APP_UPDATE_REQUIRED` switches the whole app to the update screen, and the startup `/app/config` check does the same proactively.
- **Platform**: Android release has no cleartext (only the debug manifests allow it), `allowBackup=false`, minSdk 24 / targetSdk 36; iOS ATS on (`NSAllowsArbitraryLoads=false`, local networking only in non-production builds); FLAG_SECURE on code / recovery / backup / scan screens, iOS app-switcher blur for the whole app; no OTA (`expo-updates` is not installed).
- Review details: [`docs/SECURITY-REVIEW.md`](../docs/SECURITY-REVIEW.md) (MASVS table).

## Security notes

- Access tokens live only in memory; the refresh token and device id are in SecureStore (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, excluded from backups). On a fresh install (iOS keeps Keychain items) everything is wiped and the old key deleted.
- Every refresh / device removal / recovery-code regeneration is signed by the hardware key (`ONEAUTH-SIG-V1`). The key requires user authentication per use, so a refresh shows the biometric prompt.
- If the key is invalidated (new fingerprint enrolled, lock screen removed) the session ends and the user signs in again.
- Invite / reset tokens travel in the URL **fragment**, are moved to memory by `app/+native-intent.tsx`, and never enter navigation params.
- The logger redacts tokens, JWTs, codes, passwords and long blobs; `console.*` is forbidden by lint outside the logger.
- Copied secrets are cleared from the clipboard after 30 s (only if unchanged). Sensitive screens block screenshots/recording.
