# syntax=docker/dockerfile:1
# One image = web app + API in one process on :7649. Web search (Tavily) and
# market data (yahoo-finance2) run in-process; only the TradingView MCP runs
# as a separate container via docker-compose.yml.
#
# Build stages are pinned to $BUILDPLATFORM: npm/tsc/vite run natively on the
# amd64 CI runner instead of under QEMU, so the arm64 build is mostly
# copy-only (docker builds went 15min -> ~2min warm). The runtime `npm ci`
# stays target-platform — native modules (@resvg/resvg-js) must match the
# container arch.
#
# This is an npm workspace, so there is exactly ONE lockfile: the one at the
# repo root. Every stage installs from it; client/ and services/ package*.json
# are copied in only so npm can resolve the workspace members.

FROM --platform=$BUILDPLATFORM node:22-alpine AS client
WORKDIR /src
COPY package.json package-lock.json .npmrc ./
COPY client/package.json client/
COPY services/package.json services/
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=client
COPY client/ client/
# The client build imports the harness figure-kit through the @harness alias
# (../services/harness) — the harness sources must exist next to client/.
COPY services/harness/ services/harness/
RUN npm run --workspace=client build

FROM --platform=$BUILDPLATFORM node:22-alpine AS api
WORKDIR /src
# Skill packs are vendored into the repo at services/harness/plugins — nothing
# is downloaded during build. git stays available for the agent's shell.
RUN apk add --no-cache git ca-certificates
COPY package.json package-lock.json .npmrc ./
COPY client/package.json client/
COPY services/package.json services/
# better-sqlite3's musl prebuild downloads from GitHub releases; when that
# flakes or rate-limits on a cold docker cache (seen on CI), node-gyp needs
# python3/make/g++ to compile from source instead of failing the build.
RUN --mount=type=cache,target=/root/.npm apk add --no-cache python3 make g++ && npm ci --workspace=services
COPY services/ services/
RUN npm run --workspace=services build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=7649 RELATIVITY_HOST=0.0.0.0 SQLITE_PATH=/app/data/relativity.db
COPY --from=api /src/services/dist ./dist
# Runtime reads these relative to cwd: skills (config/skills), skill-repos.json,
# harness prompt assets and default agents. See harness/skills.ts + harness/config.ts.
COPY --from=api /src/services/config ./config
COPY --from=api /src/services/assets ./assets
COPY --from=api /src/services/harness/assets ./harness/assets
COPY --from=api /src/services/harness/agent-defaults ./harness/agent-defaults
# Vendored skill packs — listPlugins() scans harness/plugins at runtime; without
# this the container serves an empty library (verified: image had no plugins dir).
COPY --from=api /src/services/harness/plugins ./harness/plugins
COPY package.json package-lock.json .npmrc ./
COPY client/package.json client/
COPY services/package.json services/
# Same prebuild-download fallback as the api stage — but the tools are added
# and removed in the SAME layer, so the final image carries none of them.
RUN --mount=type=cache,target=/root/.npm apk add --no-cache python3 make g++ && npm ci --omit=dev --workspace=services && apk del python3 make g++
# The workspace lock parks some services deps in services/node_modules, but the
# built app sits at /app/dist — without this, `import "multer"` can't resolve.
RUN ln -s ../services/node_modules dist/node_modules
# npm needed the workspace root manifest to install, but the nearest package.json
# to dist/ decides module type — restore the services one (it declares ESM).
COPY services/package.json ./package.json
# Container cwd is /app, so the client build sits one level *down* (dev runs
# from services/ and uses the ../client/dist default instead).
ENV CLIENT_DIST=./client/dist
COPY --from=client /src/client/dist ./client/dist
EXPOSE 7649
# Liveness: process + SQLite only (no MCP deps — a toolbox outage must not
# flap this). The compose restart policy handles crashes; this surfaces a
# hung event loop as unhealthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-7649}/health" >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/api/index.js"]
