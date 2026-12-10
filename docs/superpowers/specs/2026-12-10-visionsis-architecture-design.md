# VisionSIS architecture design

Date: 2026-12-10
Status: approved by Ali on 2026-12-10, with the choices recorded in section 17
Scope: the overall architecture, the shared foundation, the module map and the build order. Each module gets its own design document before it is built.

Lines marked **(Ali)** are decisions Ali made. Lines marked **(call)** are choices made in this document that Ali has not yet confirmed.

## 1. Intent

VisionSIS is a new student information system, designed from scratch. **(Ali)**

Ali runs Orbund SIS at California Career Institute (CCI) and finds it illogical in design, operations and flows, especially in fees, tuition, payments and student data. He wants something bigger, more logical and nicer, that any kind of school can adopt, and that can take in a school's old data from whatever system it used before. **(Ali)**

Orbund is a reference for what an SIS must cover. Nothing from its screens, wording, flows or table design is reproduced. **(Ali)**

## 2. Goals, non-goals, anti-goals

### Goals

1. One system that can serve every institution type: K-12, career and vocational, colleges, universities, continuing education. **(Ali)**
2. Multi-institution from day one. CCI is the first institution. **(Ali)**
3. A smart import engine that reads any exported database, whatever its table structure, and maps it into VisionSIS with a person approving the mapping. **(Ali)**
4. Fees, tuition, payments and student data that are correct, explainable and auditable. **(Ali)**
5. Each school configures its own rules, automation and reports without the vendor. **(call)**
6. A documented API and event stream, so a school always has access to its own data. **(call)**

### Added to the first release by Ali

These were first proposed as later work. Ali moved them into the first release. They are built after the core phases so that CCI has a usable system first (see section 10).

- Course delivery: assessments, discussions and course content.
- K-12 screens: parent and guardian access, homerooms, discipline, daily attendance.
- University screens: degree audit, student self-registration.
- Library, equipment and inventory.

### Still outside the first release

- Native mobile apps. Ali: for the future. The web app must work well on a phone.
- In-house packaging of federal financial aid. An aid servicer is connected first. **(Ali)**
- A full admissions CRM. CCI uses Dynamics 365 for that; VisionSIS takes applicants in through its API. **(call)**
- Online course shop, HR and payroll. **(call)**

### Anti-goals: these make VisionSIS a failure even if it works

- Any screen, flow or wording copied from Orbund.
- Money history that can be edited or deleted.
- One institution seeing another's data.
- CCI's rules written into code.
- Features that work only under one billing or program setup.
- Configuration that only the vendor can change.
- A balance, hour total or grade the system cannot explain line by line.

## 3. Constraints

- **Stack:** Vue with PrimeVue, NestJS, PostgreSQL. **(Ali)**
- **Builders:** Claude AI agents write the code. Ali approves designs and accepts modules. **(Ali)** Every module therefore needs a written contract and acceptance tests before it is built, and the repository must make wrong structure fail automatically. **(call)**
- **Regulation:** US schools bring FERPA, the GLBA Safeguards Rule, PCI rules for cards, state refund rules (California BPPE for CCI) and federal aid rules. Rules change often, so they are versioned data and code packs, never scattered conditionals.
- **Accessibility:** WCAG 2.1 AA.
- **CCI's size:** about 1,000 students on 2 campuses. **(Ali)** No target date is set. CCI's accreditors and state boards are not yet named. See section 15.

## 4. Approaches considered

| Approach | Shape | Trade-off |
| --- | --- | --- |
| A. One application, strict modules | One NestJS backend, one Vue app, one PostgreSQL database, one repository; modules with contracts | Simplest to build, test and run; money stays in one transaction. Module boundaries must be enforced by tooling |
| B. Separate services per area | A service and database per domain, joined by events | Strong isolation; cross-service enrollment and billing become hard to keep correct and to operate |
| C. Configurable platform | A generic engine where record types and rules are all configuration | Most flexible; slow reporting, weak compliance guarantees, longest path to a working screen |

**Chosen: A. (Ali)** It gives flexibility through settings and rule packs, keeps enrollment and the ledger exact, and is the most reliable shape for AI agents to build: one schema, one test run, one deployment. Modules can become services later along boundaries that already exist.

## 5. System overview

