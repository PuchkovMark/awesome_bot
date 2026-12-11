#!/bin/sh
set -eu
export PGPASSWORD="$(cat /run/secrets/pg_admin_password)" OWNER_DB_PASSWORD="$(cat /run/secrets/owner_db_password)"
test -n "$OWNER_DB_PASSWORD"
psql -X -w -h postgres -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv owner_password OWNER_DB_PASSWORD
SELECT pg_advisory_lock(120,1);
SELECT 'CREATE ROLE owner_work LOGIN' WHERE NOT EXISTS(SELECT FROM pg_roles WHERE rolname='owner_work') \gexec
ALTER ROLE owner_work LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'owner_password';
SELECT 'CREATE DATABASE owner_work TEMPLATE template0 ENCODING ''UTF8''' WHERE NOT EXISTS(SELECT FROM pg_database WHERE datname='owner_work') \gexec
REVOKE ALL ON DATABASE owner_work FROM PUBLIC,openclaw_runtime;
GRANT CONNECT, CREATE ON DATABASE owner_work TO owner_work;
REVOKE ALL ON DATABASE openclaw FROM PUBLIC,owner_work;
SQL
psql -X -w -h postgres -U postgres -d owner_work -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA IF NOT EXISTS work AUTHORIZATION owner_work;
CREATE SCHEMA IF NOT EXISTS control AUTHORIZATION owner_work;
SET LOCAL ROLE owner_work;
CREATE TABLE IF NOT EXISTS control.requests (
  id text PRIMARY KEY, digest text NOT NULL, operation jsonb NOT NULL, snapshot text NOT NULL,
  title text NOT NULL, detail text NOT NULL, ticket uuid NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','shown','applied','cancelled','expired','stale')),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
  result jsonb
);
CREATE TABLE IF NOT EXISTS control.servers (id text PRIMARY KEY, fingerprint text NOT NULL, descriptor jsonb NOT NULL, approved_at timestamptz NOT NULL DEFAULT now());
COMMIT;
SQL
