-- Multi-factor sign-in with time-based one-time codes (RFC 6238).
-- platform.account.mfa_secret_enc (0005) holds the account's secret, sealed by the API with its global key; the
-- global audit log records only that it changed (0007). An enrolment is confirmed by the first code accepted, which
-- sets mfa_enrolled_at; until then enrolling again replaces the pending secret. mfa_last_step is the time step of the
-- last code accepted: a code is accepted only for a later step, so each code is accepted once.
-- platform.membership.mfa_required stands in for the role check of Task 9, which replaces it and drops the column.

alter table platform.account
  add column mfa_enrolled_at timestamptz,
  add column mfa_last_step bigint,
  -- A confirmed enrolment always has its secret.
  add constraint account_mfa_enrolled_with_secret
    check (mfa_enrolled_at is null or mfa_secret_enc is not null);

alter table platform.membership add column mfa_required boolean not null default false;

-- Once an enrolment is confirmed, holding a session must not be enough to replace or remove the second factor, and
-- moving the last accepted step back would let a used code be accepted again. The app role may write these columns
-- (granted below), so the database refuses those changes itself, for every role but the table's owner. Removing a
-- second factor will be a reset, run as the owner in a database function that also ends the account's sessions.
-- Not security definer: current_user is the role that made the change, or the owner inside an owner's definer
-- function.
create function platform.guard_account_mfa() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = TG_RELID) then
    return NEW;
  end if;
  if OLD.mfa_enrolled_at is not null then
    if NEW.mfa_secret_enc is distinct from OLD.mfa_secret_enc then
      raise exception 'mfa secret cannot change once enrolment is confirmed';
    end if;
    if NEW.mfa_enrolled_at is distinct from OLD.mfa_enrolled_at then
      raise exception 'mfa enrolment cannot be cleared or changed';
    end if;
  end if;
  if OLD.mfa_last_step is not null
    and (NEW.mfa_last_step is null or NEW.mfa_last_step < OLD.mfa_last_step) then
    raise exception 'mfa last step cannot go back';
  end if;
  return NEW;
end;
$$;

revoke execute on function platform.guard_account_mfa() from public;

-- On every update that changes one of the columns, whatever its SET list names.
create trigger account_mfa_guard before update on platform.account
  for each row
  when (
    NEW.mfa_secret_enc is distinct from OLD.mfa_secret_enc
    or NEW.mfa_enrolled_at is distinct from OLD.mfa_enrolled_at
    or NEW.mfa_last_step is distinct from OLD.mfa_last_step
  )
  execute function platform.guard_account_mfa();

-- Enrolment writes the secret; an accepted code writes the last step, and the confirmation the first time. Each is
-- one update, recorded in the global audit log under the account. A session records when it passed.
grant update (mfa_secret_enc, mfa_enrolled_at, mfa_last_step) on platform.account to visionsis_app;
grant update (mfa_verified_at) on platform.session to visionsis_app;
