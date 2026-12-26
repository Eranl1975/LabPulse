#!/usr/bin/env bash
# Migration 031 against a throwaway local Postgres (needs Docker). Never touches Supabase.
set -euo pipefail
cd "$(dirname "$0")/../.."
name="labpulse-dbtest-$$"
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=test "${PG_IMAGE:-postgres:17-alpine}" >/dev/null
trap 'docker stop "$name" >/dev/null' EXIT
sql() { docker exec -i "$name" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
until sql -c 'select 1' >/dev/null 2>&1; do sleep 0.5; done

sql < tests/db/setup.sql
for f in 011_profiles 012_subscriptions 013_admin_audit 014_v4_upgrades 025_harden_function_security; do
  sql < "supabase/migrations/$f.sql" 2>&1 | grep -v 'does not exist, skipping' || true
done
sql < tests/db/before_031.sql
sql < supabase/migrations/031_access_and_billing.sql
sql < supabase/migrations/031_access_and_billing.sql # safe to run twice
sql < tests/db/after_031.sql
sql < supabase/rollback/031_access_and_billing_down.sql
echo 'migration 031: all checks passed'
