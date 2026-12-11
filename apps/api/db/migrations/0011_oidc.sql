-- Single sign-on through OpenID Connect, configured per institution: each school signs its people in with its own
-- provider (its own Microsoft or Google tenant). The provider's endpoints and keys are read from its discovery
-- document, <issuer>/.well-known/openid-configuration, at each sign-in.
-- The table has institution_id, so it is a tenant table: row security keeps one school's provider out of every other
-- school's transaction, the audit trigger records each change, and client_secret_enc is declared secret, so its value
-- never enters the log.
-- platform.session also records how each session was signed in (at the end).

create table platform.oidc_provider (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  -- The provider's issuer identifier, compared exactly with the one its discovery document and ID tokens name.
  issuer text not null,
  client_id text not null,
  -- The client secret, sealed by the API with the institution's data key (Crypto), so it does not decrypt for any
  -- other institution. The API never returns it.
  client_secret_enc text not null,
  -- A provider is used for sign-in only once it is enabled.
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  -- Records are archived, never deleted. An archived provider is not used.
  archived_at timestamptz
);

-- At most one provider per institution is in use: the one sign-in reads. Disabled and archived ones may sit beside it.
create unique index oidc_provider_one_enabled on platform.oidc_provider (institution_id)
  where enabled and archived_at is null;

select platform.enable_tenant_table('platform.oidc_provider', '{client_secret_enc}');

-- Sign-in only reads the provider. The screens that set one up come later and grant what they need then.
grant select on platform.oidc_provider to visionsis_app;

-- How each session was signed in: with the account's own password, or through the school's provider. An account is
-- global, but a provider vouches for a person at its own school only, so a session it signed in may not change what
-- belongs to the account (its second factor, its password); the API refuses those routes to an 'oidc' session.
-- Existing sessions were all password sign-ins. The default is dropped, so every new session must state its method.
-- The app role inserts it with the session and has no update on it: a session's method never changes.
alter table platform.session
  add column auth_method text not null default 'password'
    constraint session_auth_method_known check (auth_method in ('password', 'oidc'));
alter table platform.session alter column auth_method drop default;
