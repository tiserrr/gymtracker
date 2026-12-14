# GymTracker web: the built PWA served by Caddy, which also proxies /api and serves /media.
# Build context: the repository root (see deploy/docker-compose.yml).
# Base images are pinned by digest; Dependabot (docker, /deploy) proposes updates.

FROM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS build
# The same pnpm major as CI (pnpm/action-setup, version 10).
RUN npm install --global pnpm@10.34.10
WORKDIR /frontend
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
# Type checking (which also covers the tests) is CI's `check` job; the image only bundles.
RUN pnpm exec vite build

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
# - `apk upgrade`: security fixes released since the base image was built.
# - `setcap -r`: the image's caddy binary carries the file capability cap_net_bind_service. The
#   container drops every capability (docker-compose.yml), and a binary that asks for a dropped
#   one cannot start. Docker lets unprivileged processes bind port 80 inside the container anyway.
# - user `web` (uid 10001) and /media, where the `media` volume is mounted.
RUN apk upgrade --no-cache \
    && apk add --no-cache libcap \
    && setcap -r /usr/bin/caddy \
    && apk del libcap \
    && addgroup -S -g 10001 web \
    && adduser -S -D -H -u 10001 -G web web \
    && install -d -o web -g web -m 755 /media
# /media is where the `media` volume is mounted. A new volume takes the owner of the directory
# it is first mounted on: uid 10001, as in the API image, whose `seed` service writes to it.
# Caddy's state goes to /tmp (a tmpfs): the root filesystem is read-only.
ENV XDG_CONFIG_HOME=/tmp/caddy-config XDG_DATA_HOME=/tmp/caddy-data
COPY --from=build /frontend/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
# Links the ghcr.io package to the repository, so it inherits the repository's access.
LABEL org.opencontainers.image.source=https://github.com/tiserrr/gymtracker
USER web
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
    CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1/"]
