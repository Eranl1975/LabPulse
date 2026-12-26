-- Undo 031 as far as is safe. Redeploy the previous application version first:
-- the new webhook needs sync_subscription().
--
-- Deliberately NOT restored: the recursive profiles policies (they made every
-- profile read fail) and profiles_insert_trigger (anyone could insert a profile
-- with any role), and the admin policies that ignored a locked account.
-- Backfilled customer ids and profiles are kept; both are correct data. The wider
-- list of subscription states is kept too: narrowing it would mean rewriting real
-- billing states, and the previous version never writes the added ones.
begin;

drop function if exists public.sync_subscription(jsonb);

commit;
