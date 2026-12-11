-- Per-institution data keys for field encryption. Each institution has one data key, which the API makes on the
-- institution's first use of encryption. The key is stored only wrapped: sealed with AES-256-GCM under a key derived
-- from VISIONSIS_MASTER_KEY, which never enters the database, with the institution's id bound to it, so a wrapped key
-- copied to another institution does not unwrap there.
-- The table has institution_id, so it is a tenant table: row security limits every use to its own institution, the
-- audit trigger records the key's creation, and wrapped_key is declared secret, so its value never enters the log.

create table platform.institution_key (
  id uuid primary key default gen_random_uuid(),
  -- One key per institution. Uses that race to make the first one insert against this constraint, and all of them
  -- then read the one that was kept.
  institution_id uuid not null unique references platform.institution (id),
  -- The 12-byte nonce, the encrypted 32-byte key, then the 16-byte tag.
  wrapped_key bytea not null
    constraint institution_key_wrapped_key_length check (octet_length(wrapped_key) = 60),
  -- Every key is version 1 for now. The column leaves room to change how keys are made or wrapped later.
  key_version integer not null default 1
    constraint institution_key_version_positive check (key_version >= 1),
  created_at timestamptz not null default now()
);

select platform.enable_tenant_table('platform.institution_key', '{wrapped_key}');

-- Keys never change and are never deleted: the app reads its institution's key and adds the first one, naming only the
-- institution and the wrapped key. The rest comes from the defaults.
grant select on platform.institution_key to visionsis_app;
grant insert (institution_id, wrapped_key) on platform.institution_key to visionsis_app;
