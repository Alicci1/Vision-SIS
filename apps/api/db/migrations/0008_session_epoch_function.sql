-- The session counter changes only through database functions. With UPDATE on platform.account.session_epoch, the
-- app role could set the counter to any higher value, up to the bigint maximum: from there every way of ending
-- sessions fails with "bigint out of range" while the sessions already open keep working, and only the table owner
-- could put it right. Now the app role cannot write the counter or the password hash at all. AccountService ends
-- sessions, changes a password and changes a status by calling one of the functions below, each of which adds at most
-- one.
--
-- The functions sit in a schema of their own, app_api, which holds only functions the app role may call. The
-- platform and audit schemas keep holding the migrator's own functions, which no other role may run, so a grant there
-- always stands out.
--
-- Each function runs as its owner, the migrator, so it may write what the app role may not. The fixed search_path
-- and schema-qualified names keep a caller from lending it objects of its own. Each makes exactly one update, so one
-- action is one entry in the global log. The global audit trigger fires inside the function and reads the caller's
-- app.actor, which a function's owner does not change: a call with no actor is refused with "audit actor missing",
-- and the entry carries the caller's actor. An account that does not exist raises "account not found".

create schema app_api;
-- A new schema grants PUBLIC nothing, unless default privileges were changed: revoked so that never matters here.
revoke all on schema app_api from public;
grant usage on schema app_api to visionsis_app;

-- Ends every session the account has, at every school.
create function app_api.end_account_sessions(account_id uuid) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update platform.account
  set session_epoch = session_epoch + 1
  where id = end_account_sessions.account_id;
  if not found then
    raise exception 'account not found' using errcode = 'no_data_found';
  end if;
end;
$$;

-- Sets a new password hash and ends every session the account has, in one statement.
create function app_api.change_account_password(account_id uuid, password_hash text) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update platform.account
  set password_hash = change_account_password.password_hash,
    session_epoch = session_epoch + 1
  where id = change_account_password.account_id;
  if not found then
    raise exception 'account not found' using errcode = 'no_data_found';
  end if;
end;
$$;

-- Sets the account's status. Disabling also ends its sessions, in the same statement, so enabling the account again
-- does not bring them back.
create function app_api.set_account_status(account_id uuid, status text) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update platform.account
  set status = set_account_status.status,
    session_epoch = session_epoch + case when set_account_status.status = 'disabled' then 1 else 0 end
  where id = set_account_status.account_id;
  if not found then
    raise exception 'account not found' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke execute on function app_api.end_account_sessions(uuid) from public;
revoke execute on function app_api.change_account_password(uuid, text) from public;
revoke execute on function app_api.set_account_status(uuid, text) from public;
grant execute on function app_api.end_account_sessions(uuid) to visionsis_app;
grant execute on function app_api.change_account_password(uuid, text) to visionsis_app;
grant execute on function app_api.set_account_status(uuid, text) to visionsis_app;

-- The app role keeps UPDATE on status alone: existing tests change a status directly as the app role, to show that the
-- global audit trigger refuses a change with no actor and that a disabled account's sessions are refused. The
-- never-decrease trigger from 0007 stays, as a second guard on the counter.
revoke update (password_hash, session_epoch) on platform.account from visionsis_app;
