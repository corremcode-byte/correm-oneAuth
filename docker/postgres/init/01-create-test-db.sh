#!/bin/sh
# Runs once, on the FIRST start of an empty Postgres volume.
# Creates the isolated test database (default: oneauth_test) owned by POSTGRES_USER.
# To re-run: docker compose down -v (deletes ALL local DB data) and start again.
# (no "set -u": the official entrypoint may source this file instead of executing it)
set -e

TEST_DB="${POSTGRES_TEST_DB:-oneauth_test}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	SELECT 'CREATE DATABASE "${TEST_DB}" OWNER "${POSTGRES_USER}"'
	WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${TEST_DB}')\gexec
EOSQL

echo "Test database '${TEST_DB}' is ready."
