-- Runs as a superuser. Later migrations run as visionsis_migrator.
-- No password is stored here: the app role's password is set outside the repository.

do $$
begin
  if not exists (select from pg_roles where rolname = 'visionsis_migrator') then
    create role visionsis_migrator nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'visionsis_app') then
    create role visionsis_app login nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
  end if;
end
$$;

-- Enforce the attributes even when an operator created the roles earlier.
alter role visionsis_app login nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
alter role visionsis_migrator nologin nosuperuser nocreatedb nocreaterole nobypassrls;

create schema if not exists platform authorization visionsis_migrator;
grant create on schema public to visionsis_migrator;
grant usage on schema platform to visionsis_app;

-- The migrator owns every application schema, so later migrations create them (audit in 0003).
-- The database's name differs between environments, hence the dynamic statement.
do $$
begin
  execute format('grant create on database %I to visionsis_migrator', current_database());
end
$$;

create table platform.schema_migration (
  name text primary key,
  applied_at timestamptz not null default now()
);
alter table platform.schema_migration owner to visionsis_migrator;
