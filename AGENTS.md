# AGENTS.md

A bb plugin that manages a local billion-context (`bili`) proxy from bb
settings. [SPEC.md](SPEC.md) is the source of truth for behaviour;
[docs/PLAN.md](docs/PLAN.md) records the design decisions.

## Commands

- `npm run typecheck` — strict TypeScript, no emit.
- `npm run lint` — ESLint plus `prettier --check`; `npm run format` fixes
  formatting.
- `npm test` — Node.js test runner over `tests/**/*.test.ts`.
- `bb plugin build .` — production bundle in `dist/` (gitignored).
- `bb plugin publish --check` — marketplace readiness; it never pushes.

## Rules

- Never use port 18787 in tests or manual checks: that is the default bili
  port and usually a live proxy the user depends on. Tests take free ports
  from `tests/helpers.ts`.
- Decisions belong in `server.ts` and `bili/`; `app.tsx` only renders the
  view and calls RPC methods.
- Ownership is explicit: the plugin owns a bili only while its own child is
  alive and reports the `instanceId` it reported at startup. Never stop or
  signal any other process.
- Validate settings on the server and pass CLI arguments as separate argv
  entries, never through a shell.
- Modules run under Node type stripping: import local files with their `.ts`
  extension, keep type imports in separate `import type` lines, and use only
  erasable TypeScript syntax.
- Leave `components/ui/`, `lib/`, and `hooks/` as the bb registry ships them;
  update them with `npx shadcn add @bb/<name>`.
- Ask before adding runtime dependencies or letting bili listen beyond the
  local machine.
