FROM node:24-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 CHECKPOINT_DISABLE=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
FROM base AS build
COPY package*.json turbo.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/ws-server/package.json apps/ws-server/
COPY apps/executor/package.json apps/executor/
COPY apps/ws-server/prisma apps/ws-server/prisma
RUN npm ci --no-audit --no-fund && npm run generate -w @peer/ws-server
COPY packages packages
COPY apps apps
RUN npm run typecheck && npm run lint && npm test && npm run build
FROM build AS pruned
RUN npm prune --omit=dev --no-audit --no-fund --workspace=@peer/shared --workspace=@peer/ws-server --workspace=@peer/executor
FROM base AS services
ENV NODE_ENV=production
COPY --from=pruned /app/node_modules node_modules
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/shared/package.json packages/shared/
COPY --from=build /app/apps/ws-server/prisma apps/ws-server/prisma
COPY --from=build /app/apps/ws-server/dist apps/ws-server/dist
COPY --from=build /app/apps/ws-server/package.json apps/ws-server/
COPY --from=build /app/apps/executor/package.json apps/executor/
COPY --from=build /app/apps/executor/dist apps/executor/dist
COPY tests tests
USER node
CMD ["node","apps/ws-server/dist/main.js"]
FROM base AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static apps/web/.next/static
USER node
CMD ["node","apps/web/server.js"]
