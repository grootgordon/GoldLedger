FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
ENV CHECKPOINT_DISABLE=1
WORKDIR /app
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates openssl && \
    rm -r /var/lib/apt/lists/*
COPY package.json package-lock.json ./

FROM base AS build
RUN npm ci --no-fund --no-audit && npm cache clean --force
COPY . .
RUN npm run build && npm run build:server && node -e "require('sharp')"

FROM build AS tools
USER node
ENV HOME=/tmp
ENTRYPOINT ["node","dist/server/ops/manage.mjs"]
CMD ["check"]

FROM build AS copy-libs
RUN node scripts/runtime-modules.mjs

FROM postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8 AS archive
WORKDIR /app
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=copy-libs /app/dist/backup-deps/node_modules ./node_modules
COPY --from=build /app/dist/server/db/history.js /app/dist/server/db/verify.js /app/dist/server/db/reconcile.js /app/dist/server/db/workflow-audit.js ./dist/server/db/
COPY --from=build /app/dist/server/db/access.mjs /app/dist/server/db/protocol.mjs /app/dist/server/db/workflow.mjs /app/dist/server/db/business.mjs /app/dist/server/db/totals.mjs /app/dist/server/db/trade.mjs ./dist/server/db/
COPY --from=build /app/dist/server/http/config.mjs ./dist/server/http/
COPY --from=build /app/dist/server/ops/pgcopy.mjs /app/dist/server/ops/archiver.mjs ./dist/server/ops/
COPY prisma/migrations ./prisma/migrations
COPY LICENSE ./
RUN node --input-type=module -e "await import('./dist/server/ops/archiver.mjs'); await import('./dist/server/db/workflow.mjs')" && pg_dump --version && pg_restore --version
USER 1000:1000
ENV HOME=/tmp
ENTRYPOINT ["node","dist/server/ops/pgcopy.mjs"]

FROM base AS service
COPY --from=copy-libs /app/dist/app-deps/node_modules ./node_modules
RUN node -e "require('sharp');require('@prisma/adapter-pg');require('@prisma/client/runtime/client')"
COPY LICENSE ./
COPY prisma/migrations ./prisma/migrations
COPY src/portable.mjs ./src/
COPY server/main.mjs server/operators.html ./server/
COPY --from=build /app/dist/server/db ./dist/server/db
COPY --from=build /app/dist/server/http ./dist/server/http
COPY --from=build /app/dist/server/generated ./dist/server/generated
COPY --from=build /app/dist/web/enterprise ./dist/web/enterprise
COPY --from=build /app/dist/web/touch.png ./dist/web/
COPY --from=build /app/dist/web/licenses ./dist/web/licenses
RUN node --no-strip-types --input-type=module -e "await import('./dist/server/http/start.mjs'); await import('./src/portable.mjs')"
ENV NODE_ENV=production HOME=/tmp
USER node
CMD ["node","--max-old-space-size=768","server/main.mjs","--production","--online","--prisma"]

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS ingress
RUN chown -R 10001:10001 /data /config
COPY deploy/Caddyfile deploy/routes.caddy /etc/caddy/
USER 10001:10001