```
 Browser (staff, instructor, student workspaces)
        |
   Vue + PrimeVue app  ---- typed API client generated from the API description
        |
   NestJS application
   +-----------------------------------------------------------------+
   | Platform: tenancy, identity, permissions, audit, custom fields, |
   |           events, jobs, files, notifications, rules runtime     |
   +-----------------------------------------------------------------+
   | People | Catalog | Enrollment | Scheduling | Attendance | Grades |
   | Progress | Billing | Aid | Outcomes | Documents | Reporting     |
   | Integrations | Import                                           |
   +-----------------------------------------------------------------+
        |                    |                     |
   PostgreSQL          Object storage        Outside systems
   (one database,      (files, exports)      (LMS, payments, sign-in,
    row security)                             aid servicer, messaging)
```

One deployable backend and one front end. Background work (imports, report runs, syncs, scheduled rules) runs in worker processes started from the same code.

## 6. Foundation decisions

Ali confirmed these on 2026-12-10: shared tables guarded by row security; hosting with no provider preference, in the United States only for now; English first with an international-ready foundation; one login that can belong to several schools; roles defined by each school from starter templates; shipped rule packs plus school-built automation from a menu. The remaining details in this section are **(call)**.

### 6.1 Multi-institution isolation

- Every institution-owned table has `institution_id`. PostgreSQL row-level security refuses rows from other institutions.
- The application sets the institution for each request inside the database transaction, and also filters in code. Row security is the safety net, not the only guard.
- A test suite tries to read and write across institutions on every table and must fail to do so.
- An institution can be moved to a dedicated database later without changing module code.
- Below the institution: campuses. Permissions and reports can be scoped to a campus.
- Each institution is reached at its own subdomain, with a custom domain as an option. The address decides which institution a request is for.
- An operator tier sits above institutions. It owns data that belongs to no institution: rule packs, import mapping templates and default lists. These tables are global and read-only to institutions.
- Operator staff create institutions at first; self-service sign-up can come later. Operator staff can enter an institution's data only through a time-limited support grant approved by that institution's administrator, and every action under it is logged.

### 6.2 Identity and permissions

