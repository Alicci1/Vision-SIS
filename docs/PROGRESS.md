# VisionSIS build progress

This file is how a new session picks up the work. Trust the repository over this file if they disagree, then correct this file.

## Where the work stands

- **Mode:** CONTINUE_THROUGH_PHASES, NEVER WAIT (from Ali, 2026-12-10; replaces STOP_AT_PHASE_END). The rules are under "Operating rules" below.
- **Models:** implementer subagents on Sonnet; Opus for tasks that touch tenancy, sign-in, permissions, encryption, the ledger or the sync engine. Every reviewer subagent on Fable.
- **Current phase:** 0. Foundation
- **Current plan:** `docs/superpowers/plans/2026-12-10-visionsis-phase-0-foundation-plan.md`
- **Last finished task:** Phase 0, Task 13: Files (commit `41eef77`)
- **Next task:** Phase 0, Task 14: Integrations framework

## Operating rules (from Ali, 2026-12-10)

Re-read this section after any compaction or new session. KICKOFF-PROMPT.md, CLAUDE.md and docs/CODE-RULES.md still apply, changed as follows.

1. Never wait for Ali. Do not stop between tasks or phases, and do not ask for a new session. After compaction, re-read this file and the current plan, then carry on. Keep this file current after every task.
2. When a decision is needed, decide. Choose the option that best fits the approved design, is easiest to change later, and is the safer one. Record it under "Decided for Ali, to confirm" with the alternatives and the commit.
3. When something only Ali can supply is missing (vendor credentials or test accounts, hosting, domains, paid services, legal facts), build against a local fake written from the vendor's current documentation, list it under "Not verified" as "not verified against the live vendor", and continue.
4. A task that cannot be finished (three review rounds without approval, or a check that keeps failing for an unexplained reason): revert its unfinished changes so main stays green, record it under "Blocked tasks" with what was tried, and move to the next task that does not depend on it. Return to blocked tasks at the end of the phase with a fresh implementer. Stop only if no remaining task can proceed.
5. Never, whatever happens (skip, log and continue):
   - weaken, skip or delete a test, or loosen tsconfig, ESLint, the boundary check or the table-rules test;
   - commit with a failing check;
   - force-push, rewrite pushed history, or delete data;
   - touch anything outside this repository;
   - put secrets or real student data in the repository;
   - sign up for or pay for any service.

   A test may change only when an approved or recorded decision changed the behaviour it describes. That change goes in its own commit naming the decision, and the reviewer confirms the test is not weaker.
6. Before Task 6:
   - Show the before and after of the two Task 5 tests changed in Task 5A, with a fresh review confirming neither is weaker.
   - Make the session counter changeable only through a database function that adds one, with a test that a direct update is refused. (Task 5B.)
7. At the end of each phase:
   - run the "Done when" commands and the whole-phase review, and fix what it finds;
   - tag `phase-N-done` and push;
   - write the phase report to `docs/reports/phase-N.md`;
   - turn that phase's "Known gaps" into a short hardening plan and build it;
   - write the next phase's plan and start it, without waiting for Ali to read the report.
8. Reporting: no long messages. After each task, append one line to "Task log": task, commit, tests passed and failed, review rounds. Everything Ali needs to check later lives here, under "Decided for Ali, to confirm", "Not verified", "Blocked tasks" and "Known gaps".

Models: implementers on Sonnet; Opus for tasks that touch tenancy, sign-in, permissions, encryption, the ledger or the sync engine; every reviewer on Fable.

## Task log

One line per finished task: task, commit, tests passed and failed at the full check, review rounds.

