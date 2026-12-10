# Prompts to paste into Claude Code

## 1. First prompt (starts Phase 0)

```
Read CLAUDE.md, then docs/superpowers/specs/2026-12-10-visionsis-architecture-design.md, then docs/superpowers/plans/2026-12-10-visionsis-phase-0-foundation-plan.md.

Execute the Phase 0 plan with superpowers:subagent-driven-development: a fresh subagent implements each task, and a fresh reviewer subagent checks it against the plan, CLAUDE.md and the plan's Review Focus before the next task starts. If that skill is not installed, do the same thing by hand: one task per subagent, one reviewer per task.

Start with Task 1 only. Before writing code, check that node, pnpm, git and docker are available and tell me the versions. If anything is missing, stop and tell me what to install.

After each task: run the full check command from CLAUDE.md, show me the real output, commit with the plan's commit message, tick the task's checkboxes in the plan file, then give me a three-line summary and wait for me to say "next".

Stop and ask me whenever the plan and the design disagree, a test cannot be made to pass without changing the test, or a decision is needed that the plan does not make.
```

## 2. To continue

```
next
```

## 3. After Task 16 (end of Phase 0)

```
Run the "Done when" section of the Phase 0 plan and show me the output of each command. Then dispatch one fresh reviewer subagent to review the whole branch against the design and CLAUDE.md, and list what it finds, most serious first. Do not fix anything until I answer.
```

## 4. If a session is lost

```
Read CLAUDE.md and the Phase 0 plan. Look at git log and the ticked checkboxes to find the last finished task. Tell me which task is next and wait.
```
