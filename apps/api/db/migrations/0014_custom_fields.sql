-- Custom fields: each school adds typed fields of its own to the records the platform keeps. A definition names the field
-- (entity type and key), says how its values are written (data type, options) and whether it is required or sensitive.
-- The values live on the record itself, in its custom_values column (platform.campus has one since 0002), keyed by the
-- definition's key and checked by the API against the live definitions on every write.
--
-- A key is never reused, not even after the definition is archived: values stored under it keep their meaning, so a key,
-- an entity type and a data type never change. Archiving a definition leaves every stored value as it is.
--
-- The entity types are the records that carry custom_values. A later phase that adds one extends this list and
-- CUSTOM_FIELD_ENTITIES in the API together.

create table platform.custom_field_definition (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  entity_type text not null
    constraint custom_field_definition_entity_type_known check (entity_type in ('campus')),
  -- Lowercase words joined by underscores: a name a filter or an import can use as it is. Never the name of a member of
  -- Object.prototype: frameworks strip or skip such keys in request bodies, so the field could never hold a value. The
  -- list is RESERVED_FIELD_KEYS in the API.
  key text not null
    constraint custom_field_definition_key_format check (key ~ '^[a-z][a-z0-9_]{0,62}$')
    constraint custom_field_definition_key_not_reserved check (key not in (
      'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
      'toLocaleString', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'
    )),
  -- School data, in the school's own words: not translated.
  label text not null
    constraint custom_field_definition_label_present
      check (label ~ '[^[:space:]]' and char_length(label) <= 200),
  data_type text not null
    constraint custom_field_definition_data_type_known
      check (data_type in ('text', 'long_text', 'number', 'date', 'boolean', 'choice', 'multi_choice')),
  -- The choices of a choice field, [{"value": ..., "label": ...}, ...]. The API checks the shape of each one and that
  -- values are unique; the database checks that a choice field has some and no other field has any.
  options jsonb,
  required boolean not null default false,
  -- The API stores each value of a sensitive field encrypted with the institution's key (Crypto), so its plaintext is
  -- never in custom_values or in the audit log. Write-only until a later phase adds a permission to read them and a log
  -- of who did: never returned. Fixed when the field is made, so a stored value is always encrypted or always plain.
  sensitive boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint custom_field_definition_options_for_choices check (
    (data_type in ('choice', 'multi_choice')) = (options is not null)
    and (options is null or (jsonb_typeof(options) = 'array' and jsonb_array_length(options) > 0))
  ),
  -- Across every row, archived ones included: a key is never reused.
  constraint custom_field_definition_key_unique unique (institution_id, entity_type, key)
);

select platform.enable_tenant_table('platform.custom_field_definition');

-- The app names what a new definition holds. Afterwards it may change how the field is shown and checked, and archive
-- it; what the field is (key, entity type, data type, sensitive) never changes.
grant select on platform.custom_field_definition to visionsis_app;
grant insert (institution_id, entity_type, key, label, data_type, options, required, sensitive)
  on platform.custom_field_definition to visionsis_app;
grant update (label, required, options, archived_at) on platform.custom_field_definition to visionsis_app;

-- For filters on one custom value ("custom_values @> '{"key": value}'"). Only a role that bypasses row security uses
-- it. Under the app role jsonb_contains is not leakproof, so the planner cannot apply the filter before the row-security
-- policy, and it scans the institution's rows instead. Accepted for Phase 0; how to filter large tables is a Phase 1
-- decision.
create index campus_custom_values_idx on platform.campus using gin (custom_values jsonb_path_ops);
