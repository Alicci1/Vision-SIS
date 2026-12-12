-- Files: a school's uploaded files. The bytes live in the file store (a local directory or an S3 bucket) under the key
-- <institution_id>/<id>, and nowhere else; this table holds what is known about each file. The name the person gave is
-- metadata only: it never reaches a storage key or a path. Rows are archived, never deleted.
--
-- An upload never holds a database connection while its bytes stream (Task 13): its row is inserted pending and
-- committed, the bytes are written under the row's id, and a second short transaction sets the size, the hash and
-- stored. An upload that fails, is abandoned or is too large leaves its row failed, or pending after a crash, and such
-- a row is never downloadable. Only a pending row changes its status, size or hash.
--
-- The owner link is an exclusive arc: owner_type names the kind of owner, and exactly the column for that kind holds
-- it, with owner_id equal to it. Each kind's column is a foreign key, so the link is one, which a bare
-- (owner_type, owner_id) pair could never be.
-- - institution: the school itself. Its column is institution_id, and owner_id equals it.
-- - campus: one of the school's campuses, in campus_id, a composite key to a campus of the same school.
-- FILE_OWNER_TYPES in the API mirrors the kinds. A later module that owns files adds its kind to the list and the
-- checks, its column with its foreign key, and the null-check of its column to every other kind, in one migration.

create table platform.file_object (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  owner_type text not null
    constraint file_object_owner_type_known check (owner_type in ('institution', 'campus')),
  owner_id uuid not null,
  campus_id uuid,
  -- As the person named it, in Unicode NFC. The API refuses control and format characters; slashes, dots and any
  -- script are kept as given.
  name text not null
    constraint file_object_name_length check (char_length(name) between 1 and 255),
  -- A lowercase media type, type/subtype with no parameters. Never sniffed from the bytes.
  content_type text not null
    constraint file_object_content_type_format check (
      content_type ~ '^[!#$%&''*+.^_`|~0-9a-z-]+/[!#$%&''*+.^_`|~0-9a-z-]+$'
      and char_length(content_type) <= 255
    ),
  -- At most 25 MiB, MAX_FILE_BYTES in the API.
  size_bytes bigint
    constraint file_object_size_range check (size_bytes between 0 and 26214400),
  -- The SHA-256 of the bytes as stored, in lowercase hexadecimal.
  sha256 text
    constraint file_object_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending'
    constraint file_object_status_known check (status in ('pending', 'stored', 'failed')),
  -- The account that uploaded the file: a member's, or an operator's under a support grant. Null only for a system
  -- actor's upload.
  uploaded_by uuid references platform.account (id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint file_object_stored_complete
    check (status <> 'stored' or (size_bytes is not null and sha256 is not null)),
  constraint file_object_owner_arc check (
    (owner_type = 'institution' and owner_id = institution_id and campus_id is null)
    or (owner_type = 'campus' and campus_id is not null and owner_id = campus_id)
  ),
  -- Checked only when campus_id is set (MATCH SIMPLE), which the arc ties to campus owners. Composite, because foreign
  -- key checks bypass row security: a key on the id alone would accept another school's campus.
  constraint file_object_of_campus foreign key (institution_id, campus_id)
    references platform.campus (institution_id, id)
);

-- A stored or failed file is settled: going back to pending, or changing the size or hash it was stored with, would
-- make a failed upload downloadable or a stored one describe other bytes. For every role, the owner included.
create function platform.refuse_settled_file_change() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'a stored or failed file keeps its status, size and hash';
end;
$$;

revoke execute on function platform.refuse_settled_file_change() from public;

create trigger file_object_settled before update on platform.file_object
  for each row when (
    OLD.status <> 'pending'
    and (NEW.status, NEW.size_bytes, NEW.sha256) is distinct from (OLD.status, OLD.size_bytes, OLD.sha256)
  )
  execute function platform.refuse_settled_file_change();

select platform.enable_tenant_table('platform.file_object');

-- The app names what a new file is and who owns it; every row starts pending, as the app cannot name a status, size or
-- hash. Afterwards it may only settle the upload and archive the file: the name, type and owner never change.
grant select on platform.file_object to visionsis_app;
grant insert (institution_id, owner_type, owner_id, campus_id, name, content_type, uploaded_by)
  on platform.file_object to visionsis_app;
grant update (status, size_bytes, sha256, archived_at) on platform.file_object to visionsis_app;
