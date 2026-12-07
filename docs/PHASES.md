# Correm OneAuth — Phase Tracker

Source of truth: [Correm_OneAuth_Technical_Research.md](Correm_OneAuth_Technical_Research.md) (v2.0). Update this file at the end of every phase (CLAUDE.md rule 8).

| Phase | Name | Status |
|---|---|---|
| Setup | Project setup (monorepo, infra, tooling) | **Done — with Docker-dependent checks pending** (see below) |
| 0 | Technical spike (real devices) | Not started |
| 1 | Backend Core | Not started |
| 2 | Mobile App Foundation | Not started |
| 3 | Authenticator Core (TOTP/HOTP) | Not started |
| 4 | Push Approval | Not started |
| 5 | Backup, Recovery, Device Management | Not started |
| 6 | Web Admin + Superadmin | Not started |
| 7 | Security Hardening | Not started |
| 8 | Testing and Store Release | Not started |
| 9 | Future: Correm app integration | Future |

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
