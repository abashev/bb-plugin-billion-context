# Spec Delta: Codex environment injection

Status: implemented

## Objective

Route bb's Codex threads through the local bili proxy without global machine
variables. Today the bili variables (`SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`,
`BILLION_CONTEXT_PROXY`) are set for the whole user session, so every process
inherits them whether or not bili is running. With this change the plugin
contributes them only to the Codex provider process that bb starts, the same
way `bili codex` prepares the environment for the codex it launches.

This promotes "Codex environment injection" from the
[V1 spec's Deferred list](SPEC.md#deferred) for Codex only. It relaxes the V1
boundary "never change provider configuration" for one thing: environment
variables of the Codex provider process, contributed through bb's
`bb.providers.experimental_contributeEnv("codex", …)`. Nothing on disk
changes.

## Current behavior

- The plugin starts, stops and watches bili ([SPEC.md](SPEC.md)). It does not
  touch any provider.
- The bili variables are set globally by the user, outside the plugin. A
  stopped bili or a different port leaves every Codex thread pointing at a
  dead proxy.

## How `bili codex` finds the certificate (bili 0.1.219)

Read from the installed bundle
(`~/.local/lib/node_modules/billion-context/dist/chunks/bili-AHHHYHWD.js`).
The certificate does not sit in the install folder. bili uses the install
folder only to learn its release channel, which names the data folder:

1. **Install folder.** `dataChannel()` takes the folder of the running script
   (`dirname(import.meta.url)`) and reads `build-info.json` from that folder or
   its parent. A global npm install has
   `~/.local/lib/node_modules/billion-context/dist/build-info.json`, reached
   through the `~/.local/bin/bili` symlink to `../lib/node_modules/billion-context/dist/index.js`.
2. **Channel.** `"channel": "main"` → `main`. Another valid channel name →
   that name. A script under `src/` or no readable `build-info.json` → `dev`.
3. **Data folder name.** `dataDirName()` = `billion-context` for `main`,
   otherwise `billion-context-<channel>`.
4. **Base.** `$XDG_DATA_HOME` (resolved to an absolute path) when set and
   non-empty, otherwise `~/.local/share`.
5. **Certificates.** `resolveCombinedCaPath()` =
   `<base>/<dataDirName>/ca/combined-ca.pem` (bili's MITM root plus the system
   roots); `resolveCaCertPath()` = `<base>/<dataDirName>/ca/root-ca.pem` (bili's
   root only).

For the codex branch the launcher then builds the environment with
`buildCodexEnv(origin, resolveCombinedCaPath(env), stripInheritedProxy(env))`:

| Variable                | Value                                       |
| ----------------------- | ------------------------------------------- |
| `HTTPS_PROXY`           | proxy origin, e.g. `http://127.0.0.1:18787` |
| `SSL_CERT_FILE`         | `<data>/ca/combined-ca.pem`                 |
| `BILLION_CONTEXT_PROXY` | proxy origin                                |

Inherited proxy variables are removed first. `bili codex` also adds codex
arguments (`-c` provider rewrites, `--no-daemon`, context budget) and a
`CODEX_HOME` overlay with its MCP server; those stay out of scope (see below).

On this machine the result is
`/Users/abashev/.local/share/billion-context/ca/combined-ca.pem`, which matches
the current global `SSL_CERT_FILE`.

## New behavior

- **Locate bili the same way bili does.** Once, when the plugin loads, resolve
  `bili` on the plugin server's `PATH`, follow symlinks to the real script, and
  apply steps 1–5 above (`XDG_DATA_HOME` taken as given, as bili does). The
  result is the data folder and both certificate paths. The plugin starts the
  server from the same resolved path, and the settings page reuses it. A
  reinstall takes effect when the plugin reloads. Only the certificate's
  presence is checked on every request: bili creates it on its first run.
- **Contribute the environment to Codex.** For provider `codex`, the plugin
  returns these entries when injection applies:

  | Variable                | Value                                           | `recordValue` |
  | ----------------------- | ----------------------------------------------- | ------------- |
  | `HTTPS_PROXY`           | `http://<host>:<port>` from the plugin settings | yes           |
  | `SSL_CERT_FILE`         | `<data>/ca/combined-ca.pem`                     | yes           |
  | `NODE_EXTRA_CA_CERTS`   | `<data>/ca/root-ca.pem`                         | yes           |
  | `BILLION_CONTEXT_PROXY` | `http://<host>:<port>`                          | yes           |

  Each entry carries a reason such as
  `billion-context proxy at http://127.0.0.1:18787`. None of the values is a
  secret.

- **When injection applies.** All of these hold at resolve time:
  1. The plugin is installed and enabled (bb calls it only then).
  2. The request is for the bb machine itself, not a remote host.
  3. A healthy bili answers on the configured address — started by the plugin
     or externally (`GET /__bili/health` with `ok: true` and an instance id).
  4. `combined-ca.pem` exists.

  Otherwise the plugin contributes nothing, and Codex starts as it would
  without the plugin.

- **Health line.** `experimental_contributeEnvHealth("codex", …)` reports what
  the next Codex start would get, e.g. "Codex → bili at 127.0.0.1:18787" or
  "Not routed through bili: bili is not running". For another machine it
  reports nothing.
- **Settings page.** One read-only line in the panel shows the resolved
  certificate path and whether Codex will be routed through bili.
- **Timing.** bb resolves the environment when it starts a Codex provider
  process. A change (Start, Stop, new port) affects Codex processes started
  afterwards; a running Codex keeps its environment.

## Success criteria

1. With bili 0.1.219 installed globally, the resolver returns
   `~/.local/share/billion-context/ca/combined-ca.pem` and `root-ca.pem`.
2. Unit tests cover the resolver with fixture install folders: `main`
   channel → `billion-context`; channel `beta` → `billion-context-beta`;
   missing `build-info.json` → `billion-context-dev`; `XDG_DATA_HOME` set →
   used as the base; `bili` reached through a symlink.
3. With a healthy bili on the configured address, a new Codex thread's
   `provider.env-resolved` event lists the four variables with the expected
   values.
4. With bili stopped, on a port with another service, or with the certificate
   missing, the plugin contributes nothing and the health line names the
   reason.
5. Requests for a remote host get nothing: no variables, no health line.
6. With the bili variables removed from bb settings (machine environment) and
   bili running from the plugin, a Codex thread in bb shows its traffic in the
   bili logs.
7. Providers other than `codex` (Claude Code included) get nothing from this
   plugin.
8. Unchanged: start/stop/log behavior from [SPEC.md](SPEC.md), and no files
   are written outside the plugin's own storage.
9. With the bili variables removed from bb settings and the plugin injecting,
   the Codex usage card in bb loads without errors.

## Boundaries (delta)

- **Always** compute paths and the origin on the server from validated
  settings; the origin is the address that was just probed, even if settings
  change during the probe.
- **Ask first** before injecting into any provider other than Codex, or before
  adding codex arguments or a `CODEX_HOME` overlay.
- **Never** write to `~/.codex`, global shell files, launchd or bili's data
  folder; never generate or modify certificates; never inject a proxy that is
  not healthy.

## Out of scope (deferred)

- `bili codex` extras: `-c` provider rewrites for HTTP upstreams, `--no-daemon`,
  context-budget arguments, the `CODEX_HOME` overlay and native bili MCP tools —
  they need codex arguments or config files, not environment variables.
- Claude Code and other providers — Claude uses `ANTHROPIC_BASE_URL`, a
  separate integration.
- Remote machines — bili runs on the bb machine only (V1 boundary).
- Removing the user's current global variables — the user does that by hand.

## Provider usage

`experimental_contributeEnv` does not affect provider usage, so no extra
certificate variable is needed. Checked in bb 0.52.0:

- The Codex usage card is read by the Codex provider bridge itself
  (`fetchCodexUsage` in `provider-codex/dist/host.js`): a Node `fetch` to
  `https://chatgpt.com/backend-api/wham/usage`, not a request from the codex
  binary.
- The bridge process gets the host shell environment plus the machine
  environment from bb settings (`RuntimeManager.getShellEnv()` →
  `applyMachineEnvironment`). That is why usage failed in the earlier test:
  the variables in bb settings reached the bridge, and its Node `fetch` needed
  one more certificate variable to trust bili.
- Plugin entries never reach the bridge process. The host daemon turns them
  into `envVars` of individual requests (`thread/start`, `turn/start`,
  `model/list`, `commands/list`, `provider/health`,
  `provider/installation/*`), and those go to the codex process. The
  `provider.usage` command does not carry `contributedEnv` at all.

Result: with the plugin's variables and nothing bili-related in bb settings,
the usage request goes straight to chatgpt.com, bypasses bili and works
without its certificate. Codex's own rate-limit events
(`account/rateLimits/updated`) come from the codex process and pass through
bili like the rest of its traffic.

## Decisions

1. **Gate on health.** Inject only while a healthy bili answers on the
   configured address; otherwise contribute nothing.
2. **Only add variables.** The four variables above; inherited `HTTP_PROXY`,
   `ALL_PROXY` and `NO_PROXY` stay as they are.
3. **No settings switch.** An installed and enabled plugin is enough.
4. **Global variables live in bb settings** (machine environment). The user
   removes them before the manual check in criterion 6.
5. **No extra certificate variable for provider usage** — see
   [Provider usage](#provider-usage).
