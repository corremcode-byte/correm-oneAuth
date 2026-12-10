# Run Correm OneAuth locally

This guide covers the backend API, the web admin console and the dev helper that plays the superadmin's phone. The mobile app is covered in [mobile/README.md](../mobile/README.md).

Ports (shared dev machine, see CLAUDE.md):

| What | Port |
|---|---|
| API | 4710 |
| Admin console (Vite dev / preview) | 5710 / 5711 |
| PostgreSQL | 5442 |
| Valkey (Redis protocol) | 6389 |
| Mailpit SMTP / inbox | 1125 / 8125 |

## 1. Infrastructure

Use one of the two options:

- **With Docker:** run `docker compose --env-file backend/.env up -d` from the repo root. It starts PostgreSQL, Valkey and Mailpit.
- **Without Docker (this Windows machine):** run PostgreSQL 16 on 5442 and Memurai on 6389 from `C:\Users\dev6\oneauth-dev`. See PHASES.md, "Verification with real PostgreSQL".

## 2. Backend API

```powershell
cd backend
copy .env.example .env        # first time: fill in the secrets (see the comments in the file)
$env:NODE_OPTIONS='--dns-result-order=ipv4first'
npm install --fetch-timeout=30000 --fetch-retries=5
npm run migrate               # applies all migrations (Phase 6: admin_sessions)
npm run seed                  # security policy row + the first superadmin (SEED_SUPERADMIN_EMAIL / _PASSWORD)
npm run dev                   # API on http://localhost:4710 (Swagger: /docs)
```

Other backend commands:

- **Email worker (optional):** `npm run worker:dev` sends emails and runs maintenance jobs. With `EMAIL_PROVIDER=smtp` pointing at Mailpit, open http://localhost:8125 to read them.
- **Admin settings in `backend/.env`:**
  - `CORS_ORIGINS` must contain the console origin (`http://localhost:5710`). Every state-changing admin request is checked against it.
  - `ADMIN_COOKIE_SECURE=true` stays as it is for localhost. Browsers accept `Secure` cookies from `http://localhost`.

## 3. Admin console

```powershell
cd frontend
copy .env.example .env        # VITE_API_BASE_URL=http://localhost:4710
npm install --fetch-timeout=30000 --fetch-retries=5
npm run dev                   # http://localhost:5710
```

## 4. Sign in to the admin console yourself (step by step)

Admin sign-in is always **password + approval on a registered phone** (number matching, doc 4.6).

### A. Without a phone (development only)

The dev helper registers a software key as the superadmin's "phone". It answers requests over the real API, exactly like the app would (signed refresh, body-signed answer). It refuses to run unless `NODE_ENV=development`.

1. Make sure the API is running (step 2) and the seed superadmin exists (`npm run seed`).
2. Register the dev "phone" once:

   ```powershell
   cd backend
   npm run dev:approve -- enroll
   ```

   This writes `backend/.dev-device.json`, which holds the private key and refresh token. The file is git-ignored; never share it.
3. In the browser, open **http://localhost:5710**. You are sent to the sign-in page.
4. Enter the seed superadmin email and password from `backend/.env` and click **Continue to verification**.
5. The browser shows **"Approve on your phone"** with a big **2-digit number** and a 2-minute countdown.
6. In a terminal:

   ```powershell
   cd backend
   npm run dev:approve -- approve
   ```

   The terminal asks "Type the number shown in the browser:". Type the number and press Enter. You can also pass it directly: `npm run dev:approve -- approve --number 47`.
7. The browser moves to the **Security overview** dashboard within about 2 seconds. You are signed in.

**Sensitive actions:** disabling a user, changing policies, approving or rejecting a recovery, revoking a device and force sign-out all open **"Confirm on your phone"** with a new number. Run step 6 again with that number. One approval is valid for 5 minutes.

**Other dev helper commands:**

| Command | What it does |
|---|---|
| `npm run dev:approve -- list` | Shows the requests that are waiting. |
| `npm run dev:approve -- approve --deny` | Denies the request. The browser shows "Sign-in denied". |
| `npm run dev:approve -- approve --not-me` | "This wasn't me": the account is locked for 30 minutes and superadmins are alerted. |
| `npm run dev:approve -- remove` | Revokes the dev phone and deletes the state file. |

### B. With a real phone

1. Install a development build of the OneAuth app (see mobile/README.md).
2. Sign in on the phone with the superadmin account. The first phone registers with an email OTP.
3. In the browser, sign in with email and password.
4. Open the request on the phone (push, or the Approvals tab), type the number shown in the browser and approve with your fingerprint or face.

### No phone at hand: recovery code

On the approval screen, click **Use recovery code instead**:

1. Enter one of the recovery codes shown when the phone was registered.
2. A 6-digit code is emailed to you. The email worker and Mailpit must be running in dev.
3. Enter the code to sign in.

A recovery code works only once.

### Session rules

- **Idle timeout:** 15 minutes. A warning with **Stay signed in** appears 2 minutes before the end.
- **Absolute limit:** 12 hours.
- Both can be shortened in **Security policies**.
- **Sign out:** profile menu (top right) → **Sign out**, or Settings → **Sign out**.

