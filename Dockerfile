FROM node:22-alpine AS builder
WORKDIR /build

# Copy manifests first for layer caching
COPY package.json ./
COPY shared ./shared
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

RUN npm --prefix backend install --registry=https://registry.npmmirror.com \
 && npm --prefix frontend install --registry=https://registry.npmmirror.com

# Copy sources & build both frontend and backend
COPY backend ./backend
COPY frontend ./frontend

RUN npm --prefix frontend run build && npm --prefix backend run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8088
ENV STATIC_DIR=/app/public
ENV DATA_DIR=/app/data
ENV MEDIA_ROOT=/media

COPY backend/package.json ./
RUN npm install --omit=dev --registry=https://registry.npmmirror.com && npm cache clean --force

COPY --from=builder /build/backend/dist ./dist
COPY --from=builder /build/frontend/dist ./public

EXPOSE 8088
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8088/api/health || exit 1

CMD ["node", "dist/backend/src/index.js"]
