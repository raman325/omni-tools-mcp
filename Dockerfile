# Runtime-only image: dist/ is a self-contained esbuild bundle (built on the
# host with `npm run build`), so no npm install happens in the image.
FROM node:22-alpine
WORKDIR /app
COPY dist/ ./
ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://localhost:3000/health || exit 1
CMD ["node", "http.js"]
