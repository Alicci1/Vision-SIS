-- Database-level audit. One trigger records every insert and update on every institution-owned table,
-- so no module can skip it. Archiving is an update. The app role reads its own institution's entries
-- and can do nothing else to the log: only the trigger writes it, and nobody deletes from it.

create schema audit;
grant usage on schema audit to visionsis_app;

create table audit.change_log (
  id uuid primary key default gen_random_uuid(),
  -- The order of changes, also for several in one transaction, where timestamps can tie.
  seq bigint generated always as identity,
  institution_id uuid not null references platform.institution (id),
  -- Schema-qualified, for example platform.campus. A name rather than a reference,
  -- so the history outlives a renamed or dropped table.
  table_name text not null,
  row_id uuid not null,
  action text not null
    constraint change_log_action_known check (action in ('insert', 'update')),
  -- At least one character that is not whitespace (btrim would let tabs and newlines through).
  actor text not null
    constraint change_log_actor_present check (actor ~ '[^[:space:]]'),
  at timestamptz not null default clock_timestamp(),
  old_row jsonb,
  new_row jsonb
);

create index change_log_row_history_idx
  on audit.change_log (institution_id, table_name, row_id, seq);

-- Security definer, so the trigger writes the log that the app role cannot write.
-- The fixed search_path and qualified names keep the definer's rights from being borrowed.
create function audit.capture() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  actor_setting constant text := current_setting('app.actor', true);
  institution_setting constant text := nullif(current_setting('app.institution_id', true), '');
begin
  if coalesce(actor_setting, '') !~ '[^[:space:]]' then
    raise exception 'audit actor missing';
  end if;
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

  insert into audit.change_log (institution_id, table_name, row_id, action, actor, old_row, new_row)
  values (
    NEW.institution_id,
    -- Unquoted, as the generated database types name tables (platform.order, not platform."order").
    TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
    NEW.id,
    lower(TG_OP),
    actor_setting,
    case when TG_OP = 'UPDATE' then to_jsonb(OLD) end,
    to_jsonb(NEW)
  );
  return null;
end;
$$;

-- Without execute, no other role can attach the trigger to a table of its own and write entries through it.
revoke execute on function audit.capture() from public;

-- Same as in 0002, plus the audit trigger and the id uuid primary key the log records as row_id.
create or replace function platform.enable_tenant_table(t regclass) returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  -- nullif: an empty or missing setting means no institution, so no row matches and no row may be written.
  tenant_match constant text :=
    'institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid';
  -- The one table without the audit trigger: the log would otherwise record its own entries.
  audit_log constant regclass := 'audit.change_log';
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

  execute format('alter table %s enable row level security', t);
  execute format('alter table %s force row level security', t);
  execute format('drop policy if exists tenant_isolation on %s', t);
  execute format(
    'create policy tenant_isolation on %s using (%s) with check (%s)',
    t, tenant_match, tenant_match
  );
  -- Records are archived, never deleted. Truncate would also skip row security.
  execute format('revoke delete, truncate on %s from visionsis_app', t);

  if t <> audit_log then
    execute format(
      'create or replace trigger audit_capture after insert or update on %s '
      'for each row execute function audit.capture()',
      t
    );
  end if;
end;
$$;

select platform.enable_tenant_table('audit.change_log');
-- Made a tenant table in 0002, before the audit trigger existed.
select platform.enable_tenant_table('platform.campus');

grant select on audit.change_log to visionsis_app;
