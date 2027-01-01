# bb-plugin-billion-context — V1

Status — proposed for review

## Objective

Give a local bb user one place to start and stop an installed `bili` proxy, check whether it is responding, and read its logs. All controls live in **Settings → Installed plugins → Billion Context**. Opening the page never starts a server; loading the plugin starts one only with automatic start on ([SPEC-autostart.md](SPEC-autostart.md)).

## Settings and controls

| Setting | Default | Accepted value |
|---|---|---|
| Host | `127.0.0.1` | A local bind address or hostname, without a scheme, port or path |
| Port | `18787` | An integer from 1 through 65535 |
| Logging level | `Info` | Dropdown with `Info` and `Debug` |
| Show compression markers in chat | Off on plugin start | Boolean in bili's shared config |

Place **Show compression markers in chat** after **Show context meter**.
The switch reads and writes the global `compress.visibilityMarkers` flag in
**bili config**. Both providers share it. It controls future ACP status and
error messages while compression and recovery continue to work.

- Before starting its own bili, the plugin fills a missing flag with `false`.
  Preserve explicit booleans. Leave invalid files and malformed values alone,
  log a warning and let bili start. Opening settings or detecting an external
  server never seeds this value. A running bili with no flag defaults to on.
- On a switch change, read the latest file, update only that flag, write
  atomically and request a config reload. Leave more specific overrides intact.
  A stopped server stays stopped. Show the saved value in both controls.
- Disable the switch during a JSON edit or save and when the file cannot be
  safely edited. Reject a stale editor save and retain the draft.

Save other valid settings in bb and retain them across reloads. Show validation errors next to the relevant field. Keep the last valid values if an edit fails. Lock the address while a plugin-owned process is running or an operation is pending. Otherwise, a saved change checks the new address without launching anything.

Logging level applies on the next **Start**. Changing it while bili is running shows “Applies on next start” and leaves the current process and its log history untouched.

Show **Start** and **Stop** together, beside a status light and a text label. Check the configured address on opening the page, after each action and periodically while the page is visible. Green requires a successful response from `GET /__bili/health` with `ok: true` and a bili instance identifier. An open TCP port alone is insufficient.

| Observed state | Indicator and label | Start | Stop |
|---|---|---|---|
| No listener, valid settings | 🔴 Stopped | Enabled | Disabled |
| Healthy process started by this plugin | 🟢 Running | Disabled | Enabled |
| Healthy bili started elsewhere | 🟢 Running (external) | Disabled | Disabled |
| Another service owns the port | 🔴 Port in use | Disabled | Disabled |
| Plugin-owned process fails its health check | 🔴 Unhealthy | Disabled | Enabled |
| Launch fails and the port is free | 🔴 Start failed | Enabled | Disabled |

During initial detection, startup and shutdown, show progress text and disable both buttons. A timeout must leave the panel usable and explain the failure. If an external instance disappears, return to **Stopped** once the address is free.

## Process and logs

- **Start** rechecks the address and runs the installed `bili start` with the saved host and port. Concurrent clicks can create at most one child. Never switch to a different port on conflict.
- **Info** disables verbose logging for the child process (`ACP_DEBUG=0`) and hides any remaining debug lines in the pane. **Debug** enables verbose logging with `--debug` and includes debug lines. Both levels show warnings, errors and process events. The setting affects only launches managed by this plugin.
- **Stop** terminates only the child started by this plugin. A replacement process at the same address remains external. Closing the settings page leaves the child running. Unloading the plugin stops its own child and releases listeners.
- A read-only, scrollable **Logs** pane shows recent server output, launch failures and exit messages as they occur. Keep a bounded tail of the latest 500 lines, available after Stop until the next Start or plugin unload. Render output as plain text.
- Show the **Logs** pane only once this plugin has launched bili; hide it for an external instance and before the first Start. Do not mix in logs from other bili processes or previous runs.

## Overview panel

A **Billion Context** disclosure in the bb sidebar footer shows the ten cards
of the bili dashboard's Overview page, read from `GET /__bili/overview` at the
saved address by the plugin server. Details:
[SPEC-overview-panel.md](SPEC-overview-panel.md).

A context meter above the composer of a thread that goes through bili shows
the context size of each request against bili's context limit, read from the
session's history and bili's plugin status. Details:
[SPEC-context-meter.md](SPEC-context-meter.md).

