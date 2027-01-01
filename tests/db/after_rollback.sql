select dbtest.check(dbtest.prof('2') = 'trial_user/paused/sub_p', 'the rollback keeps real billing states');
select dbtest.check(to_regprocedure('public.sync_subscription(jsonb)') is null, 'the function is gone');
