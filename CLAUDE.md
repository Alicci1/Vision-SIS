# VisionSIS: rules for every agent working in this repository

VisionSIS is a new multi-institution student information system. Stack: Vue 3 + PrimeVue (web), NestJS (API), PostgreSQL. One application with strict modules. California Career Institute (CCI) is the first school.

## Read first

1. `docs/superpowers/specs/2026-12-10-visionsis-architecture-design.md` is the approved design. It wins over anything else.
2. `docs/superpowers/plans/` holds one build plan per phase. Work only from a plan.
3. `docs/CODE-RULES.md` holds the code rules: TypeScript everywhere, no `any`, types at every boundary, lint and naming. Read it before writing any code. It is enforced by CI.
4. `docs/superpowers/specs/2026-12-10-visionsis-integrations-hub-design.md` is the integrations module design (later phases).

## How work is done

- One plan task at a time, in order. Do not start a task until the one before it is committed.
- Test first: write the failing test from the plan, run it and see it fail, write the code, run it and see it pass.
- Run before every commit: `pnpm lint && pnpm typecheck && pnpm boundaries && pnpm test && pnpm test:int`. Never commit with a failing or skipped test.
- One commit per task, conventional commit message, exactly the message the plan gives.
- Never weaken, skip or delete a test to make it pass. Never edit the table-rules meta-test to exclude a table (the only exception is the one written in the plan).
- If the plan and the design disagree, or the plan is silent on something that changes what gets built, stop and ask Ali. Do not guess.
- If a library's current API differs from what the plan assumes, follow the library's current documentation and note the difference in the commit body.
- Report honestly: say what was run and what its output was. "Should work" is not a result.

## Rules that apply to all code

- Nothing is copied from Orbund: no screen, flow, wording or table design.
- Every institution-owned table has `institution_id uuid not null`, forced row-level security and the audit trigger. Create such tables only through `platform.enable_tenant_table()`.
- All tenant data access goes through `TenantDb.run(ctx, fn)`. Global tables go through `SystemDb.run(fn)`. No other database access.
- IDs are database-generated UUIDs. Timestamps are `timestamptz`. Records are archived (`archived_at`), never deleted by application code.
- Money is `numeric` with a currency code. Never floating point.
- Relationships are foreign keys. Never store a link as text.
- A module imports another module only through that module's `index.ts`. `src/platform/**` never imports `src/modules/**`.
- Every user-facing string goes through vue-i18n (`locales/en.json`). No raw text in templates.
- Screens meet WCAG 2.1 AA: keyboard reachable, visible focus, labelled controls, sufficient contrast.
- API paths start with `/api/v1`. Every route declares request and response classes. Errors use `{ error, message, fields? }`.
- Tests use a real PostgreSQL through Testcontainers. No database mocks.
- TypeScript everywhere, strict, with no `any` at all. `tsconfig.base.json` at the root is the single source of compiler settings: extend it, never loosen it. Full rules in `docs/CODE-RULES.md`.
- In Task 1, set up ESLint, Prettier, database type generation and the typed config object exactly as `docs/CODE-RULES.md` describes, so the rules are enforced from the first commit.

## Security and data

- No secrets in the repository. Use `.env` (ignored) and `.env.example` (committed, no real values).
- No real student data anywhere: tests and seeds use invented people only.
- Secrets saved by the app are encrypted with the per-institution key and never returned by the API.
- Government ID numbers are encrypted at field level and never logged.
- Never log request bodies that may hold personal data.

## Local development

- Needs Node (current LTS), pnpm (`npm install -g pnpm`), Docker running (Testcontainers), Git.
- School addresses in tests look like `cci.test.local`. API tests only set the Host header. For browser tests, start Chromium with `--host-resolver-rules=MAP *.test.local 127.0.0.1` so no hosts-file edit is needed.
- Use the latest stable version of each dependency at the time of the task and commit the lockfile.

## Done means

All checks pass locally and in CI, the task's tests exist and pass, the commit is made, and the plan's checkbox for each step is ticked in the plan file.
