# VisionSIS build progress

This file is how a new session picks up the work. Trust the repository over this file if they disagree, then correct this file.

## Where the work stands

- **Mode:** STOP_AT_PHASE_END
- **Models:** implementer subagents on Sonnet; Opus for tasks that touch tenancy, sign-in, permissions, encryption, the ledger or the sync engine. Every reviewer subagent on Fable.
- **Current phase:** 0. Foundation
- **Current plan:** `docs/superpowers/plans/2026-12-10-visionsis-phase-0-foundation-plan.md`
- **Last finished task:** none
- **Next task:** Phase 0, Task 1: Repository, tooling and checks (blocked: Docker not installed, see "Waiting on Ali")

## Phases

From the build order in section 10 of the architecture design.

| Phase | Name | State | Tag |
| --- | --- | --- | --- |
| 0 | Foundation | planned | |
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

## Waiting on Ali

| # | Question | Blocks |
| --- | --- | --- |
| 1 | Docker is not installed on the build machine (no `docker` command, no Docker Desktop, WSL not installed). Testcontainers needs a running Docker for every integration test. Install WSL 2 and Docker Desktop, start Docker, then resume. | Phase 0 Task 1 and every task after it |

Known open decisions, not yet blocking (build around them, stop when reached):

- How far built-in accounting goes: student money only, or also bills, payroll and expenses. Blocks Phase 6 scope.
- Whether VisionSIS runs beside Orbund at CCI, pilots with one program, or replaces it on a date.
- Which accreditors and state boards CCI answers to. Blocks Phase 6 billing rules and Phase 8 compliance reports.
- Whether CourseKey stays as an attendance source. Blocks CourseKey work in Phase 4.

## Decisions made while building

None yet.

## Not verified

None yet.

## Known gaps

None yet.
