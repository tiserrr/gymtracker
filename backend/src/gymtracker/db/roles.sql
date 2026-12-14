-- Creates the role the API connects as. Run once per cluster, by a superuser, before the first
-- migration: Docker's init directory runs it for local development, a CI step runs it in CI.
--
-- `gymtracker_app` can log in and read/write data but owns nothing and has no BYPASSRLS, so
-- row-level security applies to it. Table privileges are granted by the migrations, which run
-- as the owner role (GT_DATABASE_OWNER_URL).
--
-- The password below is a throwaway for local development and CI. Production sets its own
-- password from the environment at deploy time (never commit it).
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gymtracker_app') THEN
        CREATE ROLE gymtracker_app LOGIN PASSWORD 'dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END
$$;
