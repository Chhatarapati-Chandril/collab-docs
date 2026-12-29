<div align="center">

<img src="client/public/favicon.svg" width="72" height="90" alt="CollabDocs logo" />

# CollabDocs

### Write together. Stay in sync.

A collaborative document workspace with real-time rich-text editing, granular access control, live presence, and an integrated AI writing assistant.

[**Try CollabDocs →**](https://collab-docss.vercel.app/) · [Architecture](#architecture) · [Local development](#local-development) · [**Engineering handbook**](docs/engineering-handbook.md) · [Workspace UX research](docs/workspace-ux-research.md) · [Workspace design system](docs/workspace-design.md) · [Editor workspace](docs/editor-workspace-ux.md) · [Realtime lifecycle](docs/realtime-admission.md)

![Angular 22](https://img.shields.io/badge/Angular-22-DD0031?logo=angular&logoColor=white) ![NestJS 11](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white) ![Yjs](https://img.shields.io/badge/Yjs-CRDT-4A90D9) ![License: proprietary](https://img.shields.io/badge/license-proprietary-lightgrey)

[![Latest main CI run](https://github.com/Chhatarapati-Chandril/collab-docs/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Chhatarapati-Chandril/collab-docs/actions/workflows/ci.yml?query=branch%3Amain)
[![Latest production monitor run](https://github.com/Chhatarapati-Chandril/collab-docs/actions/workflows/backend-health.yml/badge.svg?branch=main)](https://github.com/Chhatarapati-Chandril/collab-docs/actions/workflows/backend-health.yml)

[Pull requests & checks](https://github.com/Chhatarapati-Chandril/collab-docs/pulls) · [CI runs & reports](https://github.com/Chhatarapati-Chandril/collab-docs/actions) · [Issue tracker](https://github.com/Chhatarapati-Chandril/collab-docs/issues) · [Deployment verification](docs/deployed-verification.md)

<sub>Badges describe workflow runs, not real-time uptime or deployed revisions. Capabilities describe repository code; see the handbook to verify what is deployed.</sub>

</div>

---

## Overview

CollabDocs explores the engineering behind a shared, interactive document editor: how concurrent edits converge, how collaborators see each other's changes, how access is enforced, and how document state survives beyond a live session.

Instead of sending entire documents on every keystroke or relying on last-write-wins, CollabDocs exchanges binary Yjs updates between clients and a Socket.IO gateway. PostgreSQL stores document metadata, permissions, and snapshots of the collaborative state.

## Capabilities

| Capability | What you can do |
| :--- | :--- |
| **Collaborative editing** | Edit rich text simultaneously with other authorized collaborators using Quill and Yjs. |
| **Live presence** | See collaborators, cursor positions, and optional anonymous display identities. |
| **Sharing and permissions** | Grant access to registered users by email, configure link access, or approve and deny access requests. |
| **Document management** | Search and sort documents; create, rename, duplicate, or delete from responsive grid/list views. |
| **Writing workspace** | Switch local paper/wide views, navigate the outline, use responsive formatting controls and preserve collaborative undo/redo. [Native A4 print preview](docs/print-preview.md) is read-only and independent of the existing PDF export; the live editor remains continuous. |
| **AI writing assistance** | Generate, summarize, rewrite, translate, or discuss document text with Gemini, including streamed responses. |
| **Document covers** | Choose built-in templates or upload custom covers through Cloudinary. |
| **Identity and notifications** | Sign in with Google, maintain sessions with JWTs, and recover missed in-app access notifications after reconnect. |
| **Guest writing studio** | Try the [guest studio](docs/login-playground.md) without signing in: edit two manuscript drafts, merge their independent Yjs updates, and continue writing in the same editable notebook. Local replicas remain in browser memory; guest text is never persisted or sent to the live collaboration service. |

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser · Angular 22"]
        UI["Workspace / Quill editor"]
        CRDT["Yjs document + awareness"]
        UI <--> CRDT
    end
    subgraph Backend["Backend · NestJS 11"]
        REST["REST API /api/v1"]
        DOCS["Socket.IO /docs"]
        USERS["Socket.IO /user"]
        AUTH["Auth, sharing & permissions"]
        MEMORY["In-memory Yjs documents"]
        PRISMA["Prisma + pg adapter"]
        AI["AI module"]
        MEDIA["Cover image module"]
    end
    UI <-->|HTTPS / JSON| REST
    CRDT <-->|Binary updates / presence| DOCS
    UI <-->|Notifications| USERS
    REST --> AUTH
    AUTH --> USERS
    AUTH --> PRISMA
    AUTH -->|Access revocation| DOCS
    DOCS --> AUTH
    DOCS <--> MEMORY
    MEMORY -->|Periodic snapshots| PRISMA
    PRISMA <--> PG[("PostgreSQL")]
    REST --> AI --> GEMINI["Gemini API"]
    REST --> MEDIA --> CLOUD["Cloudinary"]
    UI <-->|Google Identity| GOOGLE["Google Sign-In"]
```

### Collaborative session lifecycle

1. A signed-in client connects to the `/docs` Socket.IO namespace with its access token and document ID.
2. The gateway authenticates the token and checks document access. Hydration pins the active Yjs instance while the socket remains outside the room; final permission verification precedes admission and initial state/session synchronization.
3. Quill binds to the local Yjs document. Each write is re-authorized; accepted updates are relayed to admitted peers. An acknowledgement confirms acceptance into active state, not a durable database save. An authorized reconnect resynchronizes and replays pending edits.
4. Yjs awareness carries ephemeral cursor/presence separately from persisted data. Notification sockets recover missed durable items through an authorized list refresh.
5. While a document is active, the backend checks every 15 seconds for unsaved edits. Checkpoints serialize per document; a final flush completes before eviction or graceful shutdown. An unchanged document does not write a snapshot.

### Permission model

| Role | Read | Edit content | Manage access / delete |
| :--- | :---: | :---: | :---: |
| `OWNER` | Yes | Yes | Yes |
| `EDITOR` | Yes | Yes | No |
| `VIEWER` | Yes | No | No |

The current document owner takes precedence, followed by a specific user grant and then the configured link-access role. Link access still requires authentication. Effective role changes refresh active sessions; explicit revocation disconnects affected document sockets. Temporary authorization lookup failure fails closed without being treated as permanent revocation.

### Persistence model

| Table | Responsibility |
| :--- | :--- |
| `users` | Google identity, display name, and profile metadata |
| `documents` | Owner, title, cover metadata, public access, and binary Yjs snapshot |
| `doc_permissions` | Unique per-document/per-user permission grants |
| `notifications` | Access requests, permission changes, and notification read state |
| `refresh_tokens` | Hashed refresh session tokens and expiry |

See the [Prisma schema](server/prisma/schema.prisma) and [database migrations](server/prisma/migrations/) for the source of truth.

> **Operational scope:** Active documents and socket rooms currently live in the backend process. The design does not claim multi-instance coordination, offline durability across browser reloads, or zero-loss failover. A crash can lose updates not yet snapshotted. Additional coordination and durability work is required before horizontal scaling.

## Technology stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | Angular 22, Angular Material, TypeScript, SCSS, RxJS |
| Editor and synchronization | Quill 2, ngx-quill, y-quill, Yjs, y-protocols, Socket.IO 4 |
| Backend | NestJS 11, REST, Socket.IO gateways, class-validator, JWT, Swagger |
| Persistence | PostgreSQL, Prisma 7, node-postgres |
| External services | Google Identity, Gemini API, Cloudinary |
| Tooling | npm, Angular CLI, ESLint, Prettier, Husky, Jest, Vitest |
| Hosting | Vercel (client), Render (server), hosted PostgreSQL |

## Local development

Use an isolated development database and OAuth client. Do not point a local installation at the production database.

### Prerequisites

- Node.js **24.15 or newer in the 24.x line** (compatible with both applications’ current dependency engines), npm, and Git.
- A PostgreSQL database, local or hosted.
- A Google OAuth web client ID. Register `http://localhost:4200` as an authorized JavaScript origin.
- Optional: Gemini API credentials for the AI workspace and Cloudinary credentials for custom cover uploads.

### 1. Clone the repository

```bash
git clone https://github.com/Chhatarapati-Chandril/collab-docs.git
cd collab-docs
npm ci
```

### 2. Configure and start the backend

Create `server/.env` **before** installing server dependencies: Prisma's postinstall generation reads `DIRECT_URL`.

```dotenv
NODE_ENV=development
PORT=3000
CLIENT_URL=http://localhost:4200

# Example local connection strings; replace with your own development database.
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/collabdocs
DIRECT_URL=postgresql://USER:PASSWORD@localhost:5432/collabdocs

GOOGLE_CLIENT_ID=YOUR_WEB_CLIENT_ID
JWT_ACCESS_SECRET=REPLACE_WITH_RANDOM_ACCESS_SECRET
JWT_REFRESH_SECRET=REPLACE_WITH_DIFFERENT_RANDOM_REFRESH_SECRET
JWT_ACCESS_EXPIRES_IN_MINUTES=15
JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS=7
SALT_ROUNDS=12

# Optional integrations:
# GEMINI_API_KEY=YOUR_GEMINI_API_KEY
# GEMINI_MODEL=YOUR_SUPPORTED_MODEL
# CLOUDINARY_CLOUD_NAME=YOUR_CLOUD_NAME
# CLOUDINARY_API_KEY=YOUR_CLOUDINARY_KEY
# CLOUDINARY_API_SECRET=YOUR_CLOUDINARY_SECRET
# LOG_LEVEL=debug
```

| Setting | Purpose |
| :--- | :--- |
| `DATABASE_URL` | Application runtime connection; a provider’s pooled URL may be used. |
| `DIRECT_URL` | Direct PostgreSQL connection for Prisma CLI and migrations. |
| `GOOGLE_CLIENT_ID` | Must match the web client ID used by the frontend. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Independent random signing secrets; generate each with `openssl rand -hex 32`. |
| `JWT_ACCESS_EXPIRES_IN_MINUTES`, `JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS`, `SALT_ROUNDS` | Required token lifetime and hashing configuration. Values shown above are examples. |
| `NODE_ENV`, `PORT`, `CLIENT_URL`, `LOG_LEVEL` | Runtime mode, listening port, allowed frontend origin, and logging. |
| `GEMINI_*`, `CLOUDINARY_*` | Optional feature credentials and model override; keep all API secrets server-side. |

Use the provider’s recommended TLS settings for hosted PostgreSQL. Never commit `.env` files or real credentials.

Then run:

```bash
cd server
npm ci
npx prisma migrate deploy
npm run start:dev
```

`migrate deploy` applies the checked-in migrations to your development database. Use `npx prisma migrate dev` only for creating new migrations against an isolated development setup.

### 3. Configure and start the frontend

In a second terminal, open [`client/src/environments/environment.development.ts`](client/src/environments/environment.development.ts) and set `GOOGLE_CLIENT_ID` to the matching OAuth web client ID. Keep `apiUrl` as `/api/v1` (proxied by the Angular development server) and `socketUrl` as `http://localhost:3000` unless you changed the backend port.

```bash
cd collab-docs/client
npm ci
npm start
```

| Local endpoint | URL |
| :--- | :--- |
| Web application | `http://localhost:4200` |
| REST API base | `http://localhost:3000/api/v1` |
| Swagger (non-production only) | `http://localhost:3000/api/docs` |
| Process liveness (no database query) | `http://localhost:3000/api/v1/health/live` (legacy alias: `/api/v1/health`) |
| Database-aware readiness (on demand only) | `http://localhost:3000/api/v1/health/ready` |

## API and WebSocket interfaces

REST routes are prefixed with `/api/v1`. For request and response schemas, use local Swagger documentation.

| Domain | Representative routes |
| :--- | :--- |
| Authentication | `POST /auth/google`, `POST /auth/refresh`, `POST /auth/logout` |
| Users | `GET /users/me`, `PATCH /users/me`, `GET /users/search` |
| Documents | `GET /docs`, `POST /docs`, `GET /docs/:id`, `PATCH /docs/:id`, `DELETE /docs/:id`, `POST /docs/:id/copy` |
| Sharing | `POST /share/email`, `POST /share/request-access`, `PATCH /share/resolve-request/:notificationId` |
| Notifications | `GET /notifications`, `PATCH /notifications/:id/read` |
| AI | `POST /ai/action`, `POST /ai/chat`, `POST /ai/action/stream`, `POST /ai/chat/stream` |
| Health | `GET/HEAD /health`, `/health/live` (process only); `GET/HEAD /health/ready` (database readiness, on demand) |

| Socket.IO namespace | Purpose | Event examples |
| :--- | :--- | :--- |
| `/docs` | Document room, collaborative state, and access lifecycle | `sync`, `session`, `update`, `awareness-update`, `access-revoked`, `document-deleted` |
| `/user` | User-specific notifications | `notification` |

## Repository layout

```text
collab-docs/
├── client/                    # Angular application
│   ├── public/                # Static assets and cover templates
│   └── src/app/
│       ├── core/               # API services, auth, guards, interceptors
│       ├── layout/             # Application shell
│       ├── pages/              # Workspace, editor, AI, login and profile
│       └── shared/             # Reusable UI, presence and sharing components
├── server/                    # NestJS application
│   ├── prisma/                # Schema and versioned migrations
│   └── src/                   # Feature modules and cross-cutting services
│       ├── auth/              # Google sign-in and token lifecycle
│       ├── collab/            # Socket gateway and Yjs lifecycle
│       ├── docs/              # Document management
│       ├── share/             # Grants and access requests
│       ├── notifications/     # Stored and live notifications
│       ├── ai/                 # Gemini integration
│       ├── cloudinary/         # Cover image integration
│       └── common/             # Shared validation, logging and utilities
├── wiki/                      # Additional architecture material
├── docs/                      # Engineering, CI, browser and deployed-verification guides
├── scripts/ci/                # Reproducible report gates and coverage baseline
├── .github/workflows/         # CI pipeline and production health monitoring
└── LICENSE
```

## Quality checks and testing

Install dependencies for the root, server and client first. Run the following commands from the repository root:

```bash
npm run lint                        # Server + client lint
npm run build --prefix server       # Compile NestJS
npm run build --prefix client       # Production Angular build
```

| Suite | Coverage | Run from repository root |
| :--- | :--- | :--- |
| Backend unit tests | Authentication, permission rules, error redaction, hashing and AI prompt contracts | `npm test --prefix server -- --runInBand` |
| Angular component tests | Angular components and services: auth, dashboard, editor, sharing, notifications, recovery and AI | `npm test --prefix client -- --watch=false` |
| PostgreSQL integration | Auth, token rotation/logout, document CRUD and roles, sharing, access requests, notifications, real Socket.IO/Yjs traffic and snapshot persistence | See the [isolated database setup](server/test/README.md). |
| Browser E2E | Actual Chromium: protected route, editor persistence, concurrent editing/reconnect and permissions, desktop/touch layout, AI, print and local demo | See the [Chromium guide](docs/browser-e2e.md). |

The [Build and test workflow](.github/workflows/ci.yml) validates backend and frontend in parallel, then runs genuine PostgreSQL integration and Chromium browser tests against the validated backend build. The final **Quality gate** requires every functional stage to pass and provides a consolidated engineering dashboard with tested revision, verified test counts, actual/floor coverage and artifact links. No production credentials are required. See [CI pipeline, coverage baselines and troubleshooting](docs/ci.md) for the complete graph and exact commands. Inspect the reports attached to your specific Actions run for measured coverage; no aggregate coverage percentage is claimed. Do not use the root `npm test` placeholder as test evidence.

For deliberate maintenance, the frontend automatically displays a branded overlay from the backend's explicit process-only maintenance header and resumes when the normal boot is confirmed. See the [maintenance fence guide](server/MIGRATION-FENCE.md#branded-frontend-maintenance-page) for the operator-controlled flag and restart procedure; the frontend does not toggle the backend.

The separate [Production Health Monitor](.github/workflows/backend-health.yml) is a scheduled process-liveness probe; it does not query PostgreSQL. Use `/api/v1/health/ready` for on-demand database verification, not frequent host probes. Existing monitors using `/api/v1/health` remain HTTP-compatible but now check process liveness only, with no database checks field. Any consumer requiring `checks.database` must explicitly migrate to `/api/v1/health/ready`. Husky runs formatting and linting on commits.

### Manual smoke test

When running an isolated environment, use distinct test Google accounts:

1. Create a document and grant the second account `EDITOR` access.
2. Open it in two sessions, type and format text in both, and verify convergence and presence.
3. Grant `VIEWER` access to a separate account and confirm editing is blocked.
4. Revoke access, verify the live session disconnects, and confirm reopening is denied (with link access disabled).
5. Allow a snapshot to persist, reopen the document, and verify its content.
6. Exercise notification, PDF export, AI, and cover upload flows where credentials are configured.

## Deployment and security

| Service | Configuration |
| :--- | :--- |
| Frontend · Vercel | Root directory `client`, Angular production build, SPA rewrites in [vercel.json](client/vercel.json). Set API and socket origins in the production environment file. |
| Backend · Render | Root directory `server`, `npm ci` and `npm run build`, then `npm run start:prod`. Set production environment variables securely and apply reviewed Prisma migrations before starting a release. |
| PostgreSQL | Separate runtime and migration credentials where possible; use supported TLS settings, and back up data before schema changes. |

Authentication uses a Google identity token validated on the server, short-lived JWT access tokens, and rotated refresh tokens stored as hashes. The refresh cookie is `HttpOnly`, and production sets `Secure`. The application also has DTO validation, CORS origin configuration, REST throttling, and server-side document access checks.

For production configuration, use HTTPS, register the frontend origin with Google, set `NODE_ENV=production`, and keep frontend and backend URLs consistent. Cross-site refresh cookies depend on browser policy. Avoid writing document content, access/refresh tokens, and provider keys to logs. Use only non-sensitive content when invoking external AI services; requests can include document context and prompts sent to Gemini.

## License

Copyright © 2026 **Chhatarapati Chandril**. All rights reserved.

CollabDocs is publicly viewable for personal learning and educational reference under the [Chhatarapati Chandril Proprietary Project License (CCPPL)](LICENSE). It is not an open-source license; reuse, modification, redistribution, and commercial use require prior written permission from the copyright holder.

Built by [Chhatarapati Chandril](https://github.com/Chhatarapati-Chandril).
