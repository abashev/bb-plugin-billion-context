# Spec Delta: Provider routing in bb

Status: implemented

## Objective

A bb user can choose independently whether new local Codex, Claude Code and Kimi Code
processes use the installed bili proxy. Claude Code can use a trusted corporate
gateway. Codex keeps its existing routing. Standalone terminal launches keep their
existing environment. No `bili plugin install`, MCP registration or session
hooks are required. bili supplies the context tools in
[proxy mode](https://github.com/ranxianglei/billion-context/blob/9c4e7d4b/docs/technical-notes.md#two-compression-modes--who-executes-compress).

This extends [SPEC.md](SPEC.md), [Codex routing](SPEC-codex-env.md),
[model defaults](SPEC-context-size.md) and the
[context meter](SPEC-context-meter.md).

## Settings page

Keep **Status** (server, Start and Stop) and **Settings** (address, logging,
automatic start, meter and compression markers) at the top. Replace the Codex-only introductory
text and status row with provider-specific information. Use one block per
connected provider, in the order below. An unavailable provider has no
block and keeps its saved values.

```text
Codex
  Use for this provider                          [on]
  Default context size                        [230] k
  New Codex processes will use bili.

Claude Code
  Use for this provider                          [on]
  Default context size                        [400] k
  Endpoint                  [https://api.anthropic.com]
  New Claude Code processes will use bili.

Kimi Code
  Use for this provider                          [on]
  Default context size                        [auto]
  New Kimi Code processes will use bili.

bili config
  … existing shared editor …

Logs
  … output from the server started by this plugin …
```

- All switches default to **on** for fresh installs and upgrades.
- Only Claude Code has an **Endpoint** field. It starts empty with
  `https://api.anthropic.com` as a muted placeholder. Clearing the field
  restores this default.
- **Use for this provider** saves immediately. Off leaves only the block title
  and switch visible. Hide all remaining controls and status in that block.
  Switching back on restores the last saved values. Give each control an
  accessible name containing its provider.
- Save text fields on blur. Show errors beside the field and retain the last
  valid setting. A failed edit must not change the other provider.
- **Default context size** retains the existing whole thousands of tokens
  (1 through 100000, with a `k` suffix). Empty disables automatic model
  additions only. Off also skips automatic additions for this provider,
  including queued edits. Keep existing declarations intact. Write one key per new model. Codex and Kimi Code use
  `mitm://<host[:port]>` from the session's upstream. Claude Code uses the
  effective endpoint, including its scheme, port and path prefix. Changing
  the endpoint never moves, deletes or copies declarations. Users can edit
  old or duplicate entries in **bili config**.
- Keep the shared **bili config** editor visible even with all switches off.
  **Logs** remains the last section, below the editor and all provider blocks.
  Preserve the existing visibility rules and retained tail after Stop.

### Context meter

Show the meter in a Codex, Claude Code or Kimi Code thread only when **Show context
meter** and **Use for this provider** are both on and bili has data for
the thread. Turning a provider off immediately hides the meter in all its
open threads, even when a running process still uses bili. Ignore late
updates while hidden. Turning the provider back on restores eligible meters
without a reload or another turn. Leave the global setting and the other
provider's meters unchanged.

## Stored settings and endpoint validation

| Provider ID     | Switch (default)     | Existing size             | Optional upstream base URL |
| --------------- | -------------------- | ------------------------- | -------------------------- |
| `codex`         | `codexEnabled` (on)  | `codexContextSize` (230)  | —                          |
| `claude-code`   | `claudeEnabled` (on) | `claudeContextSize` (400) | `claudeEndpoint` (empty)   |
| `acp-kimi-code` | `kimiEnabled` (on)   | `kimiContextSize` (auto)  | —                          |

Read missing fields independently on upgrade. Preserve explicit false,
cleared sizes and unrelated settings across reloads. Store the Claude endpoint only
in the plugin's bb settings. Routing changes apply to the next provider process
without restarting bili or altering a running process.

### Claude Code endpoint

The endpoint is the upstream API base before Claude appends `/v1/messages`.
Explain that the gateway receives provider credentials and prompts. Use a
trusted gateway compatible with Claude's existing authentication and API.
A forward proxy address belongs in the network configuration.

Trim whitespace and trailing slashes. Preserve the port and path prefix.
Accept absolute HTTPS URLs and loopback HTTP for local
relays. Reject missing hosts, credentials, query strings, fragments, invalid
ports and routes back to this bili listener. Validate on the server. An
invalid stored override disables that route with an actionable error until
corrected. Never echo a rejected value into logs or health messages.

## Provider processes

Use bb's `experimental_contributeEnv` and `experimental_contributeEnvHealth`
for each provider. Only route a local process when its switch is on and the
saved address passes the existing bili health check. A healthy external bili
qualifies. Use a consistent snapshot of the address and provider settings.
Remote hosts and disabled providers get no entries or health contribution.
For unavailable routes contribute no variables and explain why in the enabled
block and provider health. Explain that the client then uses its own settings,
including its own endpoint. Server startup is independent of provider switches.

### Claude Code

Let `origin` be the checked local bili URL and `upstream` the saved endpoint
or `https://api.anthropic.com`. Contribute these two values together.

| Variable               | Value                      |
| ---------------------- | -------------------------- |
| `ANTHROPIC_BASE_URL`   | `<origin>/bili/<upstream>` |
| `DISABLE_AUTO_COMPACT` | `1`                        |

For example, the gateway `https://gateway.example/anthropic/` gives
`<origin>/bili/https://gateway.example/anthropic`. Keep the embedded scheme
intact. Claude needs no bili CA files. Leave account selection,
`CLAUDE_CONFIG_DIR` and authentication to bb and the selected profile.
Without routing, leave Claude's own automatic compaction setting untouched.

### Kimi Code

Use the same certificate check as Codex. Set `HTTPS_PROXY` to the proxy
origin and both `NODE_EXTRA_CA_CERTS` and
`SSL_CERT_FILE` to the combined CA file. Keep Kimi's OAuth endpoint intact.
Append `api.kimi.ai` and `api.kimi.com` to `BILI_MITM_DOMAINS` for the
plugin's bili child. External proxies need the same hosts configured.
The default size `auto` uses the session's reported ACP window in tokens.

### Codex

Preserve [Codex routing](SPEC-codex-env.md), including
the certificate checks and the four variables `HTTPS_PROXY`, `SSL_CERT_FILE`,
`NODE_EXTRA_CA_CERTS` and `BILLION_CONTEXT_PROXY`. The two proxy variables
point at bili. Let Codex select its
[normal upstream](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/model-provider-info/src/lib.rs#L488-L505).
Leave provider usage requests unchanged. The plugin adds no Codex endpoint
field, stored URL, launcher arguments or bridge overrides.

## Project structure and conventions

Target bb 0.52.0, plugin SDK 0.6.255, bili 0.1.219 and the existing strict
TypeScript, React and Zod stack. Keep validation in `bili/settings.ts`,
provider decisions in `server.ts` and `bili/`, and rendering and RPC calls
in `app.tsx`. Follow existing camelCase settings, PascalCase types, explicit
`.ts` imports.

## Verification and success criteria

Run from the repository root for implementation review:

```sh
npm run typecheck
npm run lint
npm test
bb plugin build .
```

Use the Node test runner in `tests/`, fake providers, disposable homes,
test credentials and free loopback ports from `tests/helpers.ts`. Never use
the live default port. Check the settings page and real client launches in
an isolated bb setup.

1. Cover fresh and upgraded settings, all eight switch combinations, reload,
   disconnect/reconnect, invalid edits and clearing each field independently.
   Verify all switches default to on, saved values survive toggling and
   Logs is last. Only Claude Code shows an empty field with a muted URL.
2. Verify exact contributions and health for local, remote, external,
   stopped and unhealthy cases. Missing CA files affect Codex and Kimi Code.
   No stale route or lone `DISABLE_AUTO_COMPACT` survives a failed check.
3. Check the existing Codex route and both the default and custom Claude
   routes. Check Kimi Code with its original OAuth endpoint.
   Verify streaming and the intended upstream in each bili session.
   Clearing the Claude endpoint restores Anthropic on the next launch.
   Editing it never changes the Codex environment or arguments.
4. Verify automatic context entries respect provider enablement, empty sizes
   and existing model values. The shared editor still works independently.
5. In new threads without bili MCP, verify compression creates a block and
   retrieval restores its content. Check parallel Claude subagents and
   resuming an existing thread separately. Record any client limitations.
6. Confirm no provider files changed and ordinary terminal clients received
   no plugin variables. Stop retains its existing ownership guarantees.
7. Open one thread per provider with meter data. Toggle each provider off
   and on and verify only its meter disappears and returns, including with
   an update in flight. With **Show context meter** off, no meters
   appear. Turning it back on restores meters only for enabled providers.

## Boundaries

- **Always** preserve local health and ownership checks, pass arguments as
  separate values and keep credentials out of settings and diagnostics.
- **Ask first** before adding dependencies, widening listener access or
  introducing launcher overrides.
- **Never** install or remove provider plugins, register MCP, add
  `SessionStart` or `SubagentStart` hooks, create a `CODEX_HOME` overlay,
  edit provider profiles, global variables or certificates, or manage an
  external process. Existing bili model declarations and the shared editor
  remain governed by [SPEC-context-size.md](SPEC-context-size.md).
