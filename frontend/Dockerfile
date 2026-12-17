# Build static assets on the build platform (native) instead of emulating the
# target arch under QEMU, where Node/V8 and Rollup/esbuild native binaries can
# crash with SIGILL ("qemu: uncaught target signal 4") when building arm64.
# The Vite output is architecture-independent, so this is safe for multi-arch.
FROM --platform=$BUILDPLATFORM node:22-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html player.html vite.config.js ./
COPY src ./src
COPY public ./public
RUN npm run build

FROM nginx:alpine

LABEL org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/Si-Jiu/class-song-request"

RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80 81
CMD ["nginx", "-g", "daemon off;"]
