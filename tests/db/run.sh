#!/usr/bin/env bash
# Migration 032 against a throwaway local Postgres (needs Docker). Never touches Supabase.
set -euo pipefail
cd "$(dirname "$0")/../.."
name="labpulse-dbtest-$$"
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=test "${PG_IMAGE:-postgres:17-alpine}" >/dev/null
trap 'docker stop "$name" >/dev/null' EXIT
sql() { docker exec -i "$name" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
until sql -c 'select 1' >/dev/null 2>&1; do sleep 0.5; done

sql < tests/db/setup.sql
for f in 011_profiles 012_subscriptions 013_admin_audit 014_v4_upgrades 024_rls_knowledge_tables 025_harden_function_security; do
  sql < "supabase/migrations/$f.sql" 2>&1 | sed '/does not exist, skipping/d' # pipefail keeps a psql error fatal
done
sql < tests/db/before_032.sql
sql < supabase/migrations/032_access_and_billing.sql
sql < supabase/migrations/032_access_and_billing.sql # safe to run twice
sql < tests/db/after_032.sql
sql < supabase/rollback/032_access_and_billing_down.sql
sql < tests/db/after_rollback.sql
echo 'migration 032: all checks passed on the repository history'

# Second run: the schema production actually had before 032.
docker exec -i "$name" psql -h 127.0.0.1 -U postgres -q -c 'create database prodshape' >/dev/null
sqlp() { docker exec -i "$name" psql -h 127.0.0.1 -U postgres -d prodshape -v ON_ERROR_STOP=1 -q "$@"; }
sed '/^create role/d' tests/db/setup.sql | sqlp
for f in 011_profiles 014_v4_upgrades 024_rls_knowledge_tables 025_harden_function_security; do
  sqlp < "supabase/migrations/$f.sql" 2>&1 | sed '/does not exist, skipping/d'
done
sqlp < tests/db/prod_shape.sql
sqlp < supabase/migrations/032_access_and_billing.sql
sqlp < supabase/migrations/032_access_and_billing.sql
sqlp < tests/db/after_prod_shape.sql
echo 'migration 032: all checks passed on the production schema'
