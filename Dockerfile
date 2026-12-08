# syntax=docker/dockerfile:1
# Multi-stage build: deps are cached, and the runtime image is built from a
# clean production-dependency stage so no build-only packages are shipped.

FROM node:22.23.5-alpine3.25 AS base
WORKDIR /usr/src/app
# openssl is needed by Prisma's schema/CLI engine on Alpine (musl).
RUN apk add --no-cache openssl \
 && corepack enable \
 && corepack prepare pnpm@10.33.0 --activate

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

# ── production deps in a clean stage ──
# Do NOT derive the runner from `deps`: deleting node_modules in a later layer
# does not shrink the image, the dev tree would stay in a lower layer.
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml .npmrc* ./

# The Prisma CLI is a dev tool, but better-auth declares it as an optional
# peer, so pnpm pulls it back in even with --prod. Remove it from the manifest
# used for this stage and re-resolve; the runtime app never imports the CLI.
RUN node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));delete p.devDependencies.prisma;fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n')"

RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --lockfile-only --config.auto-install-peers=false
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm fetch --prod
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --offline --prod --ignore-scripts --config.auto-install-peers=false

# ── runtime: production deps + compiled output only ──
FROM node:22.23.5-alpine3.25 AS runner
WORKDIR /usr/src/app
ENV NODE_ENV=production

RUN addgroup -S app && adduser -S app -G app \
 && mkdir -p uploads \
 && chown -R app:app /usr/src/app

COPY --from=prod-deps --chown=app:app /usr/src/app/node_modules ./node_modules
COPY --from=build --chown=app:app /usr/src/app/dist ./dist

USER app
EXPOSE 3000

# Schema sync and seeding run in the one-shot `migrate` compose service.
CMD ["node", "dist/src/main"]
