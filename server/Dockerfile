# AntiDetect Browser sync server — Node 24 built-ins only, zero npm dependencies,
# so there is no install step and nothing to audit in node_modules.
FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/app/data

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY scripts ./scripts

# Data dir owned by the unprivileged node user (uid 1000). The named
# volume in docker-compose.yml inherits this ownership on first use.
RUN mkdir -p /app/data/blobs /backups \
    && chown -R node:node /app /backups

USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/api/health || exit 1

CMD ["node", "src/server.js"]
