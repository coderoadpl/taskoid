# Self-host image (PRD US-022): one Node process serves the API and the built
# SPA from the same commit that runs on Vercel. The server TypeScript is
# compiled to JS with tsc in the build stage (tsconfig.docker.json) so the final
# image carries zero dev dependencies and no tsx runtime — only the compiled
# output plus the production dependency tree.

FROM node:24-bookworm@sha256:19cd848a0e073d34bd8cd5545a1b6b4d28489b3e3b607366621ced442bd5f6b4 AS builder
WORKDIR /build
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/domain/package.json packages/domain/
COPY packages/contract/package.json packages/contract/
COPY packages/client/package.json packages/client/
COPY packages/auth-client/package.json packages/auth-client/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp/package.json packages/mcp/
COPY server/package.json server/
COPY web/package.json web/
RUN corepack enable && corepack prepare --activate
RUN pnpm install --frozen-lockfile
COPY . .
ARG APP_COMMIT_SHA=unknown
# Server TS -> dist/server, SPA -> dist/web (both under the gitignored dist/).
# The final `touch` stamps the bundle as the newest artifact: the dist-freshness
# guard compares dist/web against the (compiled) contract/client sources by
# mtime and COPY preserves builder mtimes, so in a sealed per-commit image (where
# the bundle is always current) this keeps a false STALE BUNDLE warning off boot.
RUN pnpm exec tsc -p tsconfig.docker.json \
  && pnpm run build:web \
  && find dist/web -exec touch {} +

# Production dependency tree only — the honest --prod install. pnpm's strict
# layout exposes only DECLARED dependencies, so @opentelemetry/sdk-trace-base
# is a production dependency in its own right: under npm it resolved here only
# because hoisting flattened it out of @opentelemetry/sdk-trace-node.
# The filter keeps it to the server and the workspace packages it depends on
# (@taskoid/domain, @taskoid/contract, @taskoid/mcp, @taskoid/client); the SPA ships as built assets.
FROM node:24-bookworm@sha256:19cd848a0e073d34bd8cd5545a1b6b4d28489b3e3b607366621ced442bd5f6b4 AS prod-deps
WORKDIR /build
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/domain/package.json packages/domain/
COPY packages/contract/package.json packages/contract/
COPY packages/client/package.json packages/client/
COPY packages/auth-client/package.json packages/auth-client/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp/package.json packages/mcp/
COPY server/package.json server/
COPY web/package.json web/
RUN corepack enable && corepack prepare --activate
RUN pnpm install --frozen-lockfile --prod --filter "@taskoid/server..."

FROM node:24-bookworm-slim@sha256:235600a8101ab264e117b1768e925532262668dc9b581ef1dd7d96ced463b8e7 AS runtime
ARG APP_COMMIT_SHA=unknown
ENV NODE_ENV=production \
    APP_COMMIT_SHA=$APP_COMMIT_SHA \
    PORT=46317 \
    WEB_DIST_DIR=dist/web
WORKDIR /app

# Compiled JS mirrors the source layout, so the workspace links in each
# node_modules, the packages' "exports" (default condition -> ./src/*.js), the
# server's "imports" map (#core/* -> ./core/*, #adapters/* -> ./adapters/*) and
# version.ts's ../../package.json read all resolve exactly as they do from source.
COPY --from=prod-deps /build/ ./
COPY --from=builder /build/dist/server/ ./
COPY --from=builder /build/dist/web ./dist/web
COPY --from=builder /build/server/drizzle ./server/drizzle
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh && chown -R node:node /app

USER node
EXPOSE 46317

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||46317)+'/api/health/live').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