## 5. Troubleshooting

| Message / code | Cause and fix |
|---|---|
| "Register the Correm OneAuth app on your phone first" (409 `APPROVAL_REQUIRED`) | The superadmin has no active phone. Run `npm run dev:approve -- enroll` (dev) or register the app. |
| "Too many attempts" (429 `TOO_MANY_ATTEMPTS`) | The account is locked: wrong passwords, or 3 denied requests within 15 minutes. Wait for the lock to end, or have another superadmin unlock you (Users → user → **Unlock**). |
| "Too many requests" (429 `RATE_LIMITED`) | Admin sign-in is limited to 5 per minute per IP + account and 20 per hour per account. Wait. |
| 403 `ORIGIN_NOT_ALLOWED` | The console origin is missing from `CORS_ORIGINS` in `backend/.env`. |
| Signed in but immediately sent back to sign-in | The cookie was blocked. Use `http://localhost:5710`, not `127.0.0.1` or a LAN IP. For a LAN IP, set `ADMIN_COOKIE_SECURE=false` (dev only) and add that origin to `CORS_ORIGINS`. |

## 6. Tests

| Where | Command | Needs |
|---|---|---|
| backend unit | `cd backend && npm test` | nothing |
| backend e2e | `cd backend && npm run test:e2e` | PostgreSQL + Valkey (`TEST_DATABASE_URL`, `TEST_REDIS_URL`) |
| frontend unit / component | `cd frontend && npm test` | nothing |
| frontend browser (backend mocked) | `cd frontend && npm run test:e2e` | Playwright Chromium (`npm run test:e2e:install`) |
| frontend browser, real backend | `cd frontend && npm run test:e2e:admin` | the API on :4710 (dev DB), `npm run dev:approve -- enroll` done once |

| mobile unit / component | `cd mobile && npm test -- --maxWorkers=2` | nothing |
| mobile web preview (UI only) | `cd mobile && npm run test:web` | Playwright Chromium, an exported web build (see mobile/README.md) |
| **system end-to-end** (API + worker + phones) | see section 7 | PostgreSQL, Valkey, the API, the worker and the mail sink |

`test:e2e:admin` signs in as the seed superadmin, so it changes the dev data:
- invites `e2e.*@example.com` users;
- adds a recovery request;
- changes a policy and restores it.

Before each run it also resets, in the dev store only, the admin-login rate-limit counters and the seed superadmin's lock. It writes screenshots to `docs/stitch-compare/`.

## 7. Without Docker: mail sink + system end-to-end test

On a machine without Docker there is no Mailpit. A tiny local SMTP sink replaces it: [scripts/dev-mail-sink.mjs](../scripts/dev-mail-sink.mjs). It listens on 127.0.0.1 only, stores every message as a `.eml` file in a folder and relays nothing. Its console shows counts only, never contents (the emails hold OTPs and invite tokens).

Each command below runs in its own terminal (PowerShell):

```powershell
# 1. Mail sink (instead of Mailpit)
node scripts/dev-mail-sink.mjs --port 1125 --dir C:\Users\dev6\oneauth-dev\mail

# 2. API, pointed at the sink. Process env wins over backend/.env, so the real SMTP password is not used.
cd backend
$env:EMAIL_PROVIDER='smtp'; $env:EMAIL_SMTP_HOST='127.0.0.1'; $env:EMAIL_SMTP_PORT='1125'
$env:EMAIL_SMTP_SECURE='false'; $env:EMAIL_SMTP_USER=''; $env:EMAIL_SMTP_PASSWORD=''
npm run dev

# 3. Worker (sends the emails), same overrides as step 2 in its own terminal
cd backend
# (set the same $env:EMAIL_* lines as in step 2)
npm run worker:dev

# 4. Once: register the dev "phone" of the seed superadmin
cd backend
npm run dev:approve -- enroll
```

Open an email: the newest `.eml` file in the mail folder (Notepad works; the body is quoted-printable).

**System end-to-end test.** It drives the real API like the phone app and the admin console would. It uses software device keys and reads OTPs from the mail sink only (never from Redis or the queue).

```powershell
cd mobile
$env:SYSTEM_E2E='1'
$env:SYSTEM_E2E_BASE='http://127.0.0.1:4710'
$env:MAIL_SINK_DIR='C:\Users\dev6\oneauth-dev\mail'
npx jest test/system/system.e2e.test.ts --runInBand
```

Flows covered: health → admin sign-in (approved via `dev:approve`) → invite + accept → phone A sign-in with email OTP + key registration → TOTP → phone B approved by A → a sign-in denied by A → encrypted backup on A, restore on B → assisted recovery (admin approves with re-auth) → new phone → "This wasn't me" → policy change with re-auth (restored after), audit CSV, sessions, admin logout → user logout.

It writes test users (`sys.*@example.com`) into the **dev** database. Without `SYSTEM_E2E=1` the file is skipped, so `npm test` stays offline.
