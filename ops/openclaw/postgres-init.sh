#!/bin/sh
set -eu
PG_RUNTIME_PASSWORD=$(cat /run/secrets/pg_runtime_password)
export PG_RUNTIME_PASSWORD
test -n "$PG_RUNTIME_PASSWORD"
psql -X --username postgres --dbname openclaw --set ON_ERROR_STOP=1 <<'SQL'
\getenv runtime_password PG_RUNTIME_PASSWORD
BEGIN;
SELECT 'CREATE ROLE openclaw_runtime LOGIN' WHERE NOT EXISTS
  (SELECT FROM pg_roles WHERE rolname = 'openclaw_runtime') \gexec
ALTER ROLE openclaw_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'runtime_password';
REVOKE ALL ON DATABASE openclaw FROM PUBLIC;
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE openclaw TO openclaw_runtime;
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO openclaw_runtime;
COMMIT;
SQL
