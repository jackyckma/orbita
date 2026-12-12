# Build stage
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY docs/personal-steward/portfolio-registry.json ./docs/personal-steward/portfolio-registry.json

RUN pnpm install --frozen-lockfile
RUN pnpm build

# Runtime stage — run pre-built artifacts only (no tsc in prod image)
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
# pg16 client tools for lane-admin db export/import (must match pgvector/pgvector:pg16)
RUN apk add --no-cache postgresql16-client
RUN corepack enable && corepack prepare pnpm@10 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps ./apps
COPY docs/personal-steward/portfolio-registry.json ./docs/personal-steward/portfolio-registry.json

COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps ./apps
COPY --from=builder /app/node_modules ./node_modules

EXPOSE 3000
CMD ["node", "apps/orbita-api/dist/index.js"]
