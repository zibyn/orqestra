# syntax=docker/dockerfile:1

# Installs the whole workspace and builds the web app; the api, the worker, the Memory Service and the migrations take only what they need from here
FROM node:24-slim AS build
RUN npm install -g pnpm@11.28.5
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build
# each its own package and production dependencies, without the store and the rest of the workspace;
# the migrations keep packages/db's dev dependencies, since drizzle-kit is one;
# each skips the release-age check, whose metadata offline lacks: they deploy only the frozen lockfile's versions
RUN pnpm --filter @orqestra/worker deploy --prod --offline --config.minimum-release-age=0 /out/worker \
	&& pnpm --filter @orqestra/api deploy --prod --offline --config.minimum-release-age=0 /out/api \
	&& pnpm --filter @orqestra/memory-service deploy --prod --offline --config.minimum-release-age=0 /out/memory \
	&& pnpm --filter @orqestra/db deploy --offline --config.minimum-release-age=0 /out/migrate

# The web app: Nitro's self-contained Node server
FROM node:24-slim AS web
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /app/apps/web/.output ./
USER node
EXPOSE 3000
CMD ["node", "server/index.mjs"]

# The api runs its TypeScript on Bun, like the worker
FROM oven/bun:1.4-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/api ./
USER bun
EXPOSE 3001
CMD ["bun", "src/index.ts"]

# The worker runs its TypeScript on Bun
FROM oven/bun:1.4-slim AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/worker ./
CMD ["bun", "src/index.ts"]

# The Memory Service runs its TypeScript on Bun, and keeps each User's Memories in a git repository under /data
FROM oven/bun:1.4-slim AS memory
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production MEMORY_DATA_DIR=/data PORT=3300
WORKDIR /app
COPY --from=build /out/memory ./
# a volume mounted here starts out owned as the image leaves it
RUN mkdir -p /data && chown bun:bun /data
USER bun
EXPOSE 3300
CMD ["bun", "src/index.ts"]

# Applies the database migrations, then exits
FROM node:24-slim AS migrate
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/migrate ./
USER node
CMD ["node_modules/.bin/drizzle-kit", "migrate"]
