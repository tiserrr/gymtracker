# GymTracker web: the built PWA served by Caddy, which also proxies /api and serves /media.
# Build context: the repository root (see deploy/docker-compose.yml).
# Base images are pinned by digest; Dependabot (docker, /deploy) proposes updates.

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
# The same pnpm major as CI (pnpm/action-setup, version 10).
RUN npm install --global pnpm@10.34.10
WORKDIR /frontend
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
# Type checking (which also covers the tests) is CI's `check` job; the image only bundles.
RUN pnpm exec vite build

# Caddy 2.11.9 built from its official source with patched Go and libraries (deploy/caddy/go.mod):
# the official 2.11.9 binary has known vulnerabilities and no newer release exists yet. When one
# passes deploy/scan-image.sh, delete this stage, its COPY below and deploy/caddy/, and restore
# `setcap -r /usr/bin/caddy` (the official binary carries cap_net_bind_service, see below).
FROM golang:1.27.5-alpine@sha256:5f45016684b61f62471a0fb44e9f5db16a4583df2cd2897c8e601123415c124d AS caddy
WORKDIR /src
COPY deploy/caddy/go.mod deploy/caddy/go.sum ./
RUN go mod download
COPY deploy/caddy/main.go ./
# The same build settings as the official release.
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -tags nobadger,nomysql,nopgx -o /caddy .

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
# - `apk upgrade`: security fixes released since the base image was built.
# - user `web` (uid 10001) and /media, where the `media` volume is mounted.
RUN apk upgrade --no-cache \
    && addgroup -S -g 10001 web \
    && adduser -S -D -H -u 10001 -G web web \
    && install -d -o web -g web -m 755 /media
# Replaces the official binary. Ours has no file capability: the container drops every capability
# (docker-compose.yml), and a binary that asks for a dropped one cannot start. Docker lets
# unprivileged processes bind port 80 inside the container anyway.
COPY --from=caddy /caddy /usr/bin/caddy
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
