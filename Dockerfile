# syntax=docker/dockerfile:1
# Multi-stage build: deps are cached, the runtime image carries prod deps only.

FROM node:22 AS base
WORKDIR /usr/src/app
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

# ── deps: only rebuilds when the lockfile changes; store is cache-mounted ──
FROM base AS deps
COPY package.json pnpm-lock.yaml .npmrc* ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm fetch
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --offline

# ── build: prisma client, compiled API ──
FROM deps AS build
COPY . .
RUN pnpm prisma generate \
  && pnpm run build

# ── runtime: derived FROM deps so the store is fully populated; ──
# ── then swap node_modules for prod-only dependencies ──
FROM deps AS runner
ENV NODE_ENV=production
RUN rm -rf node_modules
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --offline --prod

COPY --from=build /usr/src/app/dist ./dist
COPY --from=build /usr/src/app/prisma ./prisma
COPY --from=build /usr/src/app/prisma.config.ts ./prisma.config.ts

RUN mkdir -p uploads
EXPOSE 3000

# db push (additive schema sync), idempotent seed, then start
CMD ["sh", "-c", "pnpm prisma db push && node dist/prisma/seed.js && node dist/src/main"]