After a thread's first answer the plugin adds a model missing from bili's
config file with the default size set for its provider (Codex, Claude Code and Kimi Code)
and reloads bili; the settings page edits that file.
Details: [SPEC-context-size.md](SPEC-context-size.md).

The [provider routing specification](SPEC-provider-routing.md) covers independent
Codex, Claude Code and Kimi Code switches, per-provider meter visibility, a Claude Code
endpoint override and the settings layout.
Both providers default to enabled. See the [implementation plan](docs/PLAN-provider-routing.md).

## Tech stack and project structure

Target bb 0.52.0 with its matching `@get-bb/plugin-sdk`, TypeScript, React and the local `bili` CLI. The reference CLI version is 0.1.219. Use bb's settings section and native control styles.

| Path | Purpose |
|---|---|
| `package.json` | Plugin manifest and development commands |
| `server.ts` | Settings, child process ownership, health checks and log access |
| `app.tsx` | Settings panel, controls, status and log view; sidebar-footer overview panel |
| `bili/overview.ts` | Reads and formats the bili overview statistics |
| `bili/overview-cards.ts` | Ids and titles of the ten overview cards, shared with the panel |
| `tests/` | State, process and panel tests |
| `SPEC.md` | V1 requirements |

## Commands

These are the intended project commands once the plugin exists. Run them from the package root.

| Purpose | Command |
|---|---|
| Confirm the external prerequisite | `bili --version` |
| Build | `bb plugin build .` |
| Type-check | `npm run typecheck` |
| Lint | `npm run lint` |
| Test | `npm test` |
| Develop an installed local copy | `bb plugin dev .` |
| Check the default endpoint | `curl --noproxy '*' --fail --silent --show-error --max-time 2 http://127.0.0.1:18787/__bili/health` |

## Code style

Use strict TypeScript, camelCase for values and PascalCase for types and React components. Follow the bb scaffold's formatting. Express ownership explicitly in the state shared by the server and panel.

```ts
type RunningServer = {
  status: "running";
  owner: "plugin" | "external";
  instanceId: string;
};
```

## Testing strategy and success criteria

Use the Node.js test runner for automated tests in `tests/`. Cover every state in the table. Use isolated loopback ports and a test child for failure cases. Verify the panel manually in bb with the installed CLI on an unused port.

1. A fresh install shows the defaults. Valid edits survive reload. A blank host, a fractional port, 0 and 65536 prevent launch.
2. Repeated Start clicks create one server on the configured address. The light turns green only after health succeeds. Stop releases the port and returns the panel to red.
3. An independently started bili shows green with both buttons disabled. Opening, closing and unloading the plugin leave that process alive. An unrelated listener never appears green.
4. A missing executable, bind failure or unexpected exit produces a readable log entry and accurate controls. With automatic start off, no automatic retry occurs; with it on, see [SPEC-autostart.md](SPEC-autostart.md).
5. New log lines appear without reopening the panel. The newest 500 lines remain visible after 501 lines arrive. Stopping preserves the tail.
6. Logging level defaults to Info and survives reload. Switching to Debug during a run leaves the PID unchanged. After Stop and Start, debug output appears. Switching back to Info and restarting hides debug lines while retaining warnings and errors. Neither selection changes an external instance.

## Boundaries

- **Always** validate settings on the server, pass CLI arguments separately, and check ownership before stopping a process.
- **Ask first** before adding runtime dependencies or expanding host access beyond the local bb machine.
- **Never** terminate an external process, expose credentials in the panel, or change global machine variables, certificates or provider configuration. Exception: enabled local Codex, Claude Code and Kimi Code processes get provider-specific variables while a healthy bili answers ([SPEC-provider-routing.md](SPEC-provider-routing.md)); nothing is written to disk. The plugin also writes bili's config file for compression markers, [model context sizes](SPEC-context-size.md) and explicit editor saves.

## Deferred

- Login services would run bili without bb. Automatic start inside the plugin is implemented by [SPEC-autostart.md](SPEC-autostart.md).
- `bili codex` extras (codex arguments, `CODEX_HOME` overlay), hooks and MCP setup belong to a separate integration.
- Installing or updating bili, managing multiple instances and browsing historical logs go beyond control of one local server.

## Open questions

None pending. The proposed defaults and log retention limit are subject to review.
