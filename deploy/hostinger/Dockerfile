# CloudBills — container for the cloudbills.in production host.
#
# The build payload is a directory holding `dist/` (the SPA from a verified local
# `npm run build`), `server/` (without node_modules) and `deploy/check-schema.mjs`.
# Vite runs on the build machine, not here: the image only needs the Node runtime plus
# the two binaries document intake shells out to.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates tesseract-ocr poppler-utils \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3300 \
    HOST=0.0.0.0 \
    PUBLIC_DIR=/app/dist \
    DB_PATH=/app/data/nexora-books.db

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix /app/server --omit=dev

COPY server/ ./server/
COPY dist/ ./dist/
COPY deploy/check-schema.mjs ./deploy/

EXPOSE 3300
CMD ["node", "server/index.mjs"]
