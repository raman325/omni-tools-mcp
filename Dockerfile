# Hermetic build: clones omni-tools and runs the ts-morph extraction + bundle
# entirely inside the image build — no host node, no sibling checkout needed.
#   docker build -t omni-tools-mcp .
#   docker build --build-arg OMNI_REF=<branch-or-tag> ...   # pin upstream
FROM node:22-alpine AS build
RUN apk add --no-cache git
ARG OMNI_REF=main
RUN git clone --depth 1 --branch "$OMNI_REF" https://github.com/iib0011/omni-tools /omni-tools

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsup.config.ts ./
COPY scripts/ scripts/
COPY src/ src/
ENV OMNI_TOOLS_ROOT=/omni-tools
RUN npm run build && node scripts/smoke-test.mjs

# Runtime: dist/ is a self-contained esbuild bundle — no npm install here.
FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/dist/ ./
ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://localhost:3000/health || exit 1
CMD ["node", "http.js"]
