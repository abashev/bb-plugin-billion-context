# bb-plugin-billion-context

A [bb](https://getbb.app) plugin that starts, stops, and watches a local
[billion-context](https://github.com/ranxianglei/billion-context) proxy
(`bili`) from bb settings, with a live health status and the process output.

The behaviour is specified in [SPEC.md](SPEC.md); the implementation plan is in
[docs/PLAN.md](docs/PLAN.md). The overview panel was added through
[SPEC-overview-panel.md](SPEC-overview-panel.md).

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

The **Billion Context server** section runs only the bili proxy. Agents go
through it once each provider is set up as described in the billion-context
[quickstart](https://github.com/ranxianglei/billion-context#quickstart); the
section links there too.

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
- `app.tsx` — the settings section.
- `bili/` — plain modules: settings parsing, health probe, log buffer, and the
  process controller.
- `components/ui/`, `lib/`, `hooks/` — vendored bb UI components
  (`npx shadcn add @bb/<name>`); not linted or formatted here.

## Release

Releases are git tags named `vX.Y.Z`. Run `bb plugin publish --check` before
tagging.

## License

Apache-2.0. See [LICENSE](LICENSE).
