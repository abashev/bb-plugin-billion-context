Run the billion-context proxy (`bili`) from bb settings instead of a spare
terminal, and see at a glance whether the proxy your agents talk to is up.

## What you get

- A status light on the plugin's settings page: green only when bili answers
  its health check, red when it is stopped, failed, unhealthy, or when
  another service holds the port.
- **Start** and **Stop** buttons that manage one bili process at the address
  you choose. A bili started elsewhere shows as **Running (external)** and the
  plugin never stops it.
- Host, port, and logging level settings, validated before anything runs.
  Debug logging applies on the next start, so a running proxy is never
  restarted behind your back.
- Live output of the process the plugin started, trimmed to the newest 500
  lines and kept after Stop so you can read why it exited.
- A **Billion Context** panel in the sidebar footer with the bili dashboard's
  headline numbers (sessions, savings, payback, cache hit rate, tokens and
  spend), refreshed every 30 seconds while it is open.
- A context meter above the composer of threads that go through bili: one bar
  per request against bili's context limit, folds in red, updated as the
  thread runs. It can be switched off in settings.
- Context sizes in bili: after a thread's first answer the plugin adds a
  model bili's config file does not have yet, with the default size you set
  for Codex or Claude Code; you fix sizes in the file's editor in settings.

![Billion Context settings: status of bili and Codex routing, address, logging level, automatic start, context meter and default context sizes](https://raw.githubusercontent.com/abashev/bb-plugin-billion-context/master/docs/settings.png)

![Billion Context panel in the sidebar footer with the bili dashboard's overview cards](https://raw.githubusercontent.com/abashev/bb-plugin-billion-context/master/docs/overview-panel.png)

![Context meter above the composer: one bar per request against bili's 400k limit, a fold in red](https://raw.githubusercontent.com/abashev/bb-plugin-billion-context/master/docs/context-meter.png)

## Before you start

Install billion-context so that `bili` is on your PATH (`bili --version`
should work in a terminal). The plugin uses your existing bili setup and does
not install or update it.

## How it behaves

With **Start automatically** on (the default), loading the plugin starts bili,
and the plugin checks every 10 seconds that a bili answers at the address,
starting its own when nothing does. A bili started elsewhere is left alone.
Stop pauses this until Start. Closing the page leaves a running bili alone;
disabling or uninstalling the plugin stops the bili it started.
