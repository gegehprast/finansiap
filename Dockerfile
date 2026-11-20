# Finansiap — one image: API + WebSocket + inference worker + built frontend.

FROM oven/bun:1.3.13-alpine AS base
WORKDIR /app

# ---------------------------------------------------------------------------
FROM base AS deps
COPY package.json bun.lock ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
COPY packages/server/package.json packages/server/
COPY packages/result/package.json packages/result/
COPY packages/shared/package.json packages/shared/
RUN bun install --frozen-lockfile

# ---------------------------------------------------------------------------
FROM deps AS frontend
COPY tsconfig.json ./
COPY packages ./packages
COPY apps/frontend ./apps/frontend
RUN cd apps/frontend && bun run build

# ---------------------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production \
    PORT=3001 \
    HOST=0.0.0.0 \
    UPLOAD_DIR=/data/uploads

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/backend/node_modules ./apps/backend/node_modules
COPY package.json tsconfig.json ./
COPY packages ./packages
COPY --from=deps /app/packages/server/node_modules ./packages/server/node_modules
COPY apps/backend ./apps/backend
COPY --from=frontend /app/apps/frontend/dist ./apps/frontend/dist
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh

RUN chmod +x /usr/local/bin/entrypoint.sh \
 && addgroup -S app && adduser -S app -G app \
 && mkdir -p /data/uploads && chown -R app:app /data /app

USER app
WORKDIR /app/apps/backend
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD bun -e 'const h=process.env.HOST;fetch(`http://${!h||h==="0.0.0.0"?"127.0.0.1":h}:${process.env.PORT}/api/health`).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
