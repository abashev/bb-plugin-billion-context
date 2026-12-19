# Plan: Automatic start and external watch

Implements [SPEC-autostart.md](../SPEC-autostart.md).

## Components

1. **`bili/settings.ts`** — `Settings.autoStart: boolean`, default `true`;
   stored value falls back to `true`; `SettingsEdit.autoStart?: boolean`
   passes through `applySettingsEdit` without validation errors.
2. **`bili/watch.ts`** (new) — `BiliWatch`, the only place with a timer:
   - `constructor({ controller, settings: () => Settings, intervalMs })`,
     `intervalMs` defaults to 10 000; tests pass ~50 ms.
   - `check(): Promise<void>` — skipped while a check is in flight, paused,
     disposed or `autoStart` is off; otherwise
     `controller.refresh(settings)` and, if `snapshot.canStart` (no child,
     address free), `controller.start(settings, { reason })`.
   - `pause()` / `resume()` — Stop pauses, Start and reload resume.
   - `dispose()` — clears the timer before the controller stops its child.
   - The reason for a launch comes from the state before it: external gone,
     own bili exited, or plugin load.
3. **`bili/controller.ts`** — small additions only:
   - `start(settings, options?: { reason?: string; quiet?: boolean })`:
     `reason` is logged as a process event before the launch ("Started
     automatically: …"); `quiet` suppresses the repeated "Starting:" /
     "Could not run" events while a failure streak lasts.
   - The "exited unexpectedly and was not restarted" notice depends on a
     new option `restartsAutomatically: () => boolean`, so it does not lie
     while the watch is on.
   - Header comment: the controller still does not poll; `BiliWatch` does.
4. **`server.ts`** — create `BiliWatch` after the controller; on load run
   `watch.check()` once (autostart) and start the interval; `start` RPC →
   `watch.resume()`, `stop` RPC → `watch.pause()`; `saveSettings` turning
   `autoStart` on → `watch.check()`; `onDispose` → `watch.dispose()` then
   `controller.dispose()`. `PluginOptions` gains `watchIntervalMs`.
5. **`app.tsx`** — a **Start automatically** switch in the settings list,
   saved through `saveSettings` like Logging level.
6. **Docs** — README section, `SPEC.md` (objective, criterion 4, Deferred),
   spec status.

## Order and checkpoints

settings → controller options → `BiliWatch` with unit tests (fake
controller) → server wiring with harness tests (fake bili on free ports) →
panel switch → typecheck / lint / test / build → manual check in bb
(criterion 10: relaunch bb, settings page shows **Running**).

## Risks

- **Race with the Claude hook at bb launch.** Both may start bili at once.
  The plugin's launch probes first and only spawns on a free port; if its
  child loses, the controller sees the exit, the port answers healthy and
  the state is external — the watch takes over later. Checked manually.
- **Failure loop noise.** `quiet` keeps one log entry per streak; the
  status message still updates every attempt.
- **Existing tests** assume loading never starts bili. They pass
  `autoStart: false` through stored settings, or the fake storage default is
  set per test.

## Tasks

- [x] Task 1: `autoStart` setting
  - Acceptance: default `true`, survives reload, a stored non-boolean falls
    back to `true`, the edit saves without errors.
  - Verify: `npm test -- tests/settings.test.ts`
  - Files: bili/settings.ts, tests/settings.test.ts
- [x] Task 2: controller start options
  - Acceptance: `reason` appears once as a process event; `quiet` hides the
    repeated launch events; the unexpected-exit notice reflects
    `restartsAutomatically`.
  - Verify: `npm test -- tests/controller.test.ts`
  - Files: bili/controller.ts, tests/controller.test.ts
- [x] Task 3: `BiliWatch`
  - Acceptance: starts when the address is free and autoStart is on; does
    nothing for external / port in use / paused / off; never overlaps; one
    failure log per streak; dispose stops the timer.
  - Verify: `npm test -- tests/watch.test.ts`
  - Files: bili/watch.ts, tests/watch.test.ts
- [x] Task 4: server wiring and panel switch
  - Acceptance: spec criteria 1–9 in harness tests (load starts bili; off →
    nothing; external stays; external killed → own within the interval; own
    killed → restarted; Stop pauses; port in use → no launch; unload stops
    own only).
  - Verify: `npm run typecheck && npm run lint && npm test`,
    `bb plugin build .`
  - Files: server.ts, app.tsx, tests/server.test.ts, tests/helpers.ts
- [ ] Task 5: docs and manual check
  - Acceptance: README and SPEC.md updated; criterion 10 checked in bb by
    the user.
  - Files: README.md, SPEC.md, SPEC-autostart.md
