# Local development with Docker Compose

This is a **development-only** stack: Angular dev server, NestJS watch mode and
PostgreSQL 17.12, with a separate one-shot Prisma migration service. It does not
change the Render/Vercel deployment or use Neon/Supabase. The two Node images
use Node 24.24.0 and the existing npm lockfiles; no architecture is forced
(Apple Silicon uses native ARM64 images). Docker Desktop with Compose v2
installed and running is sufficient; no host Node or PostgreSQL installation is
needed for the full stack.

## Full stack

From the repository root:

```sh
docker compose version
docker compose up --build
```

The first run downloads images and installs dependencies. Postgres gets a
named volume, then `migrate` applies the checked-in Prisma migrations and exits
successfully. Only then does Nest start; Angular waits for backend liveness.
A completed `migrate` container with exit 0 is expected, not a failure.

| Local service | URL |
| --- | --- |
| Angular app | http://localhost:4200 |
| Nest REST API | http://localhost:3000/api/v1 |
| Swagger (dev only) | http://localhost:3000/api/docs |
| Process liveness | http://localhost:3000/api/v1/health/live |
| DB readiness, on demand | http://localhost:3000/api/v1/health/ready |
| Local PostgreSQL | 127.0.0.1:5432 |

All published ports bind only to host loopback. Use **localhost** for the web
app: sockets connect to localhost:3000 and the API proxy uses the Compose
service name internally. The app and migration service always use
`postgres:5432/collabdocs_dev`, regardless of host `DATABASE_URL` or
`DIRECT_URL`. Host `server/.env` is neither copied into images nor mounted.
Host `node_modules` is never used inside the Linux containers.

Defaults intentionally use local-only database/JWT credentials and no external
OAuth, Gemini or Cloudinary configuration. The real login screen explains that
Google sign-in is unconfigured; it does not load the Google SDK, invent an
identity or bypass auth. The existing UI may fetch public Google Fonts for
presentation. Never expose this development stack to the internet or reuse
these database/token credentials in a hosted deployment.

## Optional OAuth and provider settings

To enable real local sign-in, use a **separate development OAuth web client**
with `http://localhost:4200` registered as an authorized JavaScript origin.
Use the same public Google client ID on both sides. No Google client secret
belongs in the browser.

```sh
cp .env.docker.example .env.docker
# Edit .env.docker with your local OAuth web client ID and optional credentials.
docker compose --env-file .env.docker up --build
```

The optional file is gitignored. The explicit `--env-file` flag loads its
overrides; without that flag the ordinary command uses safe defaults. Only the
public client ID is injected into Angular's **Docker-specific** environment.
Gemini/Cloudinary keys, if provided, stay in the backend container environment,
not images, arguments or the client bundle. Optional provider credentials are
not required to start the stack. Treat the local env file as private; do not
print or share the expanded Compose configuration with secrets. For a local
JWT override generate each independent key with `openssl rand -hex 32`.

## Daily commands

```sh
docker compose ps -a
docker compose logs -f backend frontend
docker compose exec backend ./node_modules/.bin/prisma migrate status
docker compose stop
docker compose start
docker compose down
```

Use the same explicit `--env-file .env.docker` option when using optional
overrides. `stop` stops existing containers, `down` removes containers and
the project network but keeps the named database volume. The next
`docker compose up --build` runs migrations idempotently and retains local data.

**Destructive reset:** `docker compose down -v` deletes the local Compose
PostgreSQL volume and all its development data. Never use that command merely
to stop the app.

Angular observes edits in `client/src/app` and `client/public`; Nest observes
`server/src`. Those directories are read-only source mounts inside the
containers (edit on the host as usual). Polling handles Docker Desktop file
events; Nest uses `--no-shell` to watch the actual Node child and wait for its
graceful shutdown before restarting (rather than racing a shell wrapper). No
host dependency directories enter the containers. Changes to
package manifests/lockfiles, Prisma schema/migrations, top-level Angular
configuration or assets outside those mounts require rebuilding:

```sh
docker compose up --build
```

Both Node heaps are capped for ordinary development, with two Angular build
workers. On an 8 GB Mac, if Docker Desktop plus browser/editor feels heavy,
use the database-only mode below instead. Close unused containers.

## Database-only (native npm)

Start just PostgreSQL, especially for lighter development on an 8 GB Mac:

```sh
docker compose down       # stop the full stack first; retains the volume
docker compose up -d postgres
docker compose ps
```

The app containers and migration service do not run. For native Node use
Node 24.x (24.24.0 matches CI). If your existing checkout has a hosted
`server/.env`, do not use or overwrite it. Use a fresh local checkout or
worktree with no existing server env file, then use these explicit local
settings. For example, from the repository root:

```sh
git worktree add --detach ../collabdocs-local-dev HEAD
cd ../collabdocs-local-dev
test ! -e server/.env
```

The same Compose project name and named volume are used. Postgres remains
available from the native host at the published loopback port. In that clean
worktree, shell variables for a local backend session:

```sh
export DATABASE_URL=postgresql://collabdocs_dev:local-only-password@127.0.0.1:5432/collabdocs_dev
export DIRECT_URL="$DATABASE_URL"
export NODE_ENV=development PORT=3000 CLIENT_URL=http://localhost:4200
export COLLABDOCS_MIGRATION_FENCE=false
export GOOGLE_CLIENT_ID=disabled-local-no-signin
export JWT_ACCESS_SECRET=collabdocs-local-only-access-signing-key
export JWT_REFRESH_SECRET=collabdocs-local-only-refresh-signing-key
export JWT_ACCESS_EXPIRES_IN_MINUTES=15 JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS=7 SALT_ROUNDS=12
export GEMINI_API_KEY='' GEMINI_MODEL='' CLOUDINARY_CLOUD_NAME='' CLOUDINARY_API_KEY='' CLOUDINARY_API_SECRET=''
cd server
npm ci
npx --no-install prisma migrate deploy
npm run start:dev
```

In another terminal inside that same clean worktree, edit
`client/src/environments/environment.development.ts` to set
`GOOGLE_CLIENT_ID: ''` for explicitly disabled sign-in, or use the same
legitimate local development OAuth client ID in both frontend and backend.
Then:

```sh
cd client
npm ci
npm start
```

Do not run both native apps and their Compose counterparts simultaneously
(they use the same loopback ports). If port 5432 is already in use, set
`DOCKER_POSTGRES_PORT=15432` in `.env.docker`, use
`docker compose --env-file .env.docker up -d postgres`, and change both native
database URLs to port 15432. The container-to-container DB port stays 5432.

## Verification and limitations

The separate [Docker smoke workflow](../.github/workflows/docker-compose.yml)
runs on relevant pull requests or manual dispatch. It builds and starts the
actual images, proves database-only host access and migration completion,
checks the HTTP/Angular proxy and real browser login UI without OAuth, confirms
both source directory edits reload, tests volume survival after `down`, and
verifies that a synthetic poisoned host `server/.env` cannot enter the image
or override either database URL. It uses disposable local fixtures and does not
alter the strict product CI gate. Local OAuth/provider credentials and actual
Apple Silicon/Docker Desktop behavior remain user-side verification; no
production services or data are involved.
