# Spec Delta: Automatic start and external watch

Status: approved (implemented; manual check pending)

## Objective

Keep a plugin-owned bili running while bb runs, so the user controls it from
bb settings. Today the first resumed Claude Code thread starts bili itself:
the `SessionStart` hook from bili's Claude setup
(`claude-native-bootstrap.js` → `ensureProxyRunning()`) launches a detached
`bili start` when nothing answers on the port. The plugin then shows it as
**Running (external)** and cannot stop it or show its logs.

With this change the plugin starts bili when it loads. bb loads plugins
before it resumes threads (about 10 s earlier on 2026-12-19), so the Claude
hook finds a healthy bili and attaches to it instead of starting its own.
When an external bili does win, the plugin watches it and takes over with its
own bili once the external one is gone.

This promotes "Automatic startup, restart policies" from the
[V1 spec's Deferred list](SPEC.md#deferred). It replaces the V1 rules
"loading the plugin never starts a server" and "no automatic retry occurs"
(success criterion 4).

## Current behavior

- Loading the plugin only checks the address ([SPEC.md](SPEC.md#objective)).
- bili starts on **Start**, stops on **Stop** and on plugin unload; an
  external bili is never touched.
- The address is checked while the settings page is visible; with the page
  closed nobody notices that an external bili went away.
- A launch failure or unexpected exit stays as it is until the next **Start**.

## New behavior

### Automatic start

- New setting **Start automatically**, a switch, default on, saved with the
  other settings.
- When it is on, loading the plugin checks the saved address and runs
  **Start** if the address is free. A healthy bili already there stays
  external; another service on the port shows **Port in use** as today.
- Turning the switch on while the address is free starts bili right away;
  turning it off changes nothing about a running process.

### Watch

- While **Start automatically** is on, the plugin server checks the saved
  address every 10 s, whether or not the settings page is open.
- External bili gone and the address free → the plugin starts its own.
- Its own bili exited (crash or self-restart failure) and the address free →
  the plugin starts it again.
- Address held by another service or by an external bili → nothing happens;
  the check repeats.
- A check never overlaps with Start, Stop or a pending check, and never
  launches a second child.

### Manual control

- **Stop** stops the plugin's own bili and pauses the watch until **Start**,
  so a stopped server stays stopped. A plugin reload resumes the watch.
- **Start** works as today and resumes the watch.

### Unload

- Unloading the plugin stops its own bili and the watch. An external bili is
  never stopped or signalled.

### Logs

- Each automatic launch writes a process event, e.g. "Started automatically:
  external bili is gone".
- Repeated launch failures log once per failure streak, not every 10 s, so
  the 500-line tail keeps the server output.

## Success criteria

1. A fresh install shows **Start automatically** on. Reloading the plugin with
   a free port leaves a plugin-owned bili running (**Running**, Stop enabled,
   logs visible).
2. With the switch off, reloading the plugin starts nothing (V1 behaviour).
3. An external bili on the saved port at load stays external and keeps
   running; the plugin starts nothing.
4. Killing that external bili makes the plugin start its own within about
   10 s, with the settings page closed.
5. Killing the plugin's own bili outside the plugin restarts it within about
   10 s.
6. After **Stop** nothing restarts until **Start** or a plugin reload.
7. An unrelated service on the port never leads to a launch; the panel shows
   **Port in use**.
8. Unloading the plugin stops its own bili; an external bili survives the
   unload.
9. A bili that cannot start (missing executable) produces one log entry per
   failure streak, not one every 10 s.
10. Manual check in bb: quit and relaunch bb; the settings page shows
    **Running** (not external) and resumed Claude Code threads work through
    it.

## Boundaries

Only deltas from [SPEC.md](SPEC.md#boundaries):

- **Always** take the 10 s watch from the server, not the page; tests use a
  short interval, never port 18787.
- **Never** stop, signal or replace an external bili; the plugin only starts
  its own once the address is free.

## Out of scope (deferred)

- Backoff after repeated failures — a 10 s retry is cheap and the log is
  deduplicated.
- Starting bili before bb (login item, launchd) — bb's plugin load is early
  enough for the Claude hook case.
- Changing bili's Claude `SessionStart` hook — it attaches to a healthy bili,
  which is what this spec relies on.

## Open questions

1. **Start automatically** default on? It changes behaviour for existing
   installs on update. Proposed: on, since the user asked for autostart.
2. Should the watch also restart the plugin's own bili after a crash
   (criterion 5)? Proposed: yes, same 10 s check.
3. Race at bb launch: if a Claude thread resumes before the plugin's bili
   answers, the hook starts its own; bili's twin adoption should make one of
   them exit, and the plugin sees whichever remains. To be confirmed in the
   manual check (criterion 10).
