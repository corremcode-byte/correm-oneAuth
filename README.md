# Correm OneAuth

Mobile authenticator (Android + iOS) + backend API + superadmin web panel.
Design and decisions: [docs/Correm_OneAuth_Technical_Research.md](docs/Correm_OneAuth_Technical_Research.md) · Progress: [docs/PHASES.md](docs/PHASES.md) · Rules for contributors/agents: [CLAUDE.md](CLAUDE.md)

| Folder | What |
|---|---|
| `backend/` | NestJS 12 API (TypeScript, Prisma 7 + PostgreSQL 16, Valkey + BullMQ) |
| `frontend/` | Superadmin web panel (React 19, Vite, Tailwind CSS 4) |
| `mobile/` | Expo app (Phase 2) |
| `docker-compose.yml` | Local PostgreSQL 16, Valkey, Mailpit (fake SMTP) |

## Prerequisites

- Node.js 24 LTS (`node -v` ≥ 24.11)
- Docker Desktop (Windows 10/11) or Docker Engine — only needed for the database, Redis and mail
- Git

## Environment files

Each app has its own env file. There is no root `.env`.

| File | Template | Notes |
|---|---|---|
| `backend/.env` | `backend/.env.example` | Also holds the Docker Compose section (DB/Valkey passwords) |
| `frontend/.env` | `frontend/.env.example` | Public values only (bundled into JS) |

Generate a secret: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

## Start everything on Windows (PowerShell, from the repo root)

```powershell
# 1. Infrastructure (PostgreSQL + Valkey + Mailpit)
docker compose --env-file backend/.env up -d
docker compose --env-file backend/.env ps        # wait until all are "healthy"

# 2. Backend (terminal 1)
cd backend
npm install
npm run migrate                                  # apply DB migrations
npm run seed
npm run dev                                      # http://localhost:4710/health

# 3. Frontend (terminal 2)
cd frontend
npm install
npm run dev                                      # http://localhost:5710
```

Mailpit inbox: http://localhost:8125

## Checks

```powershell
# backend
cd backend; npm run lint; npm run typecheck; npm test; npm run test:e2e   # e2e needs Docker infra
# frontend
cd frontend; npm run lint; npm run typecheck; npm test
npm run test:e2e:install   # once: downloads Chromium for Playwright
npm run test:e2e
```
