-- Transactional events and background jobs. Three tenant tables, each under row security and the audit trigger like
-- every other school table:
-- - platform.outbox_event: an event a change published, written in the change's own transaction, so it exists if and
--   only if the change was saved (the transactional outbox).
-- - platform.event_delivery: one row per event and handler, written in the same transaction as the handler's own
--   changes, so a handler runs to completion once per event. The unique key is what makes it once.
-- - platform.job: the background job queue. Our own table rather than pg-boss: pg-boss keeps its queue in global tables
--   with no audit trigger and connections that set no actor, which the table rules refuse (Task 12 decision).
--
-- Payloads and job data carry ids, not personal data: the audit log copies whole rows. Handler and job names are
-- lowercase words joined by hyphens, as system:<name> records them in the audit log. Error codes are a code or an
-- error class only, never a message, which may hold data.

create table platform.outbox_event (
  id uuid primary key default gen_random_uuid(),
  -- The institution of the transaction that published the event: publish runs inside a school's transaction and never
  -- names the school itself. Outside one the setting is empty, the default is null, and the insert is refused.
  institution_id uuid not null default nullif(current_setting('app.institution_id', true), '')::uuid
    references platform.institution (id),
  -- Dotted lowercase words, for example enrollment.created.
  type text not null
    constraint outbox_event_type_format
      check (type ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$' and char_length(type) <= 100),
  payload jsonb not null
    constraint outbox_event_payload_object check (jsonb_typeof(payload) = 'object'),
  -- The handlers subscribed to the type in the process that published the event, in the order they subscribed: the
  -- event is dispatched once each has a delivery row, so a worker that lacks one cannot mark it dispatched. Each is a
  -- handler name as event_delivery checks it. The array's text form quotes any element that holds anything else (a
  -- comma, a space, a quote, an empty string), so the pattern over the whole text checks every element.
  handlers text[] not null
    constraint outbox_event_handlers_format
      check (handlers::text ~ '^\{([a-z][a-z0-9-]{0,62}(,[a-z][a-z0-9-]{0,62})*)?\}$'),
  -- From the app's clock, like next_attempt_at, so the dispatcher compares them on one clock.
  occurred_at timestamptz not null,
  -- Set once every handler subscribed to the event's type has a delivery row.
  dispatched_at timestamptz,
  -- Failed dispatch attempts. At 10 the dispatcher stops trying: the event stays undelivered and visible here.
  attempts integer not null default 0
    constraint outbox_event_attempts_range check (attempts between 0 and 10),
  next_attempt_at timestamptz not null,
  last_error_code text
    constraint outbox_event_last_error_code_format check (last_error_code ~ '^[A-Za-z0-9_.-]{1,64}$'),
  constraint outbox_event_institution_id_id_key unique (institution_id, id)
);

-- What the dispatcher reads every tick: the institution's events not yet dispatched, by when they are due.
create index outbox_event_due_idx on platform.outbox_event (institution_id, next_attempt_at)
  where dispatched_at is null;

create table platform.event_delivery (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  event_id uuid not null,
  handler_name text not null
    constraint event_delivery_handler_name_format check (handler_name ~ '^[a-z][a-z0-9-]{0,62}$'),
  delivered_at timestamptz not null,
  -- A composite key, so a delivery can only record an event of its own school.
  constraint event_delivery_of_event foreign key (institution_id, event_id)
    references platform.outbox_event (institution_id, id),
  -- Once per event and handler. A second dispatcher delivering the same event waits here for the first one's
  -- transaction, then is refused, and its handler's changes roll back with its own row.
  constraint event_delivery_once unique (event_id, handler_name)
);

select platform.enable_tenant_table('platform.outbox_event');
select platform.enable_tenant_table('platform.event_delivery');

-- The app publishes an event (its institution comes from the transaction), records deliveries, and keeps the
-- dispatch bookkeeping. An event's type, payload and time never change.
grant select on platform.outbox_event, platform.event_delivery to visionsis_app;
grant insert (type, payload, handlers, occurred_at, next_attempt_at) on platform.outbox_event to visionsis_app;
grant update (dispatched_at, attempts, next_attempt_at, last_error_code) on platform.outbox_event to visionsis_app;
grant insert (institution_id, event_id, handler_name, delivered_at) on platform.event_delivery to visionsis_app;

create table platform.job (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references platform.institution (id),
  name text not null
    constraint job_name_format check (name ~ '^[a-z][a-z0-9-]{0,62}$'),
  data jsonb not null
    constraint job_data_object check (jsonb_typeof(data) = 'object'),
  status text not null default 'queued'
    constraint job_status_known check (status in ('queued', 'running', 'done', 'failed')),
  -- From the app's clock, like every time below, so the runner compares them on one clock.
  run_at timestamptz not null,
  -- Runs started, each counted when the run is claimed.
  attempts integer not null default 0,
  max_attempts integer not null default 3
    constraint job_max_attempts_positive check (max_attempts >= 1),
  -- While running: when the claim lapses. A run that is still alive holds the job's row, so no other runner can take
  -- it; once its process has died, the row is free and the job is taken again after this time.
  locked_until timestamptz,
  last_error_code text
    constraint job_last_error_code_format check (last_error_code ~ '^[A-Za-z0-9_.-]{1,64}$'),
  created_at timestamptz not null,
  finished_at timestamptz,
  constraint job_attempts_range check (attempts between 0 and max_attempts),
  constraint job_locked_while_running check ((status = 'running') = (locked_until is not null)),
  constraint job_finished_when_ended check ((status in ('done', 'failed')) = (finished_at is not null))
);

-- What the runner claims from: the institution's jobs that are waiting or running, by when they are due.
create index job_due_idx on platform.job (institution_id, run_at) where status in ('queued', 'running');

select platform.enable_tenant_table('platform.job');

-- The app enqueues a job, naming everything but its id, status, attempts and limit, and keeps the run bookkeeping. A
-- job's name, data and institution never change.
grant select on platform.job to visionsis_app;
grant insert (institution_id, name, data, run_at, created_at) on platform.job to visionsis_app;
grant update (status, run_at, attempts, locked_until, last_error_code, finished_at) on platform.job to visionsis_app;
