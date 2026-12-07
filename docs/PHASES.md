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

See "Verification results" below (filled in with real command output at the end of the phase).

### Known gaps / follow-ups

- Docker is not installed on the current dev machine (user decision). Not yet verified here: `docker compose up` health, `npm run migrate`, `npm run seed`, backend `test:e2e`, `/health` returning 200.
- Rate-limit counters are in memory; Phase 1 moves them to Valkey (custom `ThrottlerStorage`; the community Redis storage package does not support NestJS 12 yet) and adds strict per-route limits on auth endpoints.
- `KEK_SOURCE` supports only `env`; secret-manager source is a later phase.
- No CI pipeline yet.
