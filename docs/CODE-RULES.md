# VisionSIS code rules

Every agent and every person follows these. CI enforces them: a change that breaks one does not merge. Where a rule and a plan disagree, stop and ask Ali.

## 1. TypeScript everywhere

- All source is TypeScript. No `.js`, `.jsx` or `.mjs` source files in `apps/` or `packages/`. Config files that a tool requires in JavaScript are the only exception.
- Vue components use `<script setup lang="ts">`. No Options API, no untyped `<script>`.
- `tsconfig.base.json` at the repository root is the single source of compiler settings. Every app and package extends it and may only add settings, never loosen them.
- `pnpm typecheck` runs `tsc --noEmit` for the API and packages and `vue-tsc --noEmit` for the web app. Zero errors is the only passing result.

## 2. No escape hatches

| Not allowed | Do this instead |
| --- | --- |
| `any`, written or implied | The real type, or `unknown` plus a check that narrows it |
| `// @ts-ignore`, `// @ts-nocheck` | Fix the type. `// @ts-expect-error` is allowed only with a comment saying why, and only in tests |
| Non-null assertion (`value!`) | Check for the missing case and handle it |
| Type assertions (`x as Thing`) | Parse or narrow. Allowed: `as const`, and one assertion inside a function that has just validated the value |
| `Function`, `Object`, `{}` as types | A real signature or shape |
| `eslint-disable` without a reason | `eslint-disable-next-line <rule> -- <reason>` on one line, rarely |
| Implicit return types on exports | Write the return type on every exported function and every class method |

## 3. Types at every boundary

Data from outside the program is `unknown` until it is checked. Nothing is cast into a type.

- **HTTP requests:** every route has a request class and a response class. Requests are validated before the handler runs; unknown properties are rejected.
- **HTTP responses to the web app:** the web app uses only the client generated from the API description in `packages/contracts`. No hand-written API types in `apps/web`.
- **Database:** row types are generated from the real schema after migrations (Kysely code generation) and committed. No hand-written table types. CI fails if the generated types are out of date.
- **JSON columns** (`custom_values`, `branding`, `payload`, `settings`): each has a schema; values are parsed on read and on write.
- **Environment variables:** read once at start-up through one validated, typed config object. No `process.env` anywhere else.
- **Outside services:** every response from a vendor API is parsed with a schema before use.
- **Errors:** a caught error is `unknown`. Narrow it before reading anything from it.

## 4. Domain types

- **IDs are branded.** `InstitutionId`, `PersonId`, `AccountId` and so on are distinct types, so one kind of ID cannot be passed where another is expected. Plain `string` is not an ID.
- **Money is never a `number`.** Use the shared `Money` type (exact decimal amount plus currency code). All arithmetic goes through its functions.
- **Dates:** a moment in time is a `Date` (stored as `timestamptz`). A calendar date with no time is the branded `PlainDate` (`YYYY-MM-DD`). Never mix them.
- **Closed sets are string-literal unions** built from an `as const` list, not `enum`. Every `switch` over a union ends with an exhaustiveness check that fails to compile when a member is added.
- **Optional is not nullable.** `field?: T` means "may be absent". `T | null` means "present and empty", and is used where the database column is nullable.
- Shared domain types live in one place per module and are exported through the module's `index.ts`.

## 5. Vue and front-end typing

- Props: `defineProps<{ ... }>()`. Emits: `defineEmits<{ ... }>()`. No runtime-only declarations.
- Pinia stores, composables and router meta are fully typed. Route names are a union type.
- Template refs, event handlers and injected values are typed. No untyped `provide` or `inject`.
- Translation keys are typed from `locales/en.json`, so a missing key is a compile error.
- Components receive data through typed props and the generated API client only.

## 6. Lint and format

- ESLint with the `typescript-eslint` `strictTypeChecked` and `stylisticTypeChecked` rule sets, plus the Vue recommended set, runs with `--max-warnings 0`.
- These rules are errors: `no-explicit-any`, all `no-unsafe-*`, `no-floating-promises`, `no-misused-promises`, `no-non-null-assertion`, `consistent-type-imports`, `switch-exhaustiveness-check`, `explicit-module-boundary-types`, `no-unnecessary-condition`, `ban-ts-comment`.
- Prettier formats everything. No style debates in reviews.
- No default exports, except where a framework requires one (Vue single-file components, tool configs).
- No circular imports. Module boundaries are checked by `pnpm boundaries`.

## 7. Shape of the code

- Files are `kebab-case.ts`. Types and classes are `PascalCase`. Functions and variables are `camelCase`. Constants are `UPPER_SNAKE_CASE` only for true constants.
- One responsibility per file. A file growing past about 300 lines is a sign to split it.
- Functions do one thing and take an object when they need more than three parameters.
- No dead code, no commented-out code, no `console.log`. Use the logger.
- No magic values: name them.
- Async code is `async`/`await`. Every promise is awaited or deliberately handed off.
- Comments say why, not what. Public functions of a module get a one-line description.

## 8. Tests are code too

- Tests follow the same type rules. No `any` to make a test compile.
- Test data comes from typed builder functions, not loose object literals.
- A test asserts on behaviour, not on implementation details.

## 9. What CI runs

`pnpm lint && pnpm typecheck && pnpm boundaries && pnpm test && pnpm test:int && pnpm contracts:check && pnpm test:e2e`

A red step blocks the merge. Nobody, agent or person, turns a check off to get past it.
