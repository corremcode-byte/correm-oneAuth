# Correm OneAuth — standing rules for every session

Source of truth: `docs/Correm_OneAuth_Technical_Research.md` (v2.0). Progress tracker: `docs/PHASES.md`.

## Rules (apply in every phase)

1. **Follow the research doc.** If you want to deviate from it, STOP and ask the user first.
2. **Additive-only changes.** Do not rewrite or delete working code unless the user asks. Extend it. If a refactor is truly needed, explain why and ask first.
3. **Every feature ships with tests**: unit + integration/e2e for APIs, component tests for UI. A feature is NOT done until its tests pass.
4. **After each task run lint, type-check and tests**, and paste the real results. Never claim "done" without running them.
5. **Test like a UAT tester.** For every screen/button/API cover: happy path, validation errors, empty state, loading state, permission denied, expired session, double-click/duplicate submit, network failure.
6. **Security**: never log secrets/tokens/passwords/OTPs; Argon2id for passwords; generic auth error messages (no user enumeration); rate limiting on every auth endpoint; input validation everywhere.
7. **Keep `.gitignore` and every `.env.example` updated** whenever a tool, generated folder, secret/credential file or env variable is added — in the same step.
8. **Update `docs/PHASES.md` at the end of each phase**: what was built, what was tested, known gaps.
9. **Small, meaningful git commits** using Conventional Commits (`feat:`, `fix:`, `chore:`, `test:`, `docs:` …) after each working step.
10. **Reply to the user in Hinglish.** Code, comments and commit messages stay in English.
11. **[U] (unverified) items** in the research doc must be verified (official docs/web) before code depends on them.

## Repo layout

| Path | What |
|---|---|
| `backend/` | NestJS 12 (ESM, Express 5 adapter), TypeScript 6 strict, Prisma 7 + PostgreSQL 16, Valkey (Redis protocol) + BullMQ, pino logs |
| `frontend/` | Superadmin web panel: React 19 + Vite + Tailwind CSS 4 + React Router |
| `mobile/` | Placeholder. Expo app arrives in Phase 2 |
| `docs/` | Research doc + `PHASES.md` |
| `docker-compose.yml` | Dev infra: PostgreSQL 16, Valkey, Mailpit (fake SMTP) |

## Local ports (shared dev machine — these were free; do not use defaults like 3000/5173/5432/6379)

| Service | Host port |
|---|---|
| Backend API | 4710 |
| Frontend (Vite dev / preview) | 5710 / 5711 |
| PostgreSQL (docker) | 5442 |
| Valkey (docker) | 6389 |
| Mailpit SMTP / inbox (docker) | 1125 / 8125 |

Change a port in `backend/.env(.example)`, `frontend/.env(.example)`, `frontend/vite.config.ts`, `frontend/playwright.config.ts` together.

## Technical notes (read before coding)

- **Backend is ESM.** Relative imports end in `.js`; use `import.meta.dirname`, not `__dirname`.
- **Tests use Vitest** (Nest 12's official runner; Jest API-compatible): `vi.fn()`, not `jest.fn()`. e2e tests use Supertest and live in `backend/test/`.
- **Env config is validated with zod at startup** (`backend/src/config/env.schema.ts`) and the app fails fast on a missing/invalid value. Add every new variable there AND in `backend/.env.example` with a comment.
- **Tests are isolated**: they use `TEST_DATABASE_URL` (DB `oneauth_test`) and `TEST_REDIS_URL` (separate logical DB). A guard refuses to run e2e tests against a database whose name does not end in `_test`.
- **Prisma 7**: datasource URL lives in `backend/prisma.config.ts`, not in `schema.prisma`; the client is generated into `backend/src/generated/prisma` (git-ignored) and connects through `@prisma/adapter-pg`. Partitioning/partial/functional indexes go into migration SQL (`prisma migrate dev --create-only`, then edit).
- **SQL-only DB objects** (hand-edited in `prisma/migrations/20261207100000_schema_v1`): `UNIQUE (lower(email))`, audit_logs partitioning (schema `audit_partitions`) and append-only triggers. Prisma cannot express them: review every new migration diff so it does not drop them. audit_logs cannot be TRUNCATEd/UPDATEd/DELETEd (tests use unique data instead).
- **Processes**: API `npm run dev` / `npm start`; background worker (emails + maintenance jobs) `npm run worker:dev` / `npm run worker`.
- **Logs**: pino with redaction of auth headers, cookies, passwords, tokens, OTPs, secrets. Never log request bodies of auth endpoints.
- **Windows dev machine (npm is slow here)**: run npm with `NODE_OPTIONS=--dns-result-order=ipv4first` (IPv6 DNS stalls) and `npm install --fetch-timeout=30000 --fetch-retries=5` (some tarball downloads hang; the default 5-minute timeout makes installs take 30+ min). Avoid `--prefer-offline` (stale cached metadata → `ETARGET`). Never run two `npm install` in the same folder at once. This machine is shared with other developers: never kill processes you did not start.
- Docker is NOT installed on the current dev machine (user's choice). DB/Redis-dependent checks (`npm run migrate`, backend `test:e2e`, `/health` = ok) must be run on a machine with Docker.
