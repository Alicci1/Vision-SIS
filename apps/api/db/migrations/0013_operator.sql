-- The operator tier. Operator staff create institutions from the command line, and enter an institution's data only
-- under a time-limited support grant that the institution's administrator gives. Every change made under a grant is
-- recorded under operator:<account id>.
--
-- platform.account.is_operator exists since 0005. The app role has never had update on it, and gets none here:
-- operators are made by the table owner.
--
-- platform.support_grant is a tenant table: a grant belongs to the school that gave it, under row security, audited.
-- platform.session becomes either a member session (a link to the membership) or an operator session (a link to a
-- live grant of the same school for the same account), never both and never neither.
-- platform.password_setup is a global table: a one-time password setup token per row, stored only as its SHA-256.

-- The targets of the composite foreign keys below. A session's link names its account too, so a session can only point
-- at a membership, or a grant, of its own account.
alter table platform.membership
  add constraint membership_institution_id_id_account_id_key unique (institution_id, id, account_id);

create table platform.support_grant (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  -- The operator account that may sign in at the institution while the grant lasts.
  operator_account_id uuid not null references platform.account (id),
  -- The member who gave the grant. A composite key, so it is always a member of the same institution.
  approved_by_membership_id uuid not null,
  -- From the app's clock, like expires_at (no default), so the two are always compared on one clock.
  created_at timestamptz not null,
  expires_at timestamptz not null,
  -- A grant ends early by revocation. The row stays: records are never deleted.
  revoked_at timestamptz,
  constraint support_grant_expires_after_creation check (expires_at > created_at),
  constraint support_grant_at_most_72_hours check (expires_at <= created_at + interval '72 hours'),
  constraint support_grant_approved_by_member foreign key (institution_id, approved_by_membership_id)
    references platform.membership (institution_id, id),
  constraint support_grant_institution_id_id_operator_key unique (institution_id, id, operator_account_id)
);

-- The sign-in lookup: an operator's grants at one institution.
create index support_grant_operator_idx on platform.support_grant (institution_id, operator_account_id);

select platform.enable_tenant_table('platform.support_grant');

-- A grant names an operator account, checked by the database as well as the API, so a mistake in the app can never
-- give a school's data to an account that is not an operator. Not security definer: it reads platform.account as the
-- role that writes the grant, which the app role may read.
create function platform.refuse_grant_to_non_operator() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if not exists (
    select from platform.account where id = NEW.operator_account_id and is_operator
  ) then
    raise exception 'support grant must name an operator account';
  end if;
  return NEW;
end;
$$;

revoke execute on function platform.refuse_grant_to_non_operator() from public;

create trigger support_grant_to_operator before insert or update of operator_account_id on platform.support_grant
  for each row execute function platform.refuse_grant_to_non_operator();

-- An end, once recorded, is final: a revoked grant cannot be reopened, and a used password setup token cannot be used
-- again. The trigger's argument names the column.
create function platform.refuse_reopening() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception '% cannot change once set', TG_ARGV[0];
end;
$$;

revoke execute on function platform.refuse_reopening() from public;

create trigger support_grant_revoked_once before update of revoked_at on platform.support_grant
  for each row when (OLD.revoked_at is not null and NEW.revoked_at is distinct from OLD.revoked_at)
  execute function platform.refuse_reopening('revoked_at');

-- The app gives a grant, naming everything but its id, and may only revoke it afterwards.
grant select on platform.support_grant to visionsis_app;
grant insert (institution_id, operator_account_id, approved_by_membership_id, created_at, expires_at)
  on platform.support_grant to visionsis_app;
grant update (revoked_at) on platform.support_grant to visionsis_app;

-- Sessions: a member session links its membership, an operator session its support grant.
alter table platform.session
  add column membership_id uuid,
  add column support_grant_id uuid;

-- Every session so far is a member session. Row security is forced on both tables, for their owner too, so it is lifted
-- for the backfill alone and forced again straight after, inside this migration's transaction.
alter table platform.session no force row level security;
alter table platform.membership no force row level security;
update platform.session s
set membership_id = m.id
from platform.membership m
where m.institution_id = s.institution_id and m.account_id = s.account_id;
alter table platform.session force row level security;
alter table platform.membership force row level security;

-- The membership link replaces the link on (institution_id, account_id), under the same name: a member session still
-- exists only for a member of its institution, now through the membership it names.
alter table platform.session drop constraint session_of_member;
alter table platform.session
  add constraint session_of_member foreign key (institution_id, membership_id, account_id)
    references platform.membership (institution_id, id, account_id),
  -- An operator session exists only under a grant of its institution, given to its own account.
  add constraint session_under_grant foreign key (institution_id, support_grant_id, account_id)
    references platform.support_grant (institution_id, id, operator_account_id),
  add constraint session_member_or_operator check (num_nonnulls(membership_id, support_grant_id) = 1);

-- The app role inserts sessions with every column (0005) and updates only revoked_at and mfa_verified_at, so a
-- session's link never changes.

-- One-time password setup: the operator commands give a person with no password a link with a random token in it. The
-- table holds only the token's SHA-256, declared secret, so neither the table nor the global audit log ever holds a
-- value that would work as the token.
create table platform.password_setup (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references platform.account (id),
  token_hash bytea not null unique
    constraint password_setup_token_hash_sha256 check (octet_length(token_hash) = 32),
  -- From the app's clock, like expires_at.
  created_at timestamptz not null,
  expires_at timestamptz not null,
  -- Set once, when the token stops working before its end: it was used, another token of the account was used, or a
  -- newer one was issued. A token works once.
  used_at timestamptz,
  constraint password_setup_expires_after_creation check (expires_at > created_at)
);

-- An account's tokens that still work: issuing a new one ends them, and so does using any one of them.
create index password_setup_unused_idx on platform.password_setup (account_id) where used_at is null;

select platform.enable_global_table('platform.password_setup', '{token_hash}');

create trigger password_setup_used_once before update of used_at on platform.password_setup
  for each row when (OLD.used_at is not null and NEW.used_at is distinct from OLD.used_at)
  execute function platform.refuse_reopening('used_at');

-- The app may only read tokens and mark them used. Only the operator commands issue tokens, as the table's owner, so
-- the app role has no global write grant here beyond used_at.
grant select on platform.password_setup to visionsis_app;
grant update (used_at) on platform.password_setup to visionsis_app;
