-- Sign-in accounts, their sign-in throttle, memberships and sessions.
-- platform.account is global: one login per human, holding only credentials, outside row security.
-- platform.membership and platform.session belong to one institution each, so they are tenant tables: a session
-- issued at one school is not even visible inside another school's transaction.

-- Emails compare without regard to case. citext is a trusted extension, so the migrator may create it. It goes in
-- public, which is on every role's search path: its case-insensitive operators must be found there, or a comparison
-- would quietly fall back to case-sensitive text.
create extension if not exists citext with schema public;

create table platform.account (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique
    constraint account_email_format check (
      length(email) <= 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
    ),
  -- Null until a password is set: such an account cannot sign in with a password.
  password_hash text
    constraint account_password_hash_argon2id check (password_hash like '$argon2id$%'),
  -- The multi-factor secret, encrypted (Task 7).
  mfa_secret_enc text,
  is_operator boolean not null default false,
  status text not null default 'active'
    constraint account_status_known check (status in ('active', 'disabled')),
  created_at timestamptz not null default now()
);

-- Failed sign-ins per submitted email. Keyed on the email rather than the account, so an email with no account is
-- counted and locked exactly like a real one, and a response never tells them apart. The key is the SHA-256 of the
-- email as the app normalises it (trimmed, lowercased): the table holds no email address. Kept apart from the
-- account, so the account row changes only when its credentials or status do. Global, with no link to an account.
-- recent_failures holds the times of the email's latest failures, newest first: at most five, none older than 15
-- minutes when it was written. Five failures within any 15 minutes set locked_until.
create table platform.sign_in_throttle (
  id uuid primary key default gen_random_uuid(),
  email_hash bytea not null unique
    constraint sign_in_throttle_email_hash_sha256 check (octet_length(email_hash) = 32),
  recent_failures timestamptz[] not null default '{}'
    constraint sign_in_throttle_recent_failures_at_most_five check (cardinality(recent_failures) <= 5),
  locked_until timestamptz
);

create table platform.membership (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  account_id uuid not null references platform.account (id),
  status text not null default 'active'
    constraint membership_status_known check (status in ('active', 'suspended')),
  constraint membership_one_per_account unique (institution_id, account_id)
);

create table platform.session (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  account_id uuid not null references platform.account (id),
  -- SHA-256 of the token in the cookie. Never the token itself: the audit log copies whole rows.
  token_hash bytea not null unique
    constraint session_token_hash_sha256 check (octet_length(token_hash) = 32),
  mfa_verified_at timestamptz,
  -- When the sign-in happened, from the app's clock like expires_at (no default), so it can be compared with
  -- other moments the app records, such as a later credential change.
  created_at timestamptz not null,
  expires_at timestamptz not null,
  -- Sessions end by revocation: the app role cannot delete rows.
  revoked_at timestamptz,
  constraint session_expires_after_creation check (expires_at > created_at),
  -- A session exists only for a member of its institution. Whether the membership is still active is checked on
  -- every request, since a membership is suspended rather than removed.
  constraint session_of_member foreign key (institution_id, account_id)
    references platform.membership (institution_id, account_id)
);

select platform.enable_tenant_table('platform.membership');
select platform.enable_tenant_table('platform.session');

-- The app only reads accounts here: no route creates them or changes credentials, status or the operator flag
-- yet. Later tasks grant what their features need.
grant select on platform.account to visionsis_app;
grant select, insert, update on platform.sign_in_throttle to visionsis_app;

grant select, insert, update on platform.membership to visionsis_app;

-- A session is started and later revoked; nothing else about it changes.
grant select, insert on platform.session to visionsis_app;
grant update (revoked_at) on platform.session to visionsis_app;
