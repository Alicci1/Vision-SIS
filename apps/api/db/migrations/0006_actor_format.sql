-- Actors are written in visible ASCII only. Without this, an actor with a non-breaking or zero-width space, or a
-- letter from another alphabet, would be recorded as a look-alike of a real one (account:<id>, system:<job>).
-- The same function as in 0003, with one more refusal after the missing-actor check. Replacing it keeps its owner,
-- its security definer setting, its fixed search_path and its grants, so the app role still cannot execute it.

create or replace function audit.capture() returns trigger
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
  -- From ! to ~: the printable ASCII characters other than the space.
  if actor_setting !~ '^[!-~]+$' then
    raise exception 'audit actor invalid';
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
