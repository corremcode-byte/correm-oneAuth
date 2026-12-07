# Correm OneAuth — Phase Tracker

Source of truth: [Correm_OneAuth_Technical_Research.md](Correm_OneAuth_Technical_Research.md) (v2.0). Update this file at the end of every phase (CLAUDE.md rule 8).

| Phase | Name | Status |
|---|---|---|
| Setup | Project setup (monorepo, infra, tooling) | **Done — with Docker-dependent checks pending** (see below) |
| 0 | Technical spike (real devices) | Not started |
| 1 | Backend Core | **Built + unit-tested — DB/Redis-dependent checks pending** (see below) |
| 2 | Mobile App Foundation | Not started |
| 3 | Authenticator Core (TOTP/HOTP) | Not started |
| 4 | Push Approval | Not started |
| 5 | Backup, Recovery, Device Management | Not started |
| 6 | Web Admin + Superadmin | Not started |
| 7 | Security Hardening | Not started |
| 8 | Testing and Store Release | Not started |
| 9 | Future: Correm app integration | Future |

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

### PENDING — needs a machine with Docker (run from `backend/`)

1. `docker compose --env-file backend/.env up -d` (from the repo root)
2. `npm run migrate` (applies `20261207000000_init` + `20261207100000_schema_v1`)
3. `npm run seed` (run it twice: the second run must change nothing)
4. `npm run test:e2e` (currently fails fast with `Prisma P1001 … start the dev infrastructure first`, as designed)
5. `npm run dev` + `npm run worker:dev`, then the curl flow: login → OTP from Mailpit (http://localhost:8125) → verify-otp → POST /devices → refresh → /me → logout.

### Known gaps / decisions to confirm

- Device approval (Phase 4) is not built: a 2nd device gets 501. `max_devices` can only take effect once approval exists (tested with max_devices = 0).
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
