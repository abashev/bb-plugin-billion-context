# Plan: Codex environment injection

Implements [SPEC-codex-env.md](../SPEC-codex-env.md).

## Components

1. **`bili/codexEnv.ts`** (new, pure + `node:fs`)
   - `findExecutable(name, env)` — the first executable `name` on `env.PATH`
     (or `name` itself when it is a path).
   - `locateBiliCerts(executable, env)` — follow symlinks to the real
     script, read the channel from `build-info.json` next to it or one level
     up (bili's `dataChannel()`), build
     `<XDG_DATA_HOME or ~/.local/share>/<dataDirName>/ca/{combined,root}-ca.pem`.
   - `codexEnvEntries(origin, certs)` — the four entries with reasons and
     `recordValue: true`.
2. **`server.ts`**
   - bili is resolved on `PATH` once at load; the server starts from that
     path and the certificate paths come from the same install.
   - `bb.providers.experimental_contributeEnv("codex", …)`: local host
     (`primaryHostId`, fetched once) → fresh probe of the configured address
     → certificate present → entries, else `[]`. The origin is the probed
     address.
   - `experimental_contributeEnvHealth("codex", …)` with the same decision;
     `null` for another machine.
   - `view.codex`: read-only status line for the settings page, derived from
     the controller snapshot (no extra probe).
   - `PluginOptions` gains `biliExecutable` (certificate source; default:
     `command` on `PATH`), so tests use fixture installs.
3. **`app.tsx`** — one read-only line under the server status.
4. **Docs** — README section; fold the delta into SPEC.md after the manual
   check.

## Order and checkpoints

codexEnv.ts + unit tests → server wiring + harness tests → app line →
typecheck/lint/test/build → manual check in bb (criteria 3, 6, 9).

## Risks

- `primaryHostId` null on some setups → nothing injected (safe default).
- bili shipped as a non-JS shim (no `build-info.json` reachable) → channel
  `dev`, wrong folder → cert missing → nothing injected, health line says so.
- Another thread edits `server.ts`/`app.tsx` in the main checkout → work is
  on branch `codex-env` in a separate worktree; merge afterwards.

## Tasks

- [x] Task 1: cert locator and env entries
  - Acceptance: fixture installs resolve main / beta / dev channels,
    XDG_DATA_HOME base, symlinked executable; entries match the spec table.
  - Verify: `npm test -- tests/codexEnv.test.ts`
  - Files: bili/codexEnv.ts, tests/codexEnv.test.ts
- [x] Task 2: contribute env and health to Codex
  - Acceptance: healthy bili + cert + local host → 4 entries; stopped bili,
    foreign service, missing cert → `[]` with a health reason; remote host →
    `[]` and no health line; no resolver for other providers.
  - Verify: `npm test`
  - Files: server.ts, tests/codexServer.test.ts
- [x] Task 3: status line on the settings page
  - Acceptance: page shows cert path and whether Codex is routed.
  - Verify: `npm run typecheck && npm run lint`, `bb plugin build .`
  - Files: server.ts, app.tsx
- [x] Task 4: docs and manual check
  - Acceptance: README updated; criteria 3, 6, 9 checked in bb by the user.
  - Files: README.md, SPEC.md, SPEC-codex-env.md
  - Done: thread thr_fh7iyvnne3 got the four variables from the plugin with
    the bili variables removed from bb settings; traffic in the bili logs and
    the Codex usage card confirmed by the user.
