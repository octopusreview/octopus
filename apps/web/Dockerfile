# check=skip=SecretsUsedInArgOrEnv
FROM oven/bun:1-alpine AS base

# --- deps ---
FROM base AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json ./apps/web/
# apps/cli is a workspace recorded in bun.lock; without its manifest the
# in-container workspace set differs from the lockfile and `bun install
# --frozen-lockfile` fails ("lockfile had changes"). The web image doesn't run
# the CLI, but the manifest must be present for the frozen install to validate.
COPY apps/cli/package.json ./apps/cli/
COPY packages/db/package.json ./packages/db/
COPY packages/forgejo-connector/package.json ./packages/forgejo-connector/
COPY packages/package-analyzer/package.json ./packages/package-analyzer/
COPY tools/tsconfig/package.json ./tools/tsconfig/
COPY tools/eslint-config/package.json ./tools/eslint-config/
RUN bun install --frozen-lockfile

# --- build ---
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=deps /app/packages/package-analyzer/node_modules ./packages/package-analyzer/node_modules
COPY tools ./tools
COPY packages/db ./packages/db
COPY packages/forgejo-connector ./packages/forgejo-connector
COPY packages/package-analyzer ./packages/package-analyzer
COPY apps/web ./apps/web
COPY package.json bun.lock turbo.json CHANGELOG.md ./
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"
ENV BETTER_AUTH_SECRET="build-time-dummy-secret"
ENV BETTER_AUTH_URL="http://localhost:3000"
RUN touch .env
RUN cd packages/db && bun run db:generate
ARG NEXT_PUBLIC_BUILD_ID
ARG NEXT_PUBLIC_GITHUB_APP_SLUG
ARG NEXT_PUBLIC_PUBBY_KEY
ARG NEXT_PUBLIC_APP_VERSION
ARG NEXT_PUBLIC_OCTOPUS_SELF_HOSTED
# Client Sentry DSN — public, baked in only when passed (hosted build). Empty on
# the self-host image, which leaves client Sentry disabled.
ARG NEXT_PUBLIC_SENTRY_DSN
ENV NEXT_PUBLIC_BUILD_ID=${NEXT_PUBLIC_BUILD_ID}
ENV NEXT_PUBLIC_GITHUB_APP_SLUG=${NEXT_PUBLIC_GITHUB_APP_SLUG}
ENV NEXT_PUBLIC_PUBBY_KEY=${NEXT_PUBLIC_PUBBY_KEY}
ENV NEXT_PUBLIC_APP_VERSION=${NEXT_PUBLIC_APP_VERSION}
ENV NEXT_PUBLIC_OCTOPUS_SELF_HOSTED=${NEXT_PUBLIC_OCTOPUS_SELF_HOSTED}
ENV NEXT_PUBLIC_SENTRY_DSN=${NEXT_PUBLIC_SENTRY_DSN}
ENV NODE_OPTIONS="--max-old-space-size=4096"
# SENTRY_AUTH_TOKEN is mounted as a build secret (never baked into image layers)
# so withSentryConfig can upload source maps. Absent/empty → upload is skipped
# (self-host builds and any build before the CI secret is set).
RUN --mount=type=secret,id=sentry_auth_token \
    export SENTRY_AUTH_TOKEN="$(cat /run/secrets/sentry_auth_token 2>/dev/null || true)" && \
    cd apps/web && bun run build
RUN cd apps/web && bun build scripts/rc-acceptance.ts --target=node --outfile=/app/rc-acceptance.mjs
RUN cd apps/web && bun run scripts/build-sentry-smoke.ts /app/sentry-smoke.mjs

# --- runner ---
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache git && \
    addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/CHANGELOG.md ./CHANGELOG.md
COPY --from=builder --chown=nextjs:nodejs /app/rc-acceptance.mjs ./rc-acceptance.mjs
COPY --from=builder --chown=nextjs:nodejs /app/sentry-smoke.mjs ./apps/web/sentry-smoke.mjs

USER nextjs
EXPOSE 3000
ENV HOSTNAME=0.0.0.0
ENV NODE_OPTIONS="--max-old-space-size=4096"

# Container-level readiness for orchestrators / compose. Hits the same
# /api/health probe the Cloudflare LB monitors. Node 22 ships a global fetch, so
# no curl is needed in the alpine runner. start-period covers app boot.
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/web/server.js"]
