-- Tenancy core.
-- platform.institution is global: no institution_id and no row security.
-- platform.campus is the first institution-owned table, made one through platform.enable_tenant_table().

create table platform.institution (
  id uuid primary key default gen_random_uuid(),
  -- The label the institution is reached at (<slug>.<BASE_DOMAIN>), so a lowercase DNS label.
  slug text not null unique
    constraint institution_slug_format check (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name text not null,
  time_zone text not null,
  locale text not null,
  currency text not null
    constraint institution_currency_format check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'active'
    constraint institution_status_known check (status in ('active', 'suspended')),
  branding jsonb not null default '{}'
    constraint institution_branding_object check (jsonb_typeof(branding) = 'object'),
  created_at timestamptz not null default now()
);

create table platform.campus (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  name text not null,
  time_zone text not null,
  custom_values jsonb not null default '{}'
    constraint campus_custom_values_object check (jsonb_typeof(custom_values) = 'object'),
  archived_at timestamptz
);

create index campus_institution_id_idx on platform.campus (institution_id);

-- The one way to make a table institution-owned. Safe to run again on the same table,
-- because later migrations re-run it to attach more (the audit trigger in 0003).
create function platform.enable_tenant_table(t regclass) returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  -- nullif: an empty or missing setting means no institution, so no row matches and no row may be written.
  tenant_match constant text :=
    'institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid';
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

  execute format('alter table %s enable row level security', t);
  execute format('alter table %s force row level security', t);
  execute format('drop policy if exists tenant_isolation on %s', t);
  execute format(
    'create policy tenant_isolation on %s using (%s) with check (%s)',
    t, tenant_match, tenant_match
  );
  -- Records are archived, never deleted. Truncate would also skip row security.
  execute format('revoke delete, truncate on %s from visionsis_app', t);
end;
$$;

revoke execute on function platform.enable_tenant_table(regclass) from public;

select platform.enable_tenant_table('platform.campus');

grant select, insert, update on platform.institution to visionsis_app;
grant select, insert, update on platform.campus to visionsis_app;
