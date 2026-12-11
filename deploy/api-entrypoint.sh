#!/bin/sh
# API container start: bring the schema up to date as the owner role (GT_DATABASE_OWNER_URL,
# read by migrations/env.py), then serve as the app role (GT_DATABASE_URL).
#
# One worker only: rate limits live in this process's memory (docs/adr/0002). uvicorn takes
# the client address from X-Forwarded-For only when the request comes from our own web
# container's network (GT_TRUSTED_PROXY_CIDR); that Caddy overwrites the header (Caddyfile).
set -eu

alembic upgrade head

exec uvicorn gymtracker.main:create_app --factory \
    --host 0.0.0.0 --port 8000 --workers 1 \
    --proxy-headers --forwarded-allow-ips="${GT_TRUSTED_PROXY_CIDR:?}" \
    --no-server-header
