-- Clearing stale sign-in counters (Ali asked for the cleanup in Task 5). A row of platform.sign_in_throttle (0005)
-- matters only while it holds a failure from the last 15 minutes or a lock that has not ended. After that it only keeps
-- the hash of an email that may never be tried again. The worker calls the function below every hour.
--
-- The table rules close every table to deletes by the app role, so the app role gets no DELETE here either. The
-- cleanup is a function in app_api, the schema of functions the app role may call (0008): it runs as its owner and
-- deletes stale rows only. It takes no time argument and reads the database's clock, so app code cannot pass a time
-- far ahead and clear every lockout. The table has no audit trigger (a plan exception), so the deletes leave no entry.

create function app_api.delete_stale_sign_in_throttle() returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  deleted integer;
begin
  delete from platform.sign_in_throttle t
  where (t.locked_until is null or t.locked_until <= now())
    and not exists (
      select from unnest(t.recent_failures) as recent (failed_at)
      where recent.failed_at > now() - interval '15 minutes'
    );
  get diagnostics deleted = row_count;
  return deleted;
end;
$$;

revoke execute on function app_api.delete_stale_sign_in_throttle() from public;
grant execute on function app_api.delete_stale_sign_in_throttle() to visionsis_app;
