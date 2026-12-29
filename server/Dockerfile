# Local NestJS development image — not a production deployment.
FROM node:24.24.0-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
# Prisma postinstall needs a syntactically valid URL for client generation.
# This is a fixed local development placeholder, not a build secret.
RUN DIRECT_URL=postgresql://collabdocs_dev:local-only-password@postgres:5432/collabdocs_dev npm ci --no-audit --no-fund

COPY --chown=node:node . .
EXPOSE 3000
# Nest CLI defaults to a shell wrapper. In watch mode that wrapper can exit
# before the actual Nest process has finished draining, causing its replacement
# to race the old listener. Watch the real child directly and wait for its exit.
CMD ["./node_modules/.bin/nest", "start", "--watch", "--no-shell"]
