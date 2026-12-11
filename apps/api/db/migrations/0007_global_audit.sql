-- The global audit log. One trigger records every insert and update on every global table (a table without
-- institution_id), so account and institution changes are recorded from the start, like changes to institution-owned
-- tables in 0003. Operators read this log (Task 10); the app role can neither read nor write it: only the trigger
-- writes it, as the migrator role, so the app cannot forge entries.
-- Secret columns: in both logs, a column declared secret is left out of the recorded rows, and only its name is
-- recorded when its value changed. The columns are declared as the audit trigger's arguments, and once declared stay
-- declared.
-- Sessions lose their audit trigger. Every account gets session_epoch, a counter that only goes up, and every session
-- the account's counter when it began: a session whose counter is behind its account's is refused at every school.

create table audit.global_change_log (
  id uuid primary key default gen_random_uuid(),
  -- The order of changes, also for several in one transaction, where timestamps can tie.
  seq bigint generated always as identity,
  -- Schema-qualified and unquoted, as in audit.change_log.
  table_name text not null,
  row_id uuid not null,
  action text not null
    constraint global_change_log_action_known check (action in ('insert', 'update')),
  actor text not null
    constraint global_change_log_actor_present check (actor ~ '[^[:space:]]'),
  at timestamptz not null default clock_timestamp(),
  old_row jsonb,
  new_row jsonb,
  secret_columns_changed text[] not null default '{}'
);

create index global_change_log_row_history_idx
  on audit.global_change_log (table_name, row_id, seq);

alter table audit.change_log add column secret_columns_changed text[] not null default '{}';

-- The row before and after a change as the logs record them: without the declared secret columns, and with the names
-- of those whose value the change set or changed. On insert there is no row before, so a secret counts as changed
-- when it is set (in the JSON of a row, a null column is JSON null).
create function audit.without_secrets(
  old_row jsonb,
  new_row jsonb,
  secret_columns text[],
  out old_logged jsonb,
  out new_logged jsonb,
  out secret_columns_changed text[]
)
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
begin
  -- A declared column that the row lacks was renamed or dropped. Under a new name its value would be recorded, so
  -- the change is refused until the trigger declares the new name.
  if exists (select from unnest(secret_columns) as declared (name) where not new_row ? declared.name) then
    raise exception 'audit secret column missing';
  end if;
  old_logged := old_row - secret_columns;
  new_logged := new_row - secret_columns;
  secret_columns_changed := array(
    select declared.name
    from unnest(secret_columns) with ordinality as declared (name, position)
    where new_row -> declared.name is distinct from coalesce(old_row -> declared.name, 'null'::jsonb)
    order by declared.position
  );
end;
$$;

revoke execute on function audit.without_secrets(jsonb, jsonb, text[]) from public;

-- The actor both audit triggers record: the transaction's app.actor setting, refused when it is missing or blank, or
-- not written in visible ASCII. One function, so the two triggers can never apply different rules.
create function audit.checked_actor() returns text
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  actor_setting constant text := current_setting('app.actor', true);
begin
  if coalesce(actor_setting, '') !~ '[^[:space:]]' then
    raise exception 'audit actor missing';
  end if;
  -- From ! to ~: the printable ASCII characters other than the space.
  if actor_setting !~ '^[!-~]+$' then
    raise exception 'audit actor invalid';
  end if;
  return actor_setting;
end;
$$;

revoke execute on function audit.checked_actor() from public;

