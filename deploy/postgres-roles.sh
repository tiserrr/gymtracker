#!/usr/bin/env bash
# Production database roles. Runs once, on the first start of an empty `pgdata` volume, from
# Postgres's init directory, right after db/roles.sql (mounted as 05-roles.sql) created
# `gymtracker_app` with the throwaway development password.
#
#   gymtracker      owns the database and runs migrations and the exercise seed. Not a
#                   superuser, but BYPASSRLS: the shared library rows have no owner, and every
#                   table forces row-level security.
#   gymtracker_app  what the API connects as (no BYPASSRLS); its `dev` password is replaced.
#
# Passwords come from /opt/gymtracker/.env through docker-compose.yml. Changing them in .env
# later does not change the roles: see deploy/README.md ("Rotating a database password").
set -euo pipefail

: "${GT_DB_OWNER_PASSWORD:?}" "${GT_DB_APP_PASSWORD:?}"

# psql fills :'owner_password' and :'app_password' in as quoted literals.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner_password="$GT_DB_OWNER_PASSWORD" -v app_password="$GT_DB_APP_PASSWORD" <<'SQL'
CREATE ROLE gymtracker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS
    PASSWORD :'owner_password';
ALTER DATABASE gymtracker OWNER TO gymtracker;
ALTER ROLE gymtracker_app PASSWORD :'app_password';
SQL
