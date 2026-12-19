# Implementation plan

This plan implements [SPEC.md](../SPEC.md): a bb plugin that starts, stops, and
watches a local billion-context (`bili`) proxy from its settings page.

## Decisions

- **Settings live in the plugin's own settings section, not in bb's
  declarative settings form.** The spec locks Host and Port while a
  plugin-owned server runs. bb's declarative descriptors cannot be disabled, so
  the plugin stores `{ host, port, logLevel }` in `bb.storage.kv` and validates
  every save on the server with zod.
- **Ownership is explicit.** The controller remembers the child it spawned and
  the `instanceId` that child reported through `/__bili/health`. A healthy
  instance counts as plugin-owned only while that child is alive and reports
  that `instanceId`; anything else is external.
- **The server never polls on its own.** Opening the page, each action, and a
  periodic refresh from the visible page trigger address checks. The server
  only watches its own child (startup health polling and exit events).
- **Live updates use a realtime signal, data comes from RPC.** The server
  publishes a small signal on every state or log change; the page refetches
  the snapshot.
- **Pure logic sits in small modules under `bili/`** so Node's test runner
  can exercise it without bb. `server.ts` only wires bb APIs to them.
- **The executable is injectable.** Production runs `bili`; tests run a fake
  `bili` script with Node to reproduce healthy, unhealthy, bind-failure, and
  crash scenarios on isolated loopback ports.

## Modules

| File                 | Responsibility                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `bili/settings.ts`   | Defaults, zod schema, field-level validation errors.                                            |
| `bili/probe.ts`      | `GET /__bili/health` with a timeout; classifies an address as `free`, `healthy`, or `occupied`. |
| `bili/logBuffer.ts`  | Splits process output into lines, filters `[debug]` lines in Info mode, keeps the newest 500.   |
| `bili/controller.ts` | State machine: start, stop, refresh, child ownership, startup timeout, dispose.                 |
| `server.ts`          | bb factory: kv-backed settings, RPC contract, realtime signal, dispose hook.                    |
| `app.tsx`            | Settings section: status light, Start/Stop, Host/Port/Logging level, logs pane.                 |
| `tests/`             | Node test runner suites plus `tests/fixtures/fake-bili.ts`.                                     |

## Tasks

1. **Repository and metadata.** Scaffold from `bb plugin new`, keep only the
   UI components the page uses, add `SPEC.md`, `README.md`,
   `PLUGIN_OVERVIEW.md`, `AGENTS.md`, marketplace keywords and category, and
   npm scripts (`typecheck`, `lint`, `test`, `build`). No plugin skill or CLI:
   the spec defines neither.
2. **Settings module and tests.** Defaults `127.0.0.1` / `18787` / Info;
   reject blank or URL-like hosts and ports that are not integers in 1–65535.
3. **Probe module and tests.** Free port, healthy bili, non-bili HTTP service,
   and a TCP listener that never answers.
4. **Log buffer and tests.** Partial lines, 501 → 500 retention, Info hides
   debug lines and keeps warnings, errors, and process events.
5. **Controller and tests.** Every row of the state table, a single child
   under concurrent Start, Stop that releases the port, external instances that
   survive Stop and dispose, missing executable, bind failure, unexpected exit
   without retry, startup timeout, and log-level behavior.
6. **bb wiring and tests.** RPC contract, kv persistence across reload,
   address locking, realtime signal, dispose stopping only the plugin's child.
7. **Settings page.** Status, controls, settings form with inline errors and
   the "Applies on next start" notice, live logs pane, periodic refresh while
   the page is visible.
8. **Verification.** `npm run typecheck`, `npm run lint`, `npm test`,
   `bb plugin build .`, `bb plugin publish --check --offline`, then a manual
   check in bb on an unused port.

## Status

All tasks are done for 0.1.0. Verification on 2026-12-19 with bb 0.52.0 and
bili 0.1.219:

- `npm run typecheck`, `npm run lint`, and `npm test` (48 tests) pass;
  `bb plugin build .` succeeds; `bb plugin publish --check --offline` reports
  ready, pending only the release tag.
- In bb, through `bb plugin rpc call`: a live bili on the default port shows
  as Running (external) with both buttons off; invalid ports and a blank host
  are rejected with the last valid values kept; Start on an unused port gives
  Running only after health, locks the address, and streams the logs; a
  Debug switch mid-run keeps the PID and applies on the next Start with
  `--debug`; Stop releases the port and keeps the log tail; reloading the
  plugin stops its own bili and leaves the external one running.
- Real bili prints debug lines only while it proxies traffic, so an idle
  Debug run shows none; the tests cover the filtering with a fake bili.

Review follow-up (same day):

- Ownership ends when the process exits, not when its output closes. bili's
  self-restart hands the port to a replacement that inherits the plugin's
  pipes; that replacement now reads as Running (external) and its output stays
  out of the logs, instead of leaving an unstoppable Unhealthy state.
- A check started before Start or Stop can no longer overwrite the newer
  state.
- Saves run one at a time and take effect before they are written, so saves
  sent together all apply and a Start in between uses the new address.
- The host must be an address of this machine.
- Starting clears rejected address drafts in the page.
- Mutation runs confirm the tests catch each of these.
- The Logs section shows only after the plugin launches bili; it is hidden
  for an external instance instead of explaining that output is unavailable.

## Out of scope

Autostart and restart policies, environment injection, hooks, MCP setup,
installing or updating `bili`, multiple instances, and historical logs
(see the spec's Deferred list).