-- The same function as in 0006, with the actor checked by audit.checked_actor() and the declared secret columns (the
-- trigger's arguments) recorded only by name. Replacing it keeps its owner, its security definer setting, its fixed
-- search_path and its grants.
create or replace function audit.capture() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  actor_setting text;
  institution_setting constant text := nullif(current_setting('app.institution_id', true), '');
  logged record;
begin
  actor_setting := audit.checked_actor();
  -- Row security checks the row against the setting before the row is written, and this trigger runs
  -- at the end of the statement. The setting can change in between (set_config in RETURNING), and a
  -- role that bypasses row security is not checked at all. So the entry is checked again here, and is
  -- never filed under no institution or the wrong one.
  if institution_setting is null then
    raise exception 'audit institution missing';
  end if;
  -- Entries are filed under the row's id and institution: changing either would split its history.
  if TG_OP = 'UPDATE' then
    if NEW.id is distinct from OLD.id then
      raise exception 'audit row id change refused';
    end if;
    if NEW.institution_id is distinct from OLD.institution_id then
      raise exception 'audit institution change refused';
    end if;
  end if;
  if NEW.institution_id is distinct from institution_setting::uuid then
    raise exception 'audit institution mismatch';
  end if;

  select * into logged from audit.without_secrets(
    case when TG_OP = 'UPDATE' then to_jsonb(OLD) end,
    to_jsonb(NEW),
    coalesce(TG_ARGV, '{}')
  );
  insert into audit.change_log (
    institution_id, table_name, row_id, action, actor, old_row, new_row, secret_columns_changed
  )
  values (
    NEW.institution_id,
    -- Unquoted, as the generated database types name tables (platform.order, not platform."order").
    TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
    NEW.id,
    lower(TG_OP),
    actor_setting,
    logged.old_logged,
    logged.new_logged,
    logged.secret_columns_changed
  );
  return null;
end;
$$;

-- The global tables' audit trigger. Security definer, so it writes the log the app role cannot touch; the fixed
-- search_path and qualified names keep the definer's rights from being borrowed. The same refusals as
-- audit.capture(), except those about institutions, which a global row does not have.
create function audit.capture_global() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  actor_setting text;
  logged record;
begin
  actor_setting := audit.checked_actor();
  -- Entries are filed under the row's id: changing it would split its history.
  if TG_OP = 'UPDATE' and NEW.id is distinct from OLD.id then
    raise exception 'audit row id change refused';
  end if;

  select * into logged from audit.without_secrets(
    case when TG_OP = 'UPDATE' then to_jsonb(OLD) end,
    to_jsonb(NEW),
    coalesce(TG_ARGV, '{}')
  );
  insert into audit.global_change_log (
    table_name, row_id, action, actor, old_row, new_row, secret_columns_changed
  )
  values (
    TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
    NEW.id,
    lower(TG_OP),
    actor_setting,
    logged.old_logged,
    logged.new_logged,
    logged.secret_columns_changed
  );
  return null;
end;
$$;

-- Without execute, no other role can attach the trigger to a table of its own and write entries through it.
revoke execute on function audit.capture_global() from public;

-- Checks that a table can be audited, with the id uuid primary key both logs record as row_id, that every declared
-- secret column is a column of it, and that the list keeps every secret column its audit trigger (trigger_name)
-- already declares. Returns the audit trigger's arguments, for example 'password_hash', 'mfa_secret_enc'.
create function platform.audit_trigger_arguments(t regclass, secret_columns text[], trigger_name text)
returns text
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  missing text;
  previous_arguments bytea;
  terminator integer;
  previously_declared text[] := '{}';
  undeclared text;
begin
  if not exists (
    select from pg_index i
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
    where i.indrelid = t
      and i.indisprimary
      and i.indnkeyatts = 1
      and a.attname = 'id'
      and a.atttypid = 'uuid'::regtype
  ) then
    raise exception 'table % must have a primary key id uuid', t;
  end if;

  if secret_columns is null
    or exists (select from unnest(secret_columns) as declared (name) where declared.name is null) then
    raise exception 'secret columns of table % must be column names', t;
  end if;
  select string_agg(declared.name, ', ') into missing
  from unnest(secret_columns) as declared (name)
  where not exists (
    select from pg_attribute a
    where a.attrelid = t and a.attname = declared.name and a.attnum > 0 and not a.attisdropped
  );
  if missing is not null then
    raise exception 'table % has no column %', t, missing;
  end if;

  -- A secret once declared stays declared: left out of a later run, its values would be recorded from then on, in a
  -- log that is never deleted. A migration that renames or drops a secret column drops the audit trigger first, on
  -- purpose. The trigger's arguments are stored one after another, each ended by a zero byte.
  select tgargs into previous_arguments from pg_trigger where tgrelid = t and tgname = trigger_name;
  while coalesce(length(previous_arguments), 0) > 0 loop
    terminator := position('\x00'::bytea in previous_arguments);
    previously_declared := previously_declared || convert_from(
      substring(previous_arguments from 1 for terminator - 1), getdatabaseencoding()
    );
    previous_arguments := substring(previous_arguments from terminator + 1);
  end loop;
  select string_agg(previous.name, ', ' order by previous.name) into undeclared
  from unnest(previously_declared) as previous (name)
  where previous.name <> all (secret_columns);
  if undeclared is not null then
    raise exception 'table % already declares secret column %, which cannot be undeclared', t, undeclared;
  end if;

  return coalesce(
    (
      select string_agg(quote_literal(declared.name), ', ' order by declared.position)
      from unnest(secret_columns) with ordinality as declared (name, position)
    ),
    ''
  );
end;
$$;

revoke execute on function platform.audit_trigger_arguments(regclass, text[], text) from public;

-- Replaced rather than overloaded, so there is one enable_tenant_table: with both signatures, a call with one argument
-- would match either.
drop function platform.enable_tenant_table(regclass);

-- Same as in 0003, plus the secret columns, the revoked TRIGGER privilege, and sessions as a second table without the
-- audit trigger.
create function platform.enable_tenant_table(t regclass, secret_columns text[] default '{}') returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  -- nullif: an empty or missing setting means no institution, so no row matches and no row may be written.
  tenant_match constant text :=
    'institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid';
  -- The tables without the audit trigger: the log, which would otherwise record its own entries, and sessions, which
  -- change at every sign-in and sign-out. Both keep every other rule.
  unaudited constant regclass[] := array['audit.change_log', 'platform.session']::regclass[];
  trigger_arguments text;
begin
  if not exists (
    select from pg_attribute
    where attrelid = t
      and attname = 'institution_id'
      and atttypid = 'uuid'::regtype
      and attnotnull
      and not attisdropped
  ) then
    raise exception 'table % must have a column institution_id uuid not null', t;
  end if;

  trigger_arguments := platform.audit_trigger_arguments(t, secret_columns, 'audit_capture');

  execute format('alter table %s enable row level security', t);
  execute format('alter table %s force row level security', t);
  execute format('drop policy if exists tenant_isolation on %s', t);
  execute format(
    'create policy tenant_isolation on %s using (%s) with check (%s)',
    t, tenant_match, tenant_match
  );
  -- Records are archived, never deleted. Truncate would also skip row security, and the TRIGGER privilege would let
  -- the app replace the audit trigger with one that records nothing.
  execute format('revoke delete, truncate, trigger on %s from visionsis_app', t);

  if t = any (unaudited) then
    execute format('drop trigger if exists audit_capture on %s', t);
  else
    execute format(
      'create or replace trigger audit_capture after insert or update on %s '
      'for each row execute function audit.capture(%s)',
      t, trigger_arguments
    );
  end if;
end;
$$;

revoke execute on function platform.enable_tenant_table(regclass, text[]) from public;

-- The one way to make a table global: audited in the global log and never deleted by the app. Safe to run again.
create function platform.enable_global_table(t regclass, secret_columns text[] default '{}') returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  trigger_arguments text;
begin
  if exists (
    select from pg_attribute where attrelid = t and attname = 'institution_id' and not attisdropped
  ) then
    raise exception 'table % must not have a column institution_id: make it a tenant table', t;
  end if;

  trigger_arguments := platform.audit_trigger_arguments(t, secret_columns, 'audit_global_capture');

  -- Records are archived, never deleted, and the TRIGGER privilege would let the app replace the audit trigger.
  execute format('revoke delete, truncate, trigger on %s from visionsis_app', t);
  execute format(
    'create or replace trigger audit_global_capture after insert or update on %s '
    'for each row execute function audit.capture_global(%s)',
    t, trigger_arguments
  );
end;
$$;

revoke execute on function platform.enable_global_table(regclass, text[]) from public;

-- Ending an account's sessions at every school. A password change, endAllSessions and disabling the account add one to
-- the account's session_epoch, and every session records the counter as it was when its sign-in read the password
-- hash: a session whose counter differs from its account's is refused. A counter, not a time, so a change that commits
-- while a sign-in is checking the old password still ends the session that sign-in starts, whatever the clocks say.
alter table platform.account add column session_epoch bigint not null default 0;
-- The default fills the rows already there; a new session must name its counter.
alter table platform.session add column account_epoch bigint not null default 0;
alter table platform.session alter column account_epoch drop default;

-- Going back would bring ended sessions back to life, so the counter only goes up.
create function platform.refuse_session_epoch_decrease() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'session epoch cannot go down';
end;
$$;

revoke execute on function platform.refuse_session_epoch_decrease() from public;

create trigger session_epoch_only_goes_up before update of session_epoch on platform.account
  for each row when (NEW.session_epoch < OLD.session_epoch)
  execute function platform.refuse_session_epoch_decrease();

select platform.enable_global_table('platform.institution');
select platform.enable_global_table('platform.account', '{password_hash,mfa_secret_enc}');
-- Drops the audit trigger it attached in 0005.
select platform.enable_tenant_table('platform.session');

-- What AccountService changes: the password, the status and the session counter. No more: account creation and the
-- multi-factor secret come with later tasks.
grant update (password_hash, status, session_epoch) on platform.account to visionsis_app;