- Phase 0 Task 1, repository, tooling and checks: `812c69b`; unit 16 passed, 0 failed; int 3 passed, 0 failed; 2 review rounds.
- Phase 0 Task 2, tenancy core: `cc9042b`; unit 16 passed, 0 failed; int 25 passed, 0 failed; 3 review rounds.
- Phase 0 Task 3, audit and table-rules test: `eb415bd`; unit 16 passed, 0 failed; int 52 passed, 0 failed; 2 review rounds.
- Phase 0 Task 4, institution from request host: `7cdf657`; unit 91 passed, 0 failed; int 101 passed, 0 failed; 2 review rounds.
- Phase 0 Task 5, accounts and local sign-in: `feb1edc`; unit 144 passed, 0 failed; int 173 passed, 0 failed; 2 review rounds.
- Phase 0 Task 5A, global audit log: `be72c9b`; unit 144 passed, 0 failed; int 233 passed, 0 failed; 2 review rounds.
- Phase 0 Task 5B, follow-ups to 5A: `8e32615` (test restored), `2c6b6a5` (test changed by decision), `98b6c01` (fix); unit 144 passed, 0 failed; int 247 passed, 0 failed; 1 review round (plus a separate review of the two changed tests).
- Phase 0 Task 6, encryption and per-institution keys: `6391330`; unit 155 passed, 0 failed; int 345 passed, 0 failed; 2 review rounds.
- Phase 0 Task 7, multi-factor sign-in: `5abf85d`; unit 216 passed, 0 failed; int 416 passed, 0 failed; 3 review rounds (the first review found a critical burst-guessing flaw, also present in Task 5's password sign-in; both fixed).
- Phase 0 Task 8, single sign-on per institution: `055ec46`; unit 272 passed, 0 failed; int 481 passed, 0 failed; 2 review rounds.
- Phase 0 Task 9, permissions, roles and scope: `a9c9c7e` (feature), `e82b0e4` (test titles and comments reworded by decision); unit 288 passed, 0 failed; int 570 passed, 0 failed; 2 review rounds.
- Phase 0 Task 10, operator tier and support grants: `e8031a6`; unit 383 passed, 0 failed; int 660 passed, 0 failed; 2 review rounds.
- Phase 0 Task 11, custom fields: `4c24ed5`; unit 421 passed, 0 failed; int 723 passed, 0 failed; 2 review rounds (plus one change before review: sensitive values encrypted).
- Phase 0 Task 12, events and background jobs: `47fe488` (feature), `88c97f2` (sign-in throttle cleanup; the pinned `app_api` list gains one function by decision); unit 438 passed, 0 failed; int 806 passed, 0 failed; 3 review rounds.
- Phase 0 Task 13, files: `41eef77`; unit 516 passed, 0 failed; int 917 passed, 0 failed; 2 review rounds (plus one change before review: file names kept out of S3 links).

## Blocked tasks

None.

## Carry into upcoming tasks

Things an earlier task or review left for a later task. Hand each to that task's implementer.

- **Every task that encrypts school data (Task 14 credentials, the government-ID task):**
  - Resolve the school's cipher before opening a transaction: `const cipher = await crypto.forWriting(id)` (or `forReading` to only read), then use `cipher.encrypt / decrypt / blindIndex` inside `TenantDb.run`. Never call `Crypto`'s database methods inside `TenantDb.run` or `SystemDb.run`: it can exhaust the pool, and on a school's first use it can wait for ever on the institution row.
  - A search that must not create a key uses `(await crypto.forReading(id)).blindIndex(value)`.
  - Do not keep a cipher handle beyond one request or job: a kept handle acts as a key cache.
  - Values are bound to the school only, not to a field. The government-ID task should add a field or purpose to the bound data (format v2).
- **Any new sign-in path that checks a secret** goes through `SignInThrottleService.attempt` (the per-email lock and the gate of 4).
- **Every later account-level change** (password change, a person's own multi-factor reset, email change) must require a password session: `session.auth_method = 'password'`, as the multi-factor routes do. A provider session answers 403 `password_session_required`.
- **The task that adds the single sign-on provider setup screen:** validate the issuer host (refuse private and link-local addresses), cache discovery and signing keys per issuer for a few minutes, limit provider response sizes, and consider an allowed email domain per provider.
- **Every later task that suspends or archives a membership, disables an account, archives a campus, or changes an assignment's scope:** go through `keepingRoleManager` so a school never loses its last role manager. The guard does not yet treat a disabled account as a non-holder.
- **Every later phase that adds permission keys:** append them to `PERMISSIONS`; the test that pins the Phase 0 key list (`access-mfa.int.spec.ts`, "defines the Phase 0 keys") must then be extended, which is plan-mandated, not a weakened test. Decide how the new keys reach each school's existing "Institution administrator" role (see "Decided for Ali").
- **The phases that add department and program tables:** add the foreign-key column to `role_assignment`, lift the `scope_not_available` refusal in the API and the database check, and make `Access.can` match that scope.
- **Whoever adds a custom-domain setting:** refuse a custom domain under the base domain.
- **Whoever adds read routes that operators can reach under a grant:** log those reads, and show each grant's first and last use on the grant list, so "every action under a grant is logged" covers reads as well as writes.
- **Whoever adds campus, custom-field or file write routes:** judge each one for operators under a grant (they hold `platform.campus.manage`, `platform.custom_field.manage`, `platform.audit.read`, `platform.file.read` and `platform.file.write`); nothing an operator does should outlive the grant without a school member seeing it.
- **Whoever adds a password-change route:** in the same transaction, mark the account's unused password-setup links used (or lock the account row first), so a link in flight cannot set a second password.
- **Every later module that uses events or jobs:**
  - A handler or job writes only through the `ctx` it is given, and awaits every `TenantDb.run` it starts. Work under another context, or work left running when the handler returns, is not part of the delivery (see Known gaps, Task 12).
  - When a job must exist if and only if a change is saved, publish an event in the change's transaction and enqueue the job from that event's handler. `Jobs.enqueue` called outside a handler is its own transaction.
  - Handler and job names share one registry. `event-dispatcher`, `job-runner`, `sign-in-throttle-cleanup` and `null` are reserved.
  - A handler removed or renamed in a release leaves its earlier events undispatched. Retire a handler only with a data step for its open events.
- **Hosting phase (worker):** run `apps/api`'s `worker` script's node command as the process itself, not through `npm run` or `pnpm run`, which end it on SIGTERM with no drain. Give it a stop grace period above 270 s (a 2-minute run limit plus a 150 s statement limit).
- **Every later module that owns files:**
  - Add the owner type to `FILE_OWNER_TYPES`, its own foreign-key column on `platform.file_object`, and the matching database checks, all in one migration.
  - Add owner-level permission checks. Phase 0 needs only a school-wide `platform.file.write` or `platform.file.read`.
  - Inside an event handler or job, call `FileStore.put` with a context of its own (a copy), so its rows commit on their own. Decide the lasting rule when the first job stores a file (see Known gaps, Task 13).
- **Hosting phase (files):**
  - The proxy in front of the API enforces the 25 MiB body limit itself and keeps its upstream connections alive. Without that, a client that asks to close the connection reads a reset, not 413, and nginx's default upstream settings would show it as 502.
  - Use a bucket with default encryption at rest.
- **Every later module that stores custom values (Phase 1 persons first):**
  - Store them only through the encrypting path (`CustomFields.prepare`, then `applyChange` in the write's transaction). Never store the result of `CustomFields.validate`: it returns sensitive values in plain text.
  - Add the entity to `CUSTOM_FIELD_ENTITIES` and to the database check in the same migration.
  - Before the first table with many rows that filters on custom values, decide how such a filter uses an index under row security (see Known gaps, Task 11).
- **Task 14 (integrations):** declare `credentials_enc` secret on `platform.integration_connection`.
- **Task 16 (web shell and CI):**
  - The `__Host-vsid` cookie needs HTTPS in browser tests.
  - Build the API in CI.
  - Make Vue template `eslint-disable` comments carry a reason.
  - Replace the empty `test:e2e` with Playwright.
- **Whoever builds membership suspension:** end that account's sessions at that school.
- **Whoever adds a password-change route:** add a password policy and a typed "account not found" error to `changePassword`.
- **Hosting phase:** a load-balancer health route needs a reviewed exception to host resolution.

## Phases

From the build order in section 10 of the architecture design.

| Phase | Name | State | Tag |
| --- | --- | --- | --- |
| 0 | Foundation | building (15 of 18 tasks done; Tasks 5A and 5B added) | |
| 1 | People and setup | not started | |
| 2 | Catalog and enrollment | not started | |
| 3 | Import engine, first version | not started | |
| 4 | Scheduling and attendance | not started | |
| 5 | Grades and progress | not started | |
| 6 | Billing | not started | |
| 7 | Student workspace and documents | not started | |
| 8 | Reporting and compliance | not started | |
| 9 | Aid and integrations | not started | |
| 10 | Outcomes | not started | |
| 11 | Course delivery | not started | |
| 12 | University pack | not started | |
| 13 | K-12 pack | not started | |
| 14 | Resources | not started | |

## Decided for Ali, to confirm

Decisions taken without waiting, under operating rule 2. Each names the alternatives and the commit.

- **Built-in accounting scope (default set by Ali, 2026-12-10):** student money only: chart of accounts, automatic journals, deposits and bank matching, period close, reports. No vendor bills, payroll or expenses. Alternative: a full general ledger with bills, payroll and expenses. (Phase 6 plan)
- **Orbund at CCI (default set by Ali):** VisionSIS runs beside Orbund and is loaded through the import engine; nothing writes to Orbund. Alternatives: a pilot with one program, or replacing Orbund on a date. (Phase 3 plan)
- **Regulators (default set by Ali):** assume ACCET, the California BPPE and the BVNPT. Refund and reporting rules are versioned rule packs, so others can be added. Alternative: wait for the confirmed list. (Phases 6 and 8 plans)
- **CourseKey (default set by Ali):** only the general attendance-source API; no CourseKey-specific code. Alternative: a CourseKey connector. (Phase 4 plan)
- **Two Task 5 tests changed in Task 5A without a separate commit.** Ali's decision that sessions are not audited reversed what they asserted. The change was inside `be72c9b`, not its own commit as operating rule 5 now asks; pushed history is not rewritten. The before and after are under Task 5B below. Alternative: none now (history is never rewritten).

### Task 5B: the two Task 5 tests changed in Task 5A, before and after

Both are in `apps/api/test/auth-session.int.spec.ts`. They changed in `be72c9b` (diff from `e113dff`) because Ali decided sessions are not audited row by row. A fixture in a third test also gained `account_epoch: '0'`, a value the new column requires; no assertion of that test changed.

**Test 1: "stores only a hash of the token, in the session and in the audit log"**

Before:

```ts
const audit = await query(fx.testDb.adminUrl,
  `select old_row::text as old, new_row::text as new from audit.change_log
   where table_name = 'platform.session' and new_row->>'account_id' = $1`, [ada.id]);
expect(audit.rows).toHaveLength(2);
const stored = JSON.stringify([sessions.rows[0]?.['row'], audit.rows]);
// then: the token in base64url, hex and base64 appears nowhere in `stored`
```

After:

```ts
const audit = await query(fx.testDb.adminUrl,
  `select table_name as "tableName", to_jsonb(e)::text as entry from audit.change_log e
   union all
   select table_name, to_jsonb(g)::text from audit.global_change_log g`);
expect(audit.rows.filter((entry) => entry['tableName'] === 'platform.session')).toEqual([]);
const stored = JSON.stringify([sessions.rows[0]?.['row'], audit.rows]);
// then: the token in base64url, hex and base64 appears nowhere in `stored` (unchanged)
```

- Before, it proved that the session row stores only the token's hash, that the school log held exactly two session entries, and that the token appeared in none of them.
- Now, it proves that the session row stores only the token's hash, that neither log holds any session entry, and that the token appears in no entry of either log: the whole of both logs, not just session entries.

**Test 2: "records the account as the actor of its session starting and ending"**, renamed **"records no audit entry when a session starts and ends"**

Before:

```ts
// sign in, then sign out (204), then read audit.change_log entries for platform.session of this account
expect(rows).toEqual([
  { action: 'insert', actor: `account:${ada.id}`, revoked: false },
  { action: 'update', actor: `account:${ada.id}`, revoked: true },
]);
```

After:

```ts
// the same sign-in, the same sign-out (204), the same query
expect(rows).toEqual([]);
```

- Before, it proved that starting and ending a session were audited, with the account as the actor. Through `revoked: false` and then `revoked: true`, it also proved that a session starts with `revoked_at` empty and that sign-out sets it.
- After `be72c9b`, it proved only that starting and ending a session leave no audit entry. It no longer read the session row, so it would also have passed if sign-out stopped ending the session; other tests (`auth-local` "sign-out revokes the session", `audit-global` "writes no audit row for sessions…") still caught that.
- Now, after Task 5B, its own commit restores the session-row checks: the row starts with `revoked_at` empty, sign-out sets it, and no audit entry is written.

**Review (fresh Fable reviewer, Task 5B):**
- Test 1: not weaker. The token check now covers every entry of both logs, and a probe confirmed it fails if session auditing returns.
- Test 2: narrowly weaker. It had lost the start and end checks on the session row, which are restored in their own commit.
- The fixture line `account_epoch: '0'`: not weaker.

- **Task 5B: app-callable database functions get their own schema, `app_api`.**
  - It holds only functions the app role may call: `end_account_sessions`, `change_account_password` and `set_account_status`. Each is one update statement, so each action makes one audit entry.
  - The `platform` and `audit` schemas stay owner-only, and their existing test is unchanged.
  - The app role can no longer update `session_epoch` or `password_hash` directly. It keeps direct update of `status` only because an existing test assertion needs it.
  - Alternatives: put the functions in `platform` and add a grant exception to that test, which would weaken it; or two statements per action, giving two audit entries.
  - Commit `98b6c01`.

- **Task 6: how encryption is called.** A school's cipher is resolved before the caller opens its transaction: `Crypto.forWriting(id)` gets or creates the key, `Crypto.forReading(id)` only reads and reports a missing key. Both return a handle whose encrypt, decrypt and blind index do no database work. The plan's `encrypt`, `decrypt` and `blindIndex` stay as shortcuts. The reviewer measured the plan's form freezing the API when called inside a transaction. Alternative: the plan's form only, with a written rule. Commit `6391330`.
- **Task 6: database connection wait limit of 5 seconds.** A request that cannot get a database connection within 5 s fails with a 500 instead of waiting for ever. Alternatives: no limit (the old behaviour, a silent freeze), or a longer limit. Commit `6391330`.
- **Task 6: reading never creates a key.** Decrypting for a school with no key reports "key missing" and writes nothing, so a lost key is never silently replaced on a read. Writing and blind-index search still create the key on first use, as the plan says. Alternative, safer still: create each school's key when the school is created and never afterwards; that changes the plan, so it waits for the school-onboarding work. Commit `6391330`.
- **Task 6: every key is derived with HKDF.** The master key never encrypts anything directly; separate keys, each derived with its own label, wrap school keys, encrypt global values, encrypt school values and make blind indexes. Alternative: use the master and school keys directly. Commit `6391330`.
- **Task 6: blind-index matching ignores spaces, dashes and invisible characters.** After Unicode NFKC and lowercasing, all whitespace, dash punctuation, the minus sign and zero-width characters are removed, so `123-45-6789`, `123 45 6789` and `123–45–6789` match. An empty result is refused. Alternative: remove only spaces and `-`. Changing this later means recomputing every stored index. Commit `6391330`.

- **Task 7: multi-factor is asked of everyone who has enrolled, not only where a school requires it.** A session needs a code when the school membership requires it (until Task 9, a `mfa_required` flag on the membership; then the role's `requires_mfa`) or when the person has confirmed an authenticator. Alternative: ask only where required. Commit `5abf85d`.
- **Task 7: a confirmed authenticator cannot be replaced by a signed-in person.** Enrolling again is refused (409) once confirmed; only a reset (Task 10) can replace it, and a database trigger enforces this for the app. Alternative: allow re-enrolment after a fresh code. Commit `5abf85d`.
- **Task 7: one accepted code per account per 30 seconds,** across all schools and devices (the RFC 6238 replay rule applied per account). Someone verifying two sessions in the same 30 seconds waits for the next code. Alternative: per session, which allows a code seen by an attacker to be reused at another school. Commit `5abf85d`.
- **Task 7: wrong codes share the password's attempt limit.** Five wrong passwords or codes in 15 minutes lock the email for 15 minutes. A password sign-in that still needs a code does not clear the count; only an accepted code does. Alternative: a separate limit for codes (see Known gaps). Commit `5abf85d`.
- **Task 7: each accepted code writes one entry in the global audit log,** because the last-used code step lives on the audited account row. Alternative: a separate unaudited table, which would need a new exception in the table-rules test. Commit `5abf85d`.
- **Task 7: sign-in attempts for one email are handled one at a time, and at most 4 attempts per API process use a database connection at once.** This closed a flaw where thousands of guesses sent together were all checked (also in Task 5's password sign-in). The password check runs inside the transaction that holds the email's lock; the rest wait in memory. Alternative: count each attempt as a failure first and check the password outside any transaction, which needs in-flight reservations that expire after a crash. Commit `5abf85d`.

- **Task 8: single sign-on accepts only tokens that say the email is verified.** The provider must send `email_verified: true`. Microsoft Entra ID usually leaves it out, so Entra sign-ins are refused for now. Alternatives: a per-provider setting "this tenant verifies email" set by the school, or linking the provider's own user id (issuer + subject) to the account after a first verified sign-in. Commit `055ec46`.
- **Task 8: the provider's issuer must match the stored one exactly.** Microsoft's shared issuers (`common`, `organizations`, `consumers`) and templated issuers are refused, so an Entra school stores its own tenant issuer. Alternative: accept the shared issuers with a tenant allow-list. Commit `055ec46`.
- **Task 8: accounts are matched by email.** The provider's verified email is matched to an existing account and membership; nothing is created. Alternative: match by issuer + subject after a first sign-in, which survives email changes. Commit `055ec46`.
- **Task 8: a provider sign-in counts as multi-factor verified, but cannot change the person's second factor.** Each session records how it was signed in (`password` or `oidc`); multi-factor enrolment and code checks need a password session, so a school's provider cannot change state the person's other schools rely on. Someone who only uses single sign-on needs a password session to set up a second factor. Alternative: let provider sessions manage multi-factor. Commit `055ec46`.
- **Task 8: login state between start and callback lives in an encrypted 10-minute cookie, not a table.** A replayed callback is stopped by the provider's single-use code and the expiry. Alternative: a server-side table marking each login state used. Commit `055ec46`.

- **Task 9: department and program scopes are refused until their tables exist.** The API answers 400 `scope_not_available` and the database refuses them, so no assignment ever points at a row that does not exist. Alternative: store an id with no foreign key now. Commit `a9c9c7e`.
- **Task 9: a check with no scope needs a school-wide grant,** and a school-wide grant satisfies every scope, including "own" for any id (the plan's rule). A campus grant satisfies only that campus. Alternative: let "own" checks pass only for the holder's own record even for school-wide holders. Commit `a9c9c7e`.
- **Task 9: multi-factor follows roles on every request.** A session needs a code when any live role assigned to the person at that school requires it, or when the person has confirmed an authenticator. Assigning such a role takes effect on the next request. A role may be set to not require multi-factor even if it holds staff-level keys; the design says staff need it, so a rule refusing that could be added. Commit `a9c9c7e`.
- **Task 9: a school cannot remove its last role manager.** Removing the key, archiving the role or archiving the assignment that would leave no live school-wide holder of `platform.role.manage` answers 409 `last_role_manager`. Alternative: allow it and recover with an operator. Commit `a9c9c7e`.
- **Task 9: role names are unique ignoring case,** normalised to Unicode NFC; blank-looking names and names with invisible format characters are refused. Alternative: case-sensitive names. Commit `a9c9c7e`.
- **Task 9: permission keys added by later phases do not reach existing schools on their own.** The starter "Institution administrator" role gets the keys that exist when the school is created. Each later phase must decide whether to add its keys to existing administrator roles (a data step) or leave it to each school. Commit `a9c9c7e`.

- **Task 10: under a support grant an operator holds a fixed short list of permissions,** `OPERATOR_PERMISSION_KEYS`: campus management, custom-field management, audit reading, and file reading and writing. Operators cannot manage roles, grants or integrations, so they cannot lock out the administrator or leave credentials behind. Keys added by later phases are denied to operators unless added to the list. Alternatives: every permission (the first ruling, dropped after review showed an operator could lock the administrator out), or a role the administrator chooses per grant. Commit `e8031a6`.
- **Task 10: operator sessions always need multi-factor,** and an operator with no grant gets the same refusal as a non-member. A revoked or expired grant ends the operator's access on the next request. Commit `e8031a6`.
- **Task 10: a grant stays live if the administrator who approved it is later suspended.** Alternative: end grants approved by a suspended member. Commit `e8031a6`.
- **Task 10: schools are created from the command line by operators** (`pnpm api operator:create-institution`), running as the database owner so the web app gains no power over global tables. New schools start with locale `en-US` and currency `USD` (the command has no flags for them). An administrator email that already has an account reuses it; if that account has a password, no setup link is printed. An operator account cannot be made a school's administrator. Commit `e8031a6`.
- **Task 10: password-setup links are single-use, last 24 hours, and stop working once the account has a password.** Issuing a new link (`pnpm api operator:issue-password-link`) ends the older ones. Commit `e8031a6`.
- **Task 10: a person's second factor is reset by an operator command** (`pnpm api operator:reset-mfa`), which also ends all their sessions. Operators read the global audit log with `pnpm api operator:global-audit`. There is no command yet to create operator accounts. Commit `e8031a6`.

- **Task 11: sensitive custom fields are write-only for now.**
  - No response ever returns their values.
  - Each value is encrypted with the school's key, so the field and the audit log hold only ciphertext. The plain text is padded to a multiple of 32 bytes first, so the length does not reveal a yes/no or choice answer.
  - Whether a field is sensitive cannot change after it is created, so stored values never switch between plain text and ciphertext.
  - Alternatives: return sensitive values to holders of a sensitive-read permission, with every view logged (a later phase); or let `sensitive` change, which would mix plain and encrypted values.
  - Commit `4c24ed5`.
- **Task 11: a field's key and type never change, and a key is never reused, even after the field is archived.** This way a stored value never changes meaning. Keys that name built-in JavaScript properties (`constructor`, `toString`, `__proto__` and ten more) are refused, because the request pipeline cannot carry them. Alternative: allow an archived key to be reused, which would mean clearing its stored values. Commit `4c24ed5`.
- **Task 11: updating custom values merges.**
  - A key left out keeps its value, and `null` clears it. The merged set is checked as a whole.
  - Values of archived fields are kept and still shown, except sensitive ones.
  - An update that changes nothing writes nothing and leaves no audit entry.
  - Alternative: each update replaces the whole set.
  - Commit `4c24ed5`.
- **Task 11: value rules.**
  - Text and long text are normalised to Unicode NFC and refuse control and invisible format characters. Long text allows line breaks and tabs, and turns Windows line endings into `\n`.
  - Numbers are standard double-precision numbers, documented as not for money or identifiers.
  - Dates must be real calendar dates.
  - A filter on a choice field with a value that is not an option answers 400 `not_an_option`, not an empty list.
  - Alternative: allow Windows line endings and invisible characters as sent.
  - Commit `4c24ed5`.
- **Task 11: operators under a support grant may create and change campuses and custom fields.** These are on their Task 10 list, and the audit log records them as `operator:<id>`. Commit `4c24ed5`.
- **Task 11: every route refuses a JSON body nested deeper than 32 levels,** with 400. Before this, a body about 2,000 levels deep crashed any route with a 500, including sign-in. Alternative: a higher limit. Commit `4c24ed5`.

- **Task 12: our own job queue, not pg-boss.**
  - Jobs live in the school-owned table `platform.job`, with row security and the audit trigger.
  - pg-boss keeps its queue in global tables with no audit trigger, and its connections set no actor, so the table-rules test refuses it. The design prefers a PostgreSQL-backed queue.
  - Alternative: pg-boss, plus an exception in the table-rules test, which only Ali can allow.
  - Commit `47fe488`.
- **Task 12: each event handler and each job runs exactly once, by construction.**
  - The runner opens a transaction for the handler's context and makes it that context's "ambient" transaction. Every `TenantDb.run` the handler makes with the same context joins it through a savepoint.
  - The delivery row (or the job's done status) is written in that same transaction, so the handler's changes and the record that it ran commit together or not at all.
  - A context that was ever ambient can never open a transaction of its own again. Runs that overlap, or a run still open when its parent ends, make the whole transaction fail.
  - HTTP requests never get an ambient transaction.
  - Alternatives:
    - at-least-once delivery, marked after success, with every handler idempotent;
    - an explicit transaction parameter on handlers and on services.
  - Commit `47fe488`.
- **Task 12: an event's subscribers are fixed when it is published.**
  - The event records the handler names subscribed in the publishing process. It counts as dispatched once each of them has a delivery row.
  - A handler added later does not receive earlier events. A worker that lacks one of the handlers delivers the others and leaves the event.
  - There is no delivery order.
  - Alternative: whatever handlers the worker has, which loses events silently while a release rolls out.
  - Commit `47fe488`.
- **Task 12: limits.**
  - Each handler or job run has 2 minutes; past that it rolls back and counts as a failure with code `timeout`.
  - Runner transactions end a statement after 150 s and an idle transaction after 150 s.
  - A delivery waits at most 5 s for another dispatcher's hold on the same event, then skips the event for that tick with no failure counted.
  - Events get 10 attempts and jobs 3, with a backoff of 30 s doubling up to 1 hour.
  - A job claim lasts 5 minutes.
  - Stored and logged failure codes are only a database error code, a Node error code or our own codes, and anything else becomes a class name or `unknown`, so messages and personal data never reach them.
  - Commit `47fe488`.
- **Task 12: `pnpm api` builds with SWC and runs the compiled code.** The old runner (tsx) emits no decorator metadata, so the worker could not start. The `apps/api` `worker` script runs the built code without rebuilding, for production. Alternatives: a separate script for the worker only, or a hand-wired worker. Commit `47fe488`.
- **Task 12: stale sign-in throttle rows are cleared by a database function the app may call,** `app_api.delete_stale_sign_in_throttle()`.
  - It takes no time argument and uses the database's own clock, so app code cannot clear a lockout early.
  - It deletes only rows with no failure in the last 15 minutes and no lock still on.
  - The worker runs it at start and then hourly.
  - The app role still deletes from no table. The pinned `app_api` list test gains this function in its own commit.
  - Alternative: a DELETE grant on the table, which the table-rules test refuses for global tables.
  - Commit `88c97f2`.
- **Task 12: migrations are `0015_events.sql` and `0016_sign_in_throttle_cleanup.sql`** (the plan said `0012`, which is taken). Commits `47fe488`, `88c97f2`.

- **Task 13: a file's owner is a foreign key.**
  - The plan's `owner_type` and `owner_id` stay, and each owner type also gets its own foreign-key column, with database checks that exactly the matching column is set and equals `owner_id`. Phase 0 owner types are `institution` and `campus`.
  - An upload to an owner that does not exist or is archived answers 404.
  - Alternative: the plan's link with no foreign key, which breaks "links are foreign keys".
  - Commit `41eef77`.
- **Task 13: uploads send the raw bytes, and only the upload route accepts a body that is not JSON.**
  - `POST /api/v1/files` takes `application/octet-stream` only, with the name, content type and owner in custom request headers.
  - The custom headers and that content type force a browser preflight that the API never answers, so a page on another address, including a sibling school's, cannot upload with someone's cookie.
  - Every other route still answers 415 to anything but JSON.
  - Alternatives:
    - `multipart/form-data`, which another page can send without a preflight;
    - a presigned upload straight to storage, which skips the server's size and hash checks.
  - Commit `41eef77`.
- **Task 13: the size limit is 25 MiB (26,214,400 bytes).** A larger declared length gets 413 before anything is written, and a chunked body gets 413 at the first byte past the limit. Nothing is held in memory. Commit `41eef77`.
- **Task 13: no database connection is held while bytes arrive.**
  - The row is written `pending` first, then the bytes are streamed under `<institutionId>/<fileId>` while the size and SHA-256 are computed. Only then is the row marked `stored`.
  - A failed or aborted upload is marked `failed` and is never downloadable.
  - Commit `41eef77`.
- **Task 13: file names are metadata only.**
  - A name is normalised to NFC, is 1 to 255 characters, and follows the custom-field text rules. It never appears in a storage key, a path, a log or a download link.
  - The content type must be a plain `type/subtype`.
  - Commit `41eef77`.
- **Task 13: download links.**
  - A link lasts 300 s by default and 3,600 s at most.
  - The local store gives a link on the school's own address, signed with HMAC under a key derived from the master key (`visionsis/v1/file-download-url`). It answers 404 for any bad, expired or foreign link.
  - The S3 store gives a presigned link that carries no name. Each object stores its own attachment disposition, content type and `private, no-store`.
  - Downloads always come as attachments, with `nosniff` and a sandbox content policy, so an uploaded web page can never run on a school's address.
  - Commit `41eef77`.
- **Task 13: file bytes are not encrypted with the school's key.** They rely on the storage's own encryption at rest. Alternative: encrypt each file with the school's key, which would rule out presigned downloads. Commit `41eef77`.
- **Task 13: operators under a support grant may upload files and get download links,** audited as `operator:<id>`. Commit `41eef77`.
- **Task 13: the migration is `0017_files.sql`** (the plan said `0013`, which is taken). Commit `41eef77`.

## Waiting on Ali

Nothing. Under operating rule 2, decisions go to "Decided for Ali, to confirm" instead.

## Decisions made while building

Answers from Ali:

- **Question 1, audit of global tables (answered 2026-12-10): yes.** Global tables get their own operator-only audit log, built as Task 5A, right after Task 5, test-first, and added to the Phase 0 plan. (plan commit, Task 5A)
  - A separate table `audit.global_change_log`, shaped like `audit.change_log` without `institution_id`, with no row security by school. Schools never read it; operators read it from Task 10.
  - Audited: `platform.account`, `platform.institution` and every later global table. The table-rules test gains a matching check.
  - Not audited row by row: `platform.session`. Sign-in success, failure and lockout are security events for a later task (see "Known gaps").
  - Secrets are never stored in the log: for `password_hash`, `mfa_secret_enc`, `wrapped_key` and any other secret column, the log records that the column changed, not its old or new value.
  - Fast-changing counters stay out of audited rows: sign-in failure counts live in their own unaudited table, `platform.sign_in_throttle`.
  - The actor comes from the same `app.actor` setting (`account:<id>`, `operator:<id>`, `system:<job>`, `anonymous`). A change with no actor is refused.
- How the answer was applied where the repository differs from the question's wording:
  - There is no `platform.institution_domain` table. The custom domain is a column of `platform.institution` (Task 4), so it is audited with the institution.
  - `platform.institution_key` (Task 6) holds `institution_id`, so it is a school-owned table, audited in `audit.change_log`. The "never store secrets" rule is applied to both logs, so `wrapped_key` is recorded only as "changed".
  - `platform.session` is a school-owned table with forced row security (pre-flight ruling). It keeps row security and loses only its audit trigger. This is the second written exception to the audit trigger, after the audit log itself.
  - The answer said the app role may insert into the global log. Task 5A goes one step stricter, as Task 3 did for the school log: the app role can neither read nor insert, and only the database trigger writes entries, so application code cannot forge an audit entry. Everything is still recorded.
  - Two more tables have no global audit trigger, named in the plan: `platform.sign_in_throttle` (the unaudited counter table the answer asked for) and `platform.schema_migration` (the migration runner's own bookkeeping).
- **Ali accepted the global audit decisions above (2026-12-10)**, including that only the database trigger writes the global log. He added three follow-ups:
  1. **Ending sessions across schools.** A password change, a multi-factor reset, an administrative account lock or "sign out everywhere" must end every session the account has, at every school. This is built in Task 5A, as Ali's second option: a check on every request.
     - The account gets a counter (`session_epoch`) that only goes up, and each session records its value at sign-in; every request refuses a session whose value is behind the account's. (A first version compared timestamps; review showed a sign-in in flight with the old password could outlive the change, so it became a counter. See Task 5A below.)
     - No database function crosses the per-school row protection.
     - Test: a person signed in at two schools changes their password, and the other school's session is refused.
     - The temporary lockout after five wrong passwords does not end sessions, because then anyone could sign a person out everywhere by guessing wrong five times. A disabled account is already refused at every school.
  2. **Sign-in throttle keyed on the submitted email.** The email is normalised (trimmed and lowercased), whether or not an account exists, so unknown emails are throttled the same way and the response never reveals which emails are real. Test: five failures for an email with no account give the same result and the same path, one password check per attempt, as for a real one. Built in Task 5.
  3. **Custom domain as one column:** recorded under "Known gaps", no change now.
- **Ali's notes on the sign-in throttle (2026-12-10):**
  - The throttle stores only the SHA-256 of the normalised email, never the address, so the table holds no list of addresses, including those of people with no account. The tests are the same, plus one: no throttle row contains the submitted email. Built in Task 5.
  - The missing per-address request limit is recorded under "Known gaps".

Phase 0, decided before Task 1 (plan pre-flight):

- Work happens on `main`, pushed after every task, as the kickoff prompt asks. (no commit)
- Task 1 also sets up Prettier, Kysely type generation with a staleness check (`pnpm db:types:check`) and the typed config object, as CLAUDE.md requires. (`812c69b`)
- `0001_roles.sql` runs as a superuser and always resets role attributes (`visionsis_app`: login, no superuser, no bypass of row security, no inherit; `visionsis_migrator`: no login). Later migrations run as `visionsis_migrator`, so it owns every object. The app role's password is never in the repository; tests set a random one. (`812c69b`)
- Every tenant table gets an `id uuid` primary key generated by the database, including tables the plan lists without one (`institution_key`, `role_permission`, `event_delivery`), so audit always has a row id. (Tasks 3, 6, 9, 12)
- `platform.session` is a tenant table with forced row security, looked up after the institution is resolved from the address, not a global table. The design requires row security on institution-owned rows. (Task 5)
- ~~`platform.institution_domain` is a tenant table read through a narrow database function.~~ Replaced after Task 3: the table-rules test now allows only the isolation policy, so that route is closed. Instead, a school's optional custom domain is one unique column `custom_domain` on the global `platform.institution` table, like its subdomain slug. The design (6.1) gives each school "a custom domain as an option". There is no separate domain table, no exception to row security, and the meta-test stays strict. A school needing several custom domains would need a later change. (Task 4)
- Encryption creates an institution's key inside `TenantDb.run` with actor `system:crypto`. (Task 6)
- The event dispatcher lists institutions through `SystemDb`, then reads each institution's outbox inside `TenantDb.run`, with no bypass of row security. (Task 12)

Task 1:

- TypeScript is pinned to 6.0.3, not the newest 7.0.2, because typescript-eslint 8.75 supports only TypeScript below 6.1. Move to 7 when it does. (`812c69b`)
- Line endings are LF for every file (`.gitattributes`), because Windows checkouts otherwise break the format and type checks. (`812c69b`)
- Generated database types keep schema-qualified names for tables outside `public` (for example `platform.campus`). (`812c69b`)
- The module-boundary check also covers `import type` and forbids circular imports. (`812c69b`)

Task 2:

- IDs are branded types (`InstitutionId`, `AccountId`) made only by a validating parse, so the request context does not take plain text as the plan showed. CODE-RULES section 4 requires branded IDs. (`cc9042b`)
- `SystemDb.run` clears the institution and actor settings at the start of every run, so a connection left with a school setting cannot leak into system queries. A lint rule allows only the two database classes to touch those settings. (`cc9042b`)
- The database factory requires an error handler. Every pooled connection reports a dropped connection once, whether idle or in use, and the process keeps running. (`cc9042b`)
- Extra constraints the plan leaves open: a school's slug is a lowercase web-address label, currency is three capital letters, status is `active` or `suspended`, and JSON settings columns must hold objects. (`cc9042b`)

Task 3:

- The app role can read the audit log but never write to it. Only the database trigger writes it, as the migrator role, so the app cannot forge or alter audit history. The plan said "insert-only for the app"; this is stricter. (`eb415bd`)
- The audit trigger refuses to change a row's `id` or move it to another school, so a row's history can never be split. It refuses an actor that is empty or only whitespace. (`eb415bd`)
- The table-rules test finds every table with an `institution_id` column on its own and fails if it finds none. Beyond the plan's four checks, it also requires the isolation policy to be the only permissive policy, and that the app cannot truncate or create triggers. The only exception is the plan's: the audit log has no audit trigger. (`eb415bd`)
- `0001_roles.sql` was edited after it was first committed, to let the migrator role create schemas. No real database existed yet. From the first real deployment on, applied migrations are never edited. (`eb415bd`)

Task 4:

- A school's custom domain is the unique `custom_domain` column on `platform.institution` (migration `0004_institution_custom_domain.sql`), as decided after Task 3. (`7cdf657`)
- The school is found from the `Host` header only, and only when there is exactly one: port removed, lowercased, a trailing dot refused, forwarded-host headers never read. An exact `<slug>.<base domain>` or an exact custom domain of an active school matches; anything else is 404 `{ error, message }`. Addresses under the base domain match by slug only, so a custom domain can never take over another school's address. (`7cdf657`)
- Request and response classes use class-validator and class-transformer, not nestjs-zod, because nestjs-zod does not support NestJS 12 yet. Unknown properties are refused with 400. Response classes are built from their fields; a request class's constructor only assigns its parameters. This binds every later route. (`7cdf657`)
- Request bodies must be JSON; any other body type gets 415 in the standard error shape. This protects the sign-in cookie (Task 5) from cross-site form posts. File uploads (Task 13) will need a reviewed exception for their route. (`7cdf657`)
- The API creates its own HTTP server so that a request with no Host header gets the standard 404. It does not use NestJS's built-in HTTPS or close-on-shutdown options; HTTPS is expected to end at the proxy in front of the API. (`7cdf657`)
- SWC compiles the API and the tests, because NestJS needs decorator metadata. `PORT` joins the config (default 3000). An unexpected error, a database error included, returns 500 with no detail; the log gets the method, the path without its query string, and the stack, never the body. (`7cdf657`)

Task 5:

- Sign-in accounts live in the global `platform.account` (email compared without regard to case, password hash, multi-factor secret, operator flag, status `active` or `disabled`). A membership links an account to a school and is row-protected by school, with status `active` or `suspended`. (`feb1edc`)
- Sessions are row-protected by school and read only after the school is known from the address, so a session from one school is invisible at another, inside the database as well as in code. A session can exist only for a member of that school (composite foreign key). (`feb1edc`)
- The sign-in cookie is `__Host-vsid` (the plan said `vsid`). The prefix makes the browser keep it for exactly one address. It is httpOnly, Secure, SameSite=Lax, Path=/ and lasts 12 hours. It carries a random 256-bit token; the database stores only the token's SHA-256, never the token, because audit rows copy whole rows. Every sign-in issues a new token. (`feb1edc`)
- Every refused sign-in (unknown email, wrong password, not a member, suspended, disabled, locked) gets the same 401, with identical headers, and runs exactly one password check, so responses and timing do not reveal which emails exist. Passwords are hashed with argon2id. (`feb1edc`)
- Sign-in throttle, following Ali's notes:
  - It is keyed on the SHA-256 of the trimmed, lowercased email, whether or not an account exists, and stores no address.
  - Five failures within any 15 minutes lock that email for 15 minutes.
  - A correct password without membership neither counts nor resets; a success resets.
  - The count is updated in one statement, so simultaneous attempts are counted correctly. (`feb1edc`)
- Control characters inside an email are refused with 400 before any password check. Spaces, tabs and line breaks at either end are trimmed, as the normalisation says. (`feb1edc`)
- Every API response carries `Cache-Control: no-store`, because responses hold personal data. (`feb1edc`)
- "Who made this change" has helpers for each kind (`account:<id>`, `operator:<id>`, `system:<name>`, `anonymous`). The audit trigger now also refuses any actor with characters other than visible ASCII (migration `0006_actor_format.sql`). (`feb1edc`)
- Until Task 7 and Task 9, sign-in never asks for multi-factor and `/auth/me` returns no permissions. (`feb1edc`)
- Migration numbers in the plan are names, not reservations: each task takes the next free number (Task 5A is `0007`, Task 5B `0008`, Task 6 `0009`). (no commit)

Task 5A:

- The global audit log `audit.global_change_log` records every insert and update on `platform.institution` and `platform.account`, with who made it. The app role cannot read it, write it, or run the function that writes it; only the database trigger writes it, so application code cannot forge an entry. (`be72c9b`)
- Secret columns are declared when a table's audit is set up (`platform.enable_global_table(t, secret_columns)`, `platform.enable_tenant_table(t, secret_columns)`). A secret's value never enters either log; the log records only that it changed. Declared now: the account's `password_hash` and `mfa_secret_enc`. Re-running the set-up with a list that drops a declared secret is refused, so a mistake cannot start logging hashes. (`be72c9b`)
- The table-rules test now also covers every global table. It allows only the plan's exceptions: `platform.session` (keeps row protection, no audit trigger), `platform.sign_in_throttle`, `platform.schema_migration`, and the audit tables. Any column named like a secret (`*_hash`, `*_enc`, `wrapped_*`, or containing `secret`, `password`, `token` or `private_key`) must be declared secret. (`be72c9b`)
- Ending sessions at every school uses a counter, not a time. The account's `session_epoch` goes up by one on a password change, on "end all sessions", and when the account is disabled. Every session stores the value at sign-in, and a session whose value no longer matches is refused. Sign-in reads the password and the counter together, so a password change during someone's sign-in with the old password always ends that new session. The counter can never go down, for any database role. (`be72c9b`)
- Writes to global tables need a named actor: `SystemDb.run(fn)` stays for reads, and writes go through a path that takes an actor. A write with no actor is refused. (`be72c9b`)
- Two Task 5 tests asserted that a session's start and end were audited. Ali's answer removed session auditing, so they now assert there is no audit entry; the check that the sign-in token is stored nowhere covers both logs. The kickoff asks to stop before changing a test; this was treated as covered by Ali's decision and reported to him. (`be72c9b`)
- The audit trigger checks who made a change in one shared database function used by both logs. (`be72c9b`)

## Not verified

- The CI workflow (`.github/workflows/ci.yml`) has not been seen running on GitHub yet; all checks pass locally.
- The API build (`pnpm --filter @visionsis/api build`) and a boot of the built API were checked by hand in Task 4; CI does not build it yet.
- The argon2 library loads its prebuilt binary on this Windows machine. The deployment platform is not chosen yet, so it is not checked there, and the build has no compile fallback.
- Response timing was checked as the same steps and one password check on every refusal path, not by measuring time.
- Single sign-on was tested only against a local mock provider written from the OpenID Connect specifications: not verified against the live vendor (Microsoft Entra ID, Google).
- The pool wait limit's test uses a 200 ms limit with a 2 s margin; it passed 20 of 20 runs under load here, but a very slow CI machine is where it would fail first.
- The worker's stop on SIGTERM (finish the work in hand, start nothing new, exit 0) was checked with `docker kill --signal SIGTERM` on a Linux container, not under a real orchestrator. On Windows, SIGTERM ends the process at once, with no drain.
- The S3 file store was tested only against SeaweedFS (`chrislusf/seaweedfs:4.57`) in a container: not verified against the live vendor (AWS S3). It is also not checked whether AWS CloudTrail data events record the upload's `Content-Disposition` header, which holds the file name.
- The local file store's modes (`0o700` directories, `0o600` files) are not observable on Windows, and no test checks them.

## Known gaps

Deferred small findings from Task 1 review, to be triaged in the Phase 0 whole-phase review:

- A bare `<!-- eslint-disable -->` comment inside a Vue template is not required to carry a reason. Must be closed before the first real screens (Task 16).
- The pre-existing-role test checks only two of the attributes it sets up.
- `pnpm migrate` does not load `.env`; the error from a failed migration does not name the file; no lock against two migrations running at once.
- `pnpm test:e2e` is an empty placeholder until Task 16 replaces it with Playwright.
- The CI workflow does not limit its token permissions.

Deferred small findings from Task 2 review:

- The app role can set its own `id` and `created_at` on insert; column-level grants would make database-generated IDs a rule, not a default.
- Any tenant transaction can update any row of the global `platform.institution` table. Revisit with the operator tier (Task 10).
- Nothing yet stops code importing the raw database pool directly; a boundary rule could limit it to `TenantDb` and `SystemDb`.
- An institution ID written in capital letters is accepted without being lowercased.
- Time zone and locale values are not checked against valid names.
- The lint rule on the institution setting catches accidents only, not deliberately disguised code.

Deferred small findings from Task 3 review:

- ~~The audit log stores whole rows. Before encrypted columns exist (Tasks 6, 7, 14), decide whether they are left out of audit rows.~~ Decided by Ali's answer to question 1: secret columns are recorded only as "changed", in both logs (Task 5A).
- A delete by the migrator role or a superuser is not audited (the app role cannot delete at all). Decide with the controlled hard-delete operation the design describes.
- Actors should get a strict format (`account:<id>`, `operator:<id>`, `system:<name>`, `anonymous`) when Task 5 defines them; today some unusual Unicode spaces would pass the "not blank" check. Task 5 adds actor helpers and makes the trigger refuse anything but visible ASCII; a strict `account:<uuid>` database rule would have meant rewriting the plan's audit tests, so it is not added.
- The table-rules test does not look at materialized views.
- Audit row IDs are checked as UUIDs but are not a branded type.

Deferred small findings from Task 4 review:

- An error's stack, which is logged, includes the error message; some database messages quote the rejected value, which could be personal data. Decide in the phase review.
- The no-Host 404, JSON-only bodies and the removed `X-Powered-By` header depend on `main.ts` passing the API's HTTP adapter; no test starts `main.ts` itself. One shared app factory would close that.
- A request whose path cannot be decoded, or whose body is malformed or too large, is answered (400, 413) before the school is checked. Known and unknown addresses get the same answer, so nothing leaks.
- A bodiless POST sent with chunked encoding and no content type gets 415. Browsers send an empty POST with a zero length, so this matters only for streaming clients.
- Body keys `__proto__` and `constructor` are dropped silently instead of refused.
- Nothing checks that a route returns its declared response class.
- A deliberate 503 error would be answered as a generic 500.
- Small duplication: the port range (config and host parsing) and the query-stripping line (app and error filter).
- Tests and the build read SWC settings from different files.

From Ali's answer to question 1 and his follow-ups:

- Sign-in success, failure and lockout are not recorded as security events yet. They are not row changes, so neither audit log holds them. A later task adds a security event log.
- One custom domain per school: `custom_domain` is a single column on `platform.institution` (Task 4). Several domains per school would need a separate table later. (Ali's follow-up 3)
- The sign-in throttle keeps one row per distinct email ever submitted, including emails with no account. It stores only a SHA-256 of each email, never the address. Since Task 12 the worker deletes stale rows hourly, so it no longer grows without limit.
- The sign-in routes have no request limit per network address. Anyone can add throttle rows by submitting random emails, and can lock a real person out for 15 minutes by failing five times with their email. Task 12's cleanup handles the growth. A per-address request limit on the sign-in routes is still missing: first hardening pass.
- The throttle's email hash has no key, so someone holding a copy of the table could test a list of guessed addresses against it. A keyed hash (HMAC with a server secret, after Task 6 adds keys) would close that; decide in the same hardening pass.

Deferred small findings from Task 5 review:

- The `__Host-` cookie needs HTTPS, so Task 16's browser tests against `*.test.local` must run over HTTPS or use another reviewed set-up.
- An account stored with an email that has non-English capital letters (for example `İpek`) can be refused when typed exactly as stored. Task 10 must store accounts with the same normalised email the sign-in uses.
- When a school suspends a membership, that person's sessions there are refused, but they work again if the membership is restored. Whoever builds membership suspension should end those sessions. (Task 5A covers a disabled account.)
- The type of `import.meta.glob` is visible to all API source because one TypeScript project covers source and tests; a separate test project or a lint rule would close it.
- Some validation messages name the wrong rule (a number as email says "must not contain a control character"; a missing password names the length limit).
- The throttle's concurrency test checks the responses and the lock but not the stored row; a manual probe confirmed the row.
- `apps/api/test/helpers/auth.ts` is 268 lines; split the cookie and HTTP helpers on the next addition.

Deferred small findings from Task 5A review:

- The app role can raise an account's session counter to its maximum value. Sign-in still works, but password changes and "end all sessions" then fail until the table owner resets it. No application code does this; the counter rule could allow only "same or one more". Decide in the phase review.
- `RequestContext.actor` is plain text; only global writes use the checked actor type. Tests of the database refusals need raw text.
- `changePassword` accepts any password and throws a plain error for an unknown account. It needs a password policy and a typed error before a route calls it.
- Renaming a secret column needs its audit trigger dropped first, on purpose.
- Some files are near or over 300 lines (`0007_global_audit.sql`, `audit-functions.int.spec.ts`, `audit-global.int.spec.ts`, `helpers/auth.ts`, `table-rules.int.spec.ts`); split on the next addition.
- The app role may insert session rows directly with raw SQL (it must, to sign people in); only the application decides their values.

Deferred small findings from Task 5B review:

- The app role can still update an account's `status` directly with raw SQL. Disabling and then re-enabling that way does not end the account's sessions; going through `AccountService` does. An existing test assertion needs the direct update, so revoking it would mean changing that test. Proposed fix for the phase 0 hardening pass, changing no assertion: a database trigger that adds one to the session counter whenever status becomes `disabled`.
- `app_api.change_account_password` accepts an empty (null) hash, which removes the password and ends sessions. `AccountService` never passes one; a one-line guard would refuse it.
- No test covers bad arguments to the `app_api` functions; the table's own checks refuse them.
- The counter-back test still accepts either refusal message for the app role. Newer tests pin `permission denied`; tightening it would need its own commit.

Deferred small findings from Task 6 review:

- The rule "resolve a cipher before the transaction" is written in comments only. Calling a `Crypto` database method inside a transaction on a school's first use, while holding its institution row, still waits for ever (the pool limit cannot reach it). Possible fixes: a lock timeout on the key insert, or `TenantDb` and `SystemDb` refusing a nested run.
- A lost key is replaced by the first write or blind-index search (see "Decided for Ali": create keys with the school instead).
- No test pins the 5 s default wait limit; pool test (b) skips releasing its connection when an assertion fails, so a failure shows as a 120 s timeout.
- A pool wait failure is reported as 500; 503 would say more. `connectionTimeoutMillis: 0` means "no limit" in pg; the option's comment does not say so.
- Values are bound to the school only, not to a field; random nonces with no key rotation path (safe at school volumes).
- `master-key.spec.ts` repeats an 8-line helper that could live in `test/helpers/master-key.ts`.

Deferred small findings from Task 7 review:

- Bodiless state-changing requests (`mfa/enroll`, `sign-out`) are not covered by the JSON-only rule. A page on a sibling school address (same site) can replace a person's pending enrolment or sign them out. First item for the hardening pass: refuse unsafe methods whose `Origin` or `Sec-Fetch-Site` shows another origin.
- Enrolment has no rate limit; each call writes a permanent global audit entry. Belongs with the per-address request limit.
- Four wrong codes every 15 minutes never lock (the window trails). A longer or growing lock for codes would help.
- A password sign-in at a school that does not require multi-factor clears failures counted for codes at another school (only for an account with a pending, unconfirmed authenticator). A separate code throttle key would close it.
- First enrolment needs only the password, or only a live session. Whoever has either first can enrol their own authenticator; an enrolment invite or re-entering the password would close it.
- The app role can, with raw SQL, push `mfa_last_step` to its maximum (every later code refused until the owner repairs it) or confirm a pending enrolment without a code. Same class as the session counter gap; an `app_api` function for verify would close it.
- A lock that lands between verify's lock check and its commit does not undo the verified session.
- Refusals differ in work (a locked email answers 2 to 3 ms sooner than an unlocked one); this shows whether an email is locked, not whether an account exists.
- The gate of 4 is per process (N processes use up to 4N connections), its queue has no size cap, it costs about a fifth of peak sign-in speed, and a code check waits behind queued password checks (9 s behind 500 sign-ins measured).
- Two gate tests suggested by the reviewer, both test-only: a unit case for a gate that counts a handed-over place as free, and a held-check test that catches a gate placed inside the transaction.
- A few minor guards have no test: `expires_at > now` in the session mark, the lock re-check in sign-in's multi-factor branch.

Deferred small findings from Task 8 review:

- Discovery and the provider's signing keys are fetched on every sign-in (up to three requests of 10 s each per callback); provider responses have no size limit. Cache and limit before a real school goes live.
- An `https` issuer may be any host, including private addresses; validate it in the provider setup screen.
- No allowed email domain per provider: with Google, a client open to any Google account lets any verified Google address sign in if it matches an account and membership.
- Two database rules of `session.auth_method` (its check constraint and the app role having no update on it) are not pinned by a test; the code fails closed without them.
- The `iat` age check uses the clock reading taken before the provider requests (at most about 30 s wider). An unreachable provider logs `TypeError` with no code.
- The login-state cookie shares the global encryption key with multi-factor secrets; its strict parser refuses anything else, but a purpose label in the bound data would be cleaner. The redirect address never carries a port.

Deferred small findings from Task 9 review:

- The database does not refuse un-archiving (`archived_at` set back to null) by the app role, nor assigning an archived role or archived campus (the API answers 404 and such rows never count). Same for earlier archived tables.
- Which non-ASCII role names count as case twins depends on the database locale; pinning `collate "pg_c_utf8"` in the unique index and the seed would fix it (checked on PostgreSQL 18).
- The last-manager guard counts a holder whose account is disabled.
- The insert grants on `role_permission` and `role_assignment` are not pinned by a test.
- Two roles swapping names at the same moment can answer 500 (deadlock detected), about 5 in 40 tries; present since the first version.
- The seed matches starter roles by name: a school that renamed a starter role gets it back if the seed runs again (it runs once, at school creation).
- `AuthGuard` and the permission guard read in two transactions: a role granting the route's key and requiring multi-factor, assigned in the milliseconds between them, lets one request through unverified.
- Listing a role's assignments has no limit; a `__proto__` or `constructor` property in a request body is dropped silently by the validation pipe instead of refused; `setMfaRequired` in the test helpers keeps a boolean flag; `platform/access` and `platform/auth` import each other at folder level (no file cycle).

Deferred small findings from Task 10 review:

- No command creates operator accounts; tests make them with SQL. An account can still be both an operator and a member if made so by SQL or flagged later; a database rule would close it.
- Password setup has no per-address limit (the token is 256 bits). The password policy still accepts some invisible characters (braille blank, combining marks, variation selectors, private-use).
- The command line still accepts emails in full-width letters, names of only Hangul fillers, and slugs such as `static`, `cdn`, `auth`, `login`, `support`, `status`; time zones are stored as Node's ICU names them (`Asia/Calcutta`).
- The master-key check trusts the first school key it finds: after a first school made under a wrong key, the right key would be refused. There is nothing to check against for the very first school.
- Issuing a link and using one lock rows in opposite orders, which can end the command with "deadlock detected" (nothing half-done). A password change committing while a link is in use is not seen by the link's check.
- The new school's key is audited as `system:crypto`, not `system:create-institution`. The grant list has no paging. The app role can still update any row of the global `platform.institution` table; revoke it in the hardening pass if nothing needs it.
- Test gaps: the `operator:<id>` actor on school tables is not pinned through a request; the link-use rule "no password yet" lost its pin in the last change; no test applies migration 0013 over existing sessions; `operator-cli.int.spec.ts` is 307 lines; one unit test imports a deep NestJS path.

Deferred small findings from Task 11 review:

- **The custom-values index is not used by the app.** Under row security, PostgreSQL cannot use the GIN index on `custom_values`, because `jsonb_contains` is not marked leakproof. A campus filter therefore reads all of the school's campuses. That is fine at a handful of campuses. It must be decided before the first table with many rows that filters on custom values (Phase 1 persons). The options:
  - a database function, owned by a role that bypasses row security, that applies the school test itself;
  - marking `jsonb_contains` leakproof in a migration. It works, but it changes a system function and is not carried by dump and restore.
  The index test proves index use only as the table owner, and says so.
- **Text values refuse U+200C and U+200D** (zero-width non-joiner and joiner). Persian and Indic text and emoji sequences need them. Hardening: allow them between letters.
- `CustomFields.validate` returns sensitive values in plain text (see "Carry into upcoming tasks").
- The code-level school filter in three queries cannot be told apart from row security by any test. Row security alone keeps schools apart; the design asks for both.
- The app role can un-archive a field or a campus with raw SQL (same as Task 9).
- The custom-value filter's length limit (20,000) cannot be reached: Node answers 431 first. Harmless.
- An option sent with an extra key named `constructor` is accepted, and the key is dropped.
- Reading custom values from the raw body relies on the order of a protected step inside NestJS's validation pipe. A unit test runs the real pipe, so an upgrade that changes the order fails that test.
- Small items:
  - a stale header comment in `custom-fields-database.int.spec.ts`;
  - the `customValue` description does not say that a value that is not an option answers 400;
  - two tests hold invisible characters as literal text instead of escapes.

Deferred findings from Task 12 review:

- **No alert** when an event stops after 10 attempts or a job fails for good. Both stay visible in their tables, but nobody is told.
- **No retention.** Outbox events, delivery rows and jobs, and their audit rows, are kept for ever.
- **Idle cost per school.** Each worker tick runs about three short transactions per school, even with no work. Fine for a few schools; revisit before many.
- **Work a handler does not wait for.** If a handler returns while a `TenantDb.run` it started is still open, that run's first writes commit with the delivery. Natural fix, in line with the rest: the runner refuses to commit while a joined run is open.
- **Writes under another context.** A handler that writes under a context other than its own makes a separate transaction, outside the delivery.
- **A statement queued just before a runner transaction closes** can still reach the connection after COMMIT or ROLLBACK. Row security refused it in both probes, so school tables are safe; a global-table write would not have that guard.
- **A job that lost its claim** to another runner is recorded as one failed attempt, with a false warning. It does not run twice.
- **Test and naming gaps:**
  - no test pins the closing flag on the commit path;
  - the refusals of a broken runner transaction are plain errors, recorded with code `Error`;
  - two equivalent mutants survive in the claim-lost branch.
- **During a release roll-back**, an old worker keeps a list of the events it reported as missing a handler. The list only grows, and it is sent with each school's query on each tick.
- **`pnpm api` deletes and rebuilds `dist` when it starts,** so running it while a server runs from `dist` rebuilds under that server.
- **A handler that runs about 2 minutes and then starts a long statement** can hold its transaction for about 270 s, still under the 5-minute job claim.

Deferred findings from Task 13 review:

- **Not built yet:**
  - virus and malware scanning;
  - encryption of file bytes with the school's key;
  - a route to list files, and one to archive them;
  - quotas per school.
- **No cleanup of failed uploads.** `pending` and `failed` rows and any objects they left wait for a cleanup job.
- **An oversized upload from a client that asks to close the connection** ends in a reset, not 413. After an early 413 the server reads and drops the rest of the body until Node's 300 s request timeout. The hosting rule (a proxy body limit) covers both.
- **`FileStore.put` called inside a handler's own transaction** holds a connection while bytes stream. If the handler then fails, the object is left with no row.
- **A stored file whose bytes are missing from the local store** answers 500, logging ids only.
- **A few malformed download links** (a doubled or overlong parameter, an id that is not a UUID) answer 400 instead of 404. Nothing secret depends on that answer.
- **The upload's owner check compares ids as text,** so a context holding an upper-case institution id would refuse an owned upload. No caller builds one; this is the same gap as Task 2's upper-case ids.
- **Test gaps:**
  - the data listener in the drain has no test of its own;
  - a failing drain test waits out its 120 s timeout instead of failing at once;
  - a directory that already exists keeps its old mode.
