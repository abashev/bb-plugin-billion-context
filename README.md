# bb-plugin-billion-context

A [bb](https://getbb.app) plugin that starts, stops, and watches a local
[billion-context](https://github.com/ranxianglei/billion-context) proxy
(`bili`) from bb settings, with a live health status and the process output.

The behaviour is specified in [SPEC.md](SPEC.md); the implementation plan is in
[docs/PLAN.md](docs/PLAN.md). The overview panel was added through
[SPEC-overview-panel.md](SPEC-overview-panel.md), automatic start through
[SPEC-autostart.md](SPEC-autostart.md).

## Requirements

- bb 0.52 or later.
- billion-context installed, with `bili` on the PATH that bb sees
  (`bili --version`). The plugin was built against bili 0.1.219.

## Install

From the bb marketplace, or from a checkout:

```sh
bb plugin install .
```

Then open **Settings → Installed plugins → Billion Context**.

## Using it

Each connected provider has a **Use for this provider** switch. Codex,
Claude Code and Kimi Code all default to on. New local provider processes
use a healthy bili, including one started outside bb. No bili client plugins,
hooks or MCP setup are required.

Switching a provider off hides its other controls and its meters in open
threads. It also stops automatic model additions for that provider. Saved
values survive. Changes to routing take effect when bb next starts a provider
process. Running clients keep their environment. The switches leave server
startup, the shared **bili config** editor and terminal launches alone.
The server's **Logs** appear below the editor.

| Status             | Meaning                                                    | Start | Stop |
| ------------------ | ---------------------------------------------------------- | ----- | ---- |
| Stopped            | Nothing listens on the address.                            | on    | off  |
| Running            | The plugin started bili and it answers its health check.   | off   | on   |
| Running (external) | A healthy bili started elsewhere; the plugin leaves it be. | off   | off  |
| Port in use        | Another service answers on the port.                       | off   | off  |
| Unhealthy          | The plugin's bili runs but fails its health check.         | off   | on   |
| Start failed       | bili could not start; the logs say why.                    | on    | off  |

Green means `GET /__bili/health` returned `ok: true` with an `instanceId`. An
open port alone never turns the light green.

The **Logs** section appears once the plugin launches bili and stays after
Stop until the next Start. It is hidden for an external bili, whose output the
plugin cannot see.

Settings:

- **Host** (default `127.0.0.1`) — local address bili binds to, without a
  scheme, port, or path.
- **Port** (default `18787`) — whole number from 1 to 65535.
- **Logging level** (default Info) — Info runs bili with `ACP_DEBUG=0` and
  hides debug lines; Debug passes `--debug`. A change applies on the next
  start.
- **Start automatically** (default on) — see below.
- **Show context meter** (default on) — see below.
- **Show compression markers in chat** (default off) controls ACP status
  and error messages for all three providers. Compression and recovery keep
  working either way. The switch saves `compress.visibilityMarkers` in
  the shared **bili config** and asks bili to reload it without a restart.
  Save or cancel pending JSON edits before using the switch.
- **Default context size** for Codex (default 230k), Claude Code
  (default 400k) and Kimi Code (default auto), shown for connected providers — see below.

### Automatic start

With **Start automatically** on, the plugin starts its own bili when it loads
and then checks the address every 10 seconds, with or without the settings
page open. When nothing answers there, it starts bili again: after an external
bili went away or after its own bili exited. An external bili and other
services on the port are left alone, so a bili started elsewhere first (for
example by the Claude Code hook of billion-context) keeps running and the
plugin takes over only once it is gone. Each automatic start is logged with
its reason; while starts keep failing, only the first failure is logged.

**Stop** pauses automatic start until **Start** or a plugin reload, so a
stopped server stays stopped. Unloading the plugin stops only the bili it
started.

### Compression markers

When the plugin starts its own bili, it sets `compress.visibilityMarkers`
to `false` if missing. It respects an explicit value on every start. A
server started elsewhere keeps bili's default (on) until you change it.
The setting affects future messages for all clients using this file.
Provider or model overrides still take precedence.

### Context meter

Above the composer of a thread whose agent goes through bili, a small
transparent chart at the right edge, a quarter of the composer wide, shows the
context size of each request in the thread, one bar per request, like the
bili dashboard's Context trajectory. The dashed line on top is bili's context
limit for the session, labelled on the left (`200k`); bars that follow a
compression fold are red; older bars fade. Hovering shows the newest size
against the limit (`107k / 200k`).

The meter loads the thread's history once from
`GET /__bili/sessions/<id>/detail` when the thread opens, then after each
context update bb records for the thread reads
`GET /__bili/plugin/status?conversationId=<id>` and adds the new bar. The bili
session is the provider thread id bb records on the thread's context usage
events. A thread bili does not know, a stopped bili, or **Show context meter**
off shows no meter. A provider must also be enabled to show its meter. See [SPEC-context-meter.md](SPEC-context-meter.md).

![Context meter above the composer: one bar per request against bili's 400k limit, a fold in red](docs/context-meter.png)

### Context sizes

bili sometimes guesses a model's context window wrong: Codex models get
1,050,000 from the models.dev registry while Codex works with 258,400, and
Claude models are capped at 200,000. bili lets a declaration in its config file
(the file the running bili reports; by default
`~/.config/billion-context/billion-context.json`, or `BILI_CONFIG_FILE` /
`XDG_CONFIG_HOME`) win over its guess:
`providers.<route>.models.<model>.context`. Codex and Kimi Code use `mitm://<host>` from the
session upstream, including its port when present. Claude Code uses the
full upstream endpoint, including any path prefix. Changing the endpoint
leaves old keys in place. Edit or remove them in **bili config** as needed.

Each connected provider has a **Default context size** setting. Enter a
size in thousands of tokens or leave it empty to skip automatic additions.
Codex defaults to `230`, Claude Code to `400` and Kimi Code to `auto`.

After a thread's first answer the plugin reads the session from
`GET /__bili/sessions`. For an enabled provider it adds a missing context
on that provider's route and calls `POST /__bili/config/reload`. It keeps
existing values. In auto mode the plugin waits for ACP to report a window
before checking the session. It checks each thread once per plugin load.
The first turn of a new model still uses bili's guess. If the file contains
comments, trailing commas or other invalid JSON, the plugin leaves it
untouched and logs a warning once.

To fix a size, edit the file in the **bili config** editor below the rows
(**Cancel**, **Save**; **Insert example** appears only while the file is
empty apart from the marker preference). Save checks that the text is a JSON object,
writes it as typed and reloads bili when it runs; the editor picks up models
the plugin adds while it has no unsaved edits. See [SPEC-context-size.md](SPEC-context-size.md).

### Overview panel

The **Billion Context** button (∞) in the bb sidebar footer, next to Provider
usage, opens a compact panel with the ten cards from the bili dashboard's
Overview page in two columns: sessions, requests, compressed and net savings,
compression payback, cache hit rate, input, cached and output tokens, and
spend. Savings are green; payback is green or red by sign. The panel reads
`GET /__bili/overview` at the saved address when it opens, every 30 seconds
while it stays open, and on the reload button. **Open dashboard** links to the
full page. The panel never starts or stops bili.

Host and port are locked while the plugin's bili runs. Start runs
`bili start --host <host> --port <port> [--debug]`; Stop sends SIGTERM to that
process only, then SIGKILL if it does not exit within 5 seconds.

![Billion Context panel in the sidebar footer with the bili dashboard's overview cards](docs/overview-panel.png)

### Claude Code threads

Leave **Endpoint** empty to use `https://api.anthropic.com`. For a corporate
gateway enter its HTTPS base URL before `/v1/messages`, for example
`https://gateway.example/anthropic`. Local loopback relays also accept HTTP.
Only use a trusted endpoint. It receives Claude credentials and prompts.

When routing is active, bb sets `ANTHROPIC_BASE_URL` to
`http://<host>:<port>/bili/<endpoint>` and `DISABLE_AUTO_COMPACT` to `1`
together. Profiles and sign-in stay with Claude Code. If bili is unavailable,
the plugin sets neither variable and Claude uses its own endpoint and
compaction settings. See [Provider routing](SPEC-provider-routing.md).

### Kimi Code threads

Connect **Kimi Code** (`acp-kimi-code`) in bb. When the plugin starts bili it
adds `api.kimi.ai` and `api.kimi.com` to the process's `BILI_MITM_DOMAINS`.
For an external bili, include the Kimi host in its `mitm.domains` or
`BILI_MITM_DOMAINS`. Include your custom HTTPS host there if you use one.
The green status confirms the proxy and certificate are available. An
unlisted host can pass through the proxy without compression.

New local Kimi processes receive `HTTPS_PROXY` pointing at
bili, plus `SSL_CERT_FILE` and `NODE_EXTRA_CA_CERTS` pointing at its combined
CA bundle. The plugin leaves Kimi's API URL, credentials and OAuth profile
alone. Running processes keep their environment.

With **Default context size** set to `auto`, the plugin uses the window Kimi
reports via ACP after a turn. It waits for a positive token count before
adding a missing model. A number sets thousands of tokens and an empty field
skips automatic entries. Existing entries always win.

### Codex threads

With Codex enabled and a healthy bili at the saved address, bb starts new
local Codex provider processes with the following environment.

| Variable                | Value                            |
| ----------------------- | -------------------------------- |
| `HTTPS_PROXY`           | `http://<host>:<port>`           |
| `SSL_CERT_FILE`         | `<bili data>/ca/combined-ca.pem` |
| `NODE_EXTRA_CA_CERTS`   | `<bili data>/ca/root-ca.pem`     |
| `BILLION_CONTEXT_PROXY` | `http://<host>:<port>`           |

`<bili data>` is found the way `bili codex` finds it: the `build-info.json`
next to the installed `bili` names its channel, and the channel names the
folder under `$XDG_DATA_HOME` or `~/.local/share` (`billion-context` for the
`main` channel). bili is looked up once, when the plugin loads; after
reinstalling bili, reload the plugin. When bili is not running, its certificate is missing, or the
thread runs on another machine, nothing is added and Codex starts as usual.
The **Codex** section shows which case applies; a running Codex keeps
the environment it started with. Nothing is written to disk. See
[SPEC-codex-env.md](SPEC-codex-env.md).

## Development

```sh
npm install
npm run typecheck
npm run lint
npm test
bb plugin build .
bb plugin dev .
```

Tests use the Node.js test runner and a fake `bili` in
`tests/fixtures/fake-bili.ts`, each on its own free loopback port. When you
check the plugin by hand in bb, pick an unused port so you do not stop or
confuse a bili you rely on.

Layout:

- `server.ts` — plugin entry: settings storage and validation, RPC methods,
  realtime signal, cleanup on unload.
- `app.tsx` — the settings section, the sidebar overview panel, and the
  context meter above the composer.
- `bili/` — plain modules: settings parsing, health probe, log buffer, the
  process controller and watch, provider environments, overview cards, the
  context meter data, and bili's config file with automatic context sizes.
- `components/ui/`, `lib/`, `hooks/` — vendored bb UI components
  (`npx shadcn add @bb/<name>`); not linted or formatted here.

## Release

Releases are git tags named `vX.Y.Z`. Run `bb plugin publish --check` before
tagging.

## License

Apache-2.0. See [LICENSE](LICENSE).
