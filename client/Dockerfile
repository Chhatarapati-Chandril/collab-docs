# Local Angular development image — not a production deployment.
FROM node:24.24.0-bookworm-slim
WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --chown=node:node . .
EXPOSE 4200
CMD ["sh", "-c", "node docker/configure-client.mjs && exec npm start -- --configuration docker --host 0.0.0.0 --poll 1000 --proxy-config proxy.docker.conf.json"]
