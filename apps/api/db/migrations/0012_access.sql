-- Permissions: each school defines its own roles as sets of permission keys, and assigns them to its members, each
-- assignment at a scope. A permission is a role plus a scope (institution, campus, department, program or own). The
-- keys are identifiers the code defines (PERMISSIONS in the API), not rows, so a key is text with a format check.
-- All three tables are tenant tables: row security keeps each school's roles out of every other school's transaction,
-- the audit trigger records every change, and nothing is deleted: roles, keys and assignments are archived.
-- Every link is a composite foreign key that includes institution_id, so a row can only point at rows of its own
-- school. Foreign key checks bypass row security, so a plain key on the id alone would accept another school's row.
-- A role can require multi-factor sign-in. That replaces platform.membership.mfa_required (0010), dropped at the end.

-- The targets of the composite foreign keys below.
alter table platform.campus
  add constraint campus_institution_id_id_key unique (institution_id, id);
alter table platform.membership
  add constraint membership_institution_id_id_key unique (institution_id, id);

create table platform.role (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  -- School data, in the school's own words: not translated.
  name text not null
    constraint role_name_present check (name ~ '[^[:space:]]' and char_length(name) <= 100),
  -- A session of a member holding this role must pass multi-factor sign-in.
  requires_mfa boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint role_institution_id_id_key unique (institution_id, id)
);

-- No two live roles of a school share a name, whatever its case: "Registrar" and "registrar" would look like one role
-- in a list. The API stores names in Unicode NFC, so one name has one form. Archived roles keep their names, so a new
-- role may take an archived one's name.
create unique index role_name_unique on platform.role (institution_id, lower(name)) where archived_at is null;

create table platform.role_permission (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  role_id uuid not null,
  -- Dotted lowercase words, for example platform.role.manage. The API accepts only the keys it defines.
  permission_key text not null
    constraint role_permission_key_format check (permission_key ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint role_permission_of_role foreign key (institution_id, role_id)
    references platform.role (institution_id, id)
);

create unique index role_permission_unique on platform.role_permission (role_id, permission_key)
  where archived_at is null;

create table platform.role_assignment (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  membership_id uuid not null,
  role_id uuid not null,
  scope_type text not null
    constraint role_assignment_scope_type_known
      check (scope_type in ('institution', 'campus', 'department', 'program', 'own'))
    -- Departments and programs have no table yet, so an assignment to one could not be a foreign key. The phase that
    -- adds each table adds its id column with its foreign key here, and lifts this refusal for that type.
    constraint role_assignment_scope_type_available
      check (scope_type in ('institution', 'campus', 'own')),
  -- The campus of a campus scope. An institution scope needs no id, and an own scope means the holder's own records.
  campus_id uuid,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint role_assignment_campus_scope check ((scope_type = 'campus') = (campus_id is not null)),
  constraint role_assignment_of_member foreign key (institution_id, membership_id)
    references platform.membership (institution_id, id),
  constraint role_assignment_of_role foreign key (institution_id, role_id)
    references platform.role (institution_id, id),
  -- Checked only when campus_id is set (MATCH SIMPLE), which the check above ties to campus scopes.
  constraint role_assignment_in_campus foreign key (institution_id, campus_id)
    references platform.campus (institution_id, id)
);

-- One live assignment of a role at a scope per member. Also the index every permission and MFA check reads by.
create unique index role_assignment_unique
  on platform.role_assignment (membership_id, role_id, scope_type, campus_id) nulls not distinct
  where archived_at is null;

-- A role's live assignments in the order its assignment list shows them, read without reading every assignment of the
-- school.
create index role_assignment_role_id_idx on platform.role_assignment (role_id, created_at, id)
  where archived_at is null;

select platform.enable_tenant_table('platform.role');
select platform.enable_tenant_table('platform.role_permission');
select platform.enable_tenant_table('platform.role_assignment');

-- The app names what a new row holds and may archive it; ids, creation times and links are the database's and never
-- change. A role may also be renamed and change whether it requires multi-factor sign-in.
grant select on platform.role, platform.role_permission, platform.role_assignment to visionsis_app;
grant insert (institution_id, name, requires_mfa) on platform.role to visionsis_app;
grant update (name, requires_mfa, archived_at) on platform.role to visionsis_app;
grant insert (institution_id, role_id, permission_key) on platform.role_permission to visionsis_app;
grant update (archived_at) on platform.role_permission to visionsis_app;
grant insert (institution_id, membership_id, role_id, scope_type, campus_id)
  on platform.role_assignment to visionsis_app;
grant update (archived_at) on platform.role_assignment to visionsis_app;

-- Whether a session must pass multi-factor sign-in now comes from the member's roles.
alter table platform.membership drop column mfa_required;