- A sign-in account is global and holds only credentials. It sits outside row security. It links to one person record in each institution the human belongs to, so one login can serve an instructor at two schools. Every user in an institution is a person there.
- One `person` per human per institution. A person has one or more **kinds**: student, instructor, staff, guardian, contact. A lead becomes a student by gaining a kind, not by being copied.
- **Permission roles** are a separate thing. Each institution defines its own roles (registrar, business office, program director and so on) as sets of granular permissions. VisionSIS ships starter roles that a school can copy and change.
- Permission = role + scope. Scope is institution, campus, department, program, or "own classes" and "own record". A user can hold several roles.
- Sign-in: single sign-on through OpenID Connect, configured per institution (each school's own Microsoft or Google tenant), plus local accounts. Multi-factor sign-in is required for staff.
- Sensitive fields need their own permission and every view is logged. Government IDs are encrypted at field level with a per-institution key, with a keyed hash stored beside them for exact-match search and duplicate detection. Date of birth is protected by permission and view logging but not encrypted, because matching and age rules need it.

### 6.3 Data conventions

- IDs are UUIDs. Every outside system's ID for a record lives in one `external_id` table.
- Money is exact decimal with a currency code. Never floating point.
- Timestamps carry a time zone. Each institution and campus has its own time zone.
- Links are foreign keys. No relationship is stored as text.
- Lifecycle status is separate from archiving. Records are archived, not deleted; hard deletion is a controlled, logged, per-institution operation.
- Anything reported "as of a date" (status, enrollment level, program version, prices) is stored with effective dates and never overwritten.
- Each school's extra fields are typed definitions with validated values, searchable and reportable.
- The first release is English and US-focused, but the foundation is international-ready: every screen string goes through a translation layer, dates, numbers and currency follow the institution's locale, and names, addresses, phone numbers and identifier types are not US-shaped. Right-to-left layout is not built in the first release but must not be blocked.

### 6.4 Audit

- Every insert, update and archive on every table is recorded with who, when, old value and new value, by one database-level mechanism that no module can skip.
- Reads of sensitive fields are logged.

### 6.5 Modules and contracts

- Each module owns its tables. Other modules reach its data only through its public service interface or its events.
- Tooling in the repository fails the build if a module imports another module's internals or queries its tables.
- Foreign keys across modules are allowed, to primary keys only, because there is one database. Only the owning module writes to its tables.
- Reads that span modules (a list showing person, program and balance, or any report) go through **published read views**. Each module declares a small set of database views as part of its contract. Lists and Reporting may query those views and nothing else.
- State changes publish events (for example `enrollment.created`, `status.changed`, `payment.posted`) through a transactional outbox, so an event is sent if and only if the change was saved. Other modules, webhooks and integrations subscribe.

### 6.6 API

- REST, versioned, described by an OpenAPI document generated from the code. The Vue app uses a client generated from that document, so front end and back end cannot drift.
- The same API is the public API: scoped keys per integration, rate limits, webhooks.
- Bulk actions always offer a preview and a matching undo.

### 6.7 Rules runtime

- Calculations that come from law, accreditors or school policy (refunds, payment periods, progress checks, attendance rounding, late fees) are **rules**.
- A rule is a pure function with a declared input, output and version, grouped into packs: federal, a state, an accreditor, or the institution's own policy. Each institution enables packs and sets parameters.
- Each rule version has an effective date range. A calculation always runs under the version in force on its date.
- Every run stores its inputs, the rule version and the result, so any figure can be explained and reproduced.
- Rule packs are code shipped with VisionSIS. A school does not write rule code. It enables packs, picks among the variants a rule offers, and sets parameters (percentages, day counts, rounding steps, thresholds).
- **Automation** is separate and is built by the school: "when this event or schedule occurs, if these conditions hold, do these actions", chosen from a fixed catalogue of triggers, conditions and actions, with a test mode. There is no free-form scripting in the first release.

### 6.8 Front end

- One Vue app with three workspaces: staff, instructor, student. Each opens on that role's work for today.
- PrimeVue components, themed per institution through design tokens.
- Every list has its own column picker, filters and saved views. Every total links to the lines behind it.

## 7. Module map

| Module | Owns | Notes |
| --- | --- | --- |
| Platform | Institutions, campuses, users, roles, permissions, audit, custom fields, lists, events, jobs, files, notifications, rules runtime | Built first |
| People | Persons, roles, contact details, relationships, identifiers, notes, tasks | One person, many roles |
| Catalog | Departments, programs and dated program versions, courses, requirements, prerequisites, calendars and periods | Calendar type and unit of progress are settings per program: term, non-term, clock hours, credits, other units |
| Enrollment | Program enrollments, cohorts, status history, leave, re-entry, holds | Two status layers: fixed system states and each school's labels |
| Scheduling | Class sections, meetings, rooms, instructor assignment, section enrollment | Block enrollment by cohort, open registration and self-registration are all supported by the model |
| Attendance | Attendance per meeting, clock punches, hours scheduled and attended, make-up hours, excuses | One school-wide definition of scheduled, attended, excused and make-up |
| Grades | Gradebook items, scores, final grades with approval, grading schemes, transcripts | Assignment scores can arrive from an LMS |
| Progress | Academic progress checks, completion audit, projected completion | Uses rules runtime |
| Billing | Price book, agreements, charges, ledger, payments, plans, refunds, credit balances, accounting export | See section 8 |
| Aid | Awards, expected and received disbursements, payment periods, servicer exchange | Servicer-first |
| Outcomes | Externships, placements, licensing results | Feeds state and accreditor reports |
| Documents | Forms, templates, e-signature, document checklists, letters | |
| Reporting | Report definitions, saved views, scheduled reports, compliance report packs | Users never write raw SQL against live tables |
| Integrations | Adapters for LMS, payments, sign-in, messaging, accounting; one integration log | Credentials belong to the institution |
| Import | Staging, profiling, mapping, trial runs, loads, templates | See section 9 |
| Learning | Course content, assignments, assessments, discussions, submissions | Added by Ali. Schools that keep an outside learning platform use the integration instead |
| Resources | Library, equipment reservation, inventory | Added by Ali |

## 8. Billing design

- **Price book.** One set of pricing rules with explicit priority, effective dates and scope (institution, campus, program version, course, cohort, student type). Each charge records which rule produced it.
- **Agreement snapshot.** The price a student agreed to is frozen on the enrollment.
- **Ledger.** Append-only and double-entry. Charges, payments, aid, adjustments and refunds are entries. Corrections are linked reversing entries with a reason. The database rejects updates and deletes on ledger tables. Balances are derived.
- **One account per student**, with views by program, period or term. There are no billing modes that switch features off.
- **Allocation.** Each payment records its fund source and the charges it paid. Tax and compliance reports read that.
- **Plans.** A plan defines its schedule, fees, automatic collection and what happens on a missed payment.
- **Cards.** Card data is entered only in the processor's hosted fields. VisionSIS stores tokens.
- **Refunds.** State and federal calculations run side by side through the rules runtime and are both saved.

## 9. Import engine design

1. **Stage.** The export (SQL dump, CSV, spreadsheet) is loaded untouched into a private staging area for that institution.
2. **Profile.** Tables, columns, types, value patterns, likely keys and links are detected.
3. **Propose.** The engine suggests how source tables, columns and code values map to VisionSIS, with a confidence score for each. The first version suggests from names, types, value patterns and saved templates. Suggestions from an AI model are a later addition **(Ali: for the future)**. When added, the model runs inside VisionSIS's own cloud account and is given structure and masked samples, never raw sensitive values. **(Ali)**
4. **Approve.** A staff member accepts or corrects the mapping. Unmapped columns become custom fields. **(Ali: a person approves)**
5. **Trial.** A dry run produces a reconciliation report: counts, balances, orphans, duplicates, rejected rows with reasons.
6. **Load.** The real load is repeatable and keeps each record's original ID as an external ID.
7. **Template.** The approved mapping is saved and reused for the next school coming from the same system.

The suggestion step sits behind an interface, so an AI model can be added without changing the rest. The first real test input is CCI's Orbund export.

## 9a. Third-party integrations

Ali: integrations with third parties must not be forgotten. They are a first-class part of the design, not a late phase.

**Framework, built in Phase 0 and Phase 1.** Every integration is an adapter behind a common interface. Credentials belong to the institution and are stored in a secrets vault, never on a staff member's personal account. Every call in or out is written to one integration log with status, payload reference and a retry action. Inbound webhooks are verified and idempotent. Each adapter can be switched on per institution.

**Each integration arrives with the module it serves:**

| Integration | First provider to support | Arrives with |
| --- | --- | --- |
| Single sign-on | Microsoft and Google | Phase 0 |
| Email and text messages | One email provider and one SMS provider behind the interface | Phase 1 for system email; Phase 7 for campaigns and two-way text |
| Applicant intake from a CRM | Dynamics 365, which CCI uses today | Phase 2 |
| Learning platform: rosters and sections | Canvas, which CCI uses today; OneRoster and LTI 1.3 as the standards | Phase 4 |
| Attendance sources | Time clocks and attendance apps through a punch API; CourseKey to be confirmed for CCI | Phase 4 |
| Learning platform: grades back | Canvas | Phase 5 |
| Card and bank payments | Authorize.Net, which CCI uses today, through hosted fields and webhooks | Phase 6 |
| Accounting export | Balanced journal export; the first accounting system is to be confirmed | Phase 6 |
| E-signature | One provider behind the interface, plus built-in signing with an audit trail | Phase 7 |
| Federal and clearinghouse files | Enrollment reporting and tax form exports | Phase 8 |
| Financial aid servicer | CCI's servicer, to be confirmed | Phase 9 |
| Public API and webhooks for a school's own tools | VisionSIS's own API | Internal from Phase 0; public keys in Phase 9 |

Adding a second provider in any row means writing one new adapter. No module changes.

## 10. Build order

Each phase ends with something a person can use and test. Each phase has its own design document and plan.

| Phase | Delivers |
| --- | --- |
| 0. Foundation | Repository, checks, tenancy, sign-in, permissions, audit, custom fields, events, jobs, files, app shell |
| 1. People and setup | Institution setup, campuses, lists, person records with roles |
| 2. Catalog and enrollment | Programs with versions, courses, cohorts, enrollments, status history |
| 3. Import engine, first version | Staging, profiling, manual mapping with suggestions, trial and load for people, catalog and enrollment. CCI data loaded |
| 4. Scheduling and attendance | Classes, meetings, attendance, clock hours, instructor workspace |
| 5. Grades and progress | Gradebook, final grades, transcripts, progress checks |
| 6. Billing | Price book, ledger, payments, plans, refunds with the California and federal packs |
| 7. Student workspace and documents | Student view, forms, e-signature, letters, messaging |
| 8. Reporting and compliance | Report builder, scheduled reports, first compliance packs |
| 9. Aid and integrations | Servicer exchange, LMS sync, accounting export |
| 10. Outcomes | Externships, placement, licensing |
| 11. Course delivery | Course content, assignments, assessments, discussions |
| 12. University pack | Degree audit, student self-registration with waitlists |
| 13. K-12 pack | Guardian access, homerooms, discipline, daily attendance, report cards |
| 14. Resources | Library, equipment reservation, inventory |
| Later | Native mobile apps, AI suggestions in the import engine, admissions, in-house aid packaging, further rule packs |

Import arrives early on purpose: real data exposes model mistakes while they are cheap to fix. **(call)**

Platform features are built with their first consumer, not all in Phase 0 **(call)**:

- Phase 0: exactly the list in the table, plus institution theming tokens in the app shell.
- Phase 1: the list framework (column picker, filters, saved views), configurable lists, bulk actions with preview and undo.
- Phase 4: the rules runtime, first used for attendance rounding.
- Phase 7: notifications and school-built automation.
- Phase 9: public API keys, rate limits and webhooks. The internal API is described and versioned from Phase 0.

## 11. How agents build it

- One repository: `apps/api` (NestJS), `apps/web` (Vue), `packages/contracts` (shared types and the API description), `docs/` (designs and plans).
- A module is built in this order: design document, acceptance tests written from the design, implementation, review by a separate agent, Ali's acceptance.
- Required checks on every change: type checks, lint, module-boundary check, unit and integration tests against a real PostgreSQL, cross-institution isolation tests, accessibility checks on screens, and a migration check.
- Money, hours and rule calculations are tested against worked examples taken from the official worksheets and from CCI's real cases.
- Nothing merges with failing checks.

## 12. Scale and reliability

Assumptions, to be confirmed **(call)**: up to 50 institutions and 100,000 active students in the first years; most record screens respond in under 300 ms; 99.9% availability.

- One primary PostgreSQL with a standby and point-in-time recovery. A read replica for reporting when needed.
- Stateless application processes behind a load balancer; workers scale separately.
- Point-in-time recovery is for the whole platform, for disasters.
- Each institution can export all of its data in a documented format that keeps IDs and history. Restoring one institution means reloading from its own export, not rolling back shared tables.
- Deleting an institution removes all of its data, including audit and ledger entries, after retention rules are checked. Deleting a single person means anonymising them where records must be kept.
- Monitoring of errors, slow queries, job failures and integration failures, with alerts.

## 13. Testing

- Unit tests for rules and calculations.
- Integration tests per module against PostgreSQL, including row security.
- Contract tests that the API matches its description.
- End-to-end tests for the main journeys: enroll, schedule, take attendance, grade, charge, pay, withdraw and refund.
- Import tests using a scrubbed copy of CCI's export.

## 14. Left to the builder

- The data-access library, provided it supports explicit transactions, per-transaction settings for row security, SQL migrations kept in the repository, and exact decimals.
- The job queue. A PostgreSQL-backed queue is preferred at first, to keep one datastore.
- The mechanism for audit capture (database triggers are preferred).
- Exact table and column names, following the conventions in section 6.3.
- Folder layout inside each module.
- The hosting setup, once the provider is chosen.

## 15. Open questions for Ali

Answered on 2026-12-10: hosting (no preference, United States), markets (English first), CCI's size (about 1,000 students, 2 campuses).

Still open. None blocks Phase 0.

1. Does VisionSIS run beside Orbund at CCI for a period, fed by imports, or is it a separate product track? Until answered, the plan assumes it runs beside Orbund and is loaded from exports.
2. Which accreditors and state boards does CCI answer to? Needed before Phase 6 and Phase 8.
3. Is there a date that matters for a first usable release?
4. Which providers should the integrations in section 9a support first where marked "to be confirmed"?

## 16. What to revisit as it grows

- Dedicated databases for large institutions.
- Splitting Import or Reporting into separate services if their load disturbs daily use.
- A search engine if PostgreSQL text search is not enough.
- In-house aid packaging.

## 17. Approval record

Ali approved this design on 2026-12-10 with these choices:

1. Overall shape: one application, strict modules.
2. Keeping schools apart: shared tables guarded by the database.
3. Hosting: no provider preference.
4. Data location: United States only for now.
5. Languages: English first, ready for more.
6. Logins: one login that can belong to several schools.
7. Roles: defined by each school from starter templates.
8. Rules and automation: shipped rule packs, plus automation from a menu.
9. Financial aid: connect to an aid servicer first.
10. VisionSIS and Orbund at CCI: not chosen yet.
11. Build order: programs and enrollment, then the import engine.
12. Added to the first release: course delivery, K-12 screens, university screens, library and equipment and inventory. Native mobile apps are for the future.
13. AI model for the import engine: run inside VisionSIS's own cloud account, added in the future.
14. CCI: about 1,000 students, 2 campuses. No target date. Accreditors not yet named.
15. Verdict: approved. Third-party integrations must not be forgotten (see section 9a).
