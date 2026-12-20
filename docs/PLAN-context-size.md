# Plan: Context window sizes for bili

Spec: [SPEC-context-size.md](../SPEC-context-size.md)

## Facts

- bili reads `BILI_CONFIG_FILE` (a path, or a bare name →
  `<configDir>/<name>.json`), else
  `${XDG_CONFIG_HOME:-~/.config}/billion-context/billion-context.json`.
  `XDG_CONFIG_HOME` goes through `path.resolve`.
- `POST /__bili/config/reload` re-reads providers and models without a
  restart; answers `{ ok, count, routes }`.
- `GET /__bili/sessions` lists every session with `id`, `model`,
  `upstreamOrigin` (49 sessions ≈ 68 KB here).
- bb fires `thread.idle` (stable `bb.events.on`) when a turn ends; the fake
  host delivers it with `harness.emitThreadEvent`.
- The usage event carries `providerThreadId` and `modelContextWindow`
  (Codex 258400, Opus 1000000).

## Components

1. `bili/biliConfig.ts` (pure, the app imports it): `routeKeys(origin)`,
   `withContextSize(text, routes, model, size)`, `insertExample(text)`,
   `checkConfigText(text)`.
2. `bili/biliConfigFile.ts` (Node): `biliConfigPath(env)`,
   `readConfigText(path)`, `writeConfigText(path, text)` (temp file +
   rename).
3. `bili/getJson.ts`: a `postJson` next to `getJson` for the reload.
4. `bili/contextSize.ts`: `ContextSizer` — per-thread check with a set of
   checked threads, dependencies injected (usage reader, bili calls, file,
   log).
5. `server.ts`: setting `autoContextSize`, `bb.events.on("thread.idle")`,
   RPCs `getBiliConfig` / `saveBiliConfig`.
6. `app.tsx`: switch, manual editor with note, path, Insert example, Save.
7. Docs: README, PLUGIN_OVERVIEW, SPEC.md.

## Tasks

- [x] Task 1: setting `autoContextSize` (default on)
  - Acceptance: stored, parsed with default true, saved by `saveSettings`.
  - Verify: `npm test -- tests/settings.test.ts`
  - Files: bili/settings.ts, server.ts, tests/settings.test.ts,
    tests/helpers.ts
- [x] Task 2: config text and file helpers
  - Acceptance: route keys for an origin; size written under both keys,
    other keys kept, `changed` false when equal; bad/commented JSON
    refused; example merged without overwriting; path rules as bili;
    atomic write.
  - Verify: `npm test -- tests/biliConfig.test.ts`
  - Files: bili/biliConfig.ts, bili/biliConfigFile.ts,
    tests/biliConfig.test.ts
- [x] Task 3: `ContextSizer` + server wiring
  - Acceptance: first idle with usage writes and reloads once; later idles
    of that thread make no calls; switch off → nothing and the thread stays
    unchecked; no usage → unchecked; bad file → one log line; bili down →
    nothing written.
  - Verify: `npm test -- tests/contextSize.test.ts`
  - Files: bili/contextSize.ts, bili/getJson.ts, server.ts,
    tests/contextSize.test.ts
- [x] Task 4: manual editor RPCs and UI
  - Acceptance: `getBiliConfig` returns path and text (default when
    missing); `saveBiliConfig` validates, writes verbatim, reloads; UI
    shows note, path, Insert example, editor, Save enabled on change,
    error under editor.
  - Verify: `npm test`, `npm run typecheck`, `npm run lint`,
    `bb plugin build .`
  - Files: server.ts, app.tsx, tests/contextSize.test.ts
- [x] Task 5: docs, install, manual check (criteria 1–3, 7) — superseded
      by revision 2
  - Files: README.md, PLUGIN_OVERVIEW.md, SPEC.md, SPEC-context-size.md

## Revision 2: provider defaults, add-only

The switch and "write what bb reports" were replaced (spec revision 2):

- `bili/settings.ts`: `codexContextSize` (230) and `claudeContextSize`
  (400), thousands of tokens or null; edited as text, empty clears.
- `bili/biliConfig.ts`: `withMissingContextSize` adds only missing
  entries.
- `bili/contextSize.ts`: `ContextSizer.onIdle(threadId, providerId)` with
  `defaultSize(providerId)`; empty default reads nothing; `changed()`
  publishes `CONFIG_CHANNEL`.
- `server.ts`: RPC `getContextProviders` (connected `codex` /
  `claude-code` from `bb.sdk.providers.list()`).
- `app.tsx`: "Default context size" rows with `k`, editor always shown,
  reloads on `CONFIG_CHANNEL` when it has no unsaved edits.

- [x] Task R1: settings, add-only config edit, sizer, server, UI, tests
  - Verify: `npm test`, `npm run typecheck`, `npm run lint`,
    `bb plugin build .`
- [x] Task R2: install, clear old entries, manual check (criteria 1, 2,
      7, 9)
