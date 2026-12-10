# VisionSIS

A multi-institution student information system. Vue 3 + PrimeVue, NestJS, PostgreSQL.

This repository starts with documents only. The code is built task by task from the plans in `docs/superpowers/plans/`.

## Before the first build session

1. Install Node (current LTS), Git and Docker Desktop. Start Docker.
2. Run `npm install -g pnpm` so pnpm is available.
3. Open this folder in VS Code with Claude Code. Install the Superpowers plugin if it is not already there.
4. Run `git init`, make the first commit, and push to a private GitHub repository.
5. Paste the first prompt from `KICKOFF-PROMPT.md`.

## Where things are

- `CLAUDE.md`: rules every agent follows.
- `docs/CODE-RULES.md`: the code rules (TypeScript, types, lint, naming).
- `tsconfig.base.json`: the strict compiler settings every app extends.
- `docs/superpowers/specs/`: approved designs.
- `docs/superpowers/plans/`: build plans, one per phase.
- `KICKOFF-PROMPT.md`: the prompts to start, continue and finish a phase.
