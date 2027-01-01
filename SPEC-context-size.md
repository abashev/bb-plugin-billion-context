# Spec Delta: Context window sizes for bili

Status: implemented (revision 2)

## Objective

bili often guesses the context window wrong for threads started from bb:

- **Codex** (`gpt-6.3-astra`, `gpt-6-sol`, `gpt-6-luna`): bili uses 1,050,000
  from the models.dev registry. Codex itself works with 258,400
  (272,000 × 95% from `~/.codex/models_cache.json`). bili has a Codex
  catalog lookup, but it turns on only for a `codex…` User-Agent, and Codex
  under bb says `bb/0.179.0 … (bb; 1.0.0)`.
- **Claude** (`claude-opus-5-5`): bb reports a 1,000,000 window, bili caps
  every `claude-*` model at 200,000 unless the request carries a
  `context-1m` beta header or a `[1m]` suffix (bili #1321).

A wrong window makes bili compress too late (Codex) or too early (Claude),
and the context meter's limit line shows the wrong number.

bili lets a per-model declaration in its config file override the
registry and the Claude cap:
`providers.<route>.models.<model>.context`. bb already knows the right
number: every thread reports `modelContextWindow` in its
`thread/contextWindowUsage/updated` events (258400 for Codex, 1000000 for
Opus). The plugin closes the gap simply: the first time it sees a model,
it adds that model to bili's config file with a default size the user
chose for the model's provider, and never touches the entry again. The
user corrects any size by editing the file on the settings page.

## Current Behavior

The plugin never reads or writes bili's config file
(`~/.config/billion-context/billion-context.json`, today
`{ "providers": {} }`). bili sizes windows from its registry and built-in
table, as described above. See [SPEC.md](SPEC.md),
[SPEC-context-meter.md](SPEC-context-meter.md).

## New Behavior

### Settings: default context size per provider

- The plugin's settings show one row per supported provider that is
  connected in bb (`bb.sdk.providers.list()`, `available: true`):
  - **Codex** (`codex`): "Default context size", stored as
    `codexContextSize`, default 230 (230,000 tokens);
  - **Claude Code** (`claude-code`): "Default context size", stored as
    `claudeContextSize`, default 400 (400,000 tokens).
  - **Kimi Code** (`acp-kimi-code`) stores `kimiContextSize`, default `auto`.
    In auto mode use the latest usage event's positive integer
    `modelContextWindow` in tokens. Retry on the next answer if missing.
    Kimi uses the same MITM route key as Codex.
- A provider that is not connected has no row; its stored value is kept.
- Each row accepts a number in thousands of tokens with a small `k`
  to the right of the field (`200` means 200,000), saved on blur like Host
  and Port: a whole number from 1 to 100000, or empty. Empty means "do not
  add models of this provider". The file gets the value × 1000.
- Below these rows: the **bili config** block (note, file path,
  **Insert example** while the file is empty, editor, **Cancel**,
  **Save**), always shown.

### Adding models for enabled providers

- The plugin server listens to bb's `thread.idle` event (a turn finished).
  For a thread it has not checked yet whose provider is `codex`,
  `acp-kimi-code` or `claude-code` with routing enabled and a non-empty default, it reads the thread's latest
  `thread/contextWindowUsage/updated` event for `providerThreadId` (the
  bili session id). No such event yet: the thread stays unchecked and is
  tried on its next answer.
- The thread is then marked checked: later answers in it cost no bb, bili
  or file access for this feature. The checked list lives in memory for
  the plugin's lifetime.
- The plugin asks bili for the session's `model` and
  `upstreamOrigin` (one `GET /__bili/sessions`). It chooses one route
  key from the provider (see Decisions). Only for that route,
  where `providers[route].models[model]` has no `context` it adds
  `context: <default>`. An existing value is never changed, whatever it is.
- If anything was added it writes the file (other keys kept, atomic
  write), calls `POST /__bili/config/reload`, and logs one line:
  `Added gpt-6-luna to bili config (mitm://chatgpt.com): 230000`.
- The first turn of a model bili has not seen is still sized by bili's
  guess; requests after the reload use the file.
- If the file is not valid strict JSON (for example the user added
  comments), the plugin does not touch it and logs one line:
  `Not updating <path>: <parse error>`, once per plugin load.

### bili config editor

- A short note: "bili may guess a model's context window wrong. The plugin
  adds each new model here with the default size above; change a model's
  `context` to fix it." followed by the file path;
- an **Insert example** link that adds an example `providers` block to the
  editor without saving. Show it for blank text or an object containing
  only an optional empty `providers` and an optional boolean
  `compress.visibilityMarkers`. Keep that preference in the example.
- a multi-line monospace editor with the file's current text; when the
  plugin adds a model and the editor has no unsaved edits, the editor
  shows the new text;
- a **Cancel** button that puts back the text last loaded or saved,
  enabled only when the text differs from it;
- a **Save** button, enabled only when the text differs from what was
  loaded. Save checks that the text is a JSON object (`JSON.parse`),
  rejects a change to the original path or file contents during editing,
  writes the text as typed (temp file + rename), then calls
  `POST /__bili/config/reload` if bili is running. A parse error is shown
  under the editor and nothing is written.
- If the file does not exist, the editor starts with
  `{ "providers": {} }` and Save creates it.

### Config file location

- The `path` a running bili reports in `GET /__bili/config`, asked again
  for every read and write, so a bili started with `--config` or in
  another environment is followed;
- when bili does not answer: `BILI_CONFIG_FILE` if set, else
  `${XDG_CONFIG_HOME:-~/.config}/billion-context/billion-context.json`,
  read from the plugin's environment, the same environment the plugin
  starts bili with.

## Success Criteria

1. With bili running, a new Codex thread whose model is not in the file
   ends up with `context: 230000` (the Codex default 230k) for that model
   under `mitm://chatgpt.com` after its first
   turn; bili's `contextLimit` for the session becomes 230000 on the next
   request.
2. Same for a Claude Code thread with a new model: the Claude default
   (400k → 400000) under the configured endpoint (default `https://api.anthropic.com`).
3. A model already in the file keeps its value, even when it differs from
   the default; the file is not written and bili is not reloaded.
4. Other keys and values in the file stay unchanged after an addition.
5. After the first answer, later turns in the same thread make no bb event
   reads, no bili requests and no file access for this feature.
6. An empty default for a provider adds nothing for its threads.
7. The settings page shows a default-size row only for connected
   providers, in thousands with a `k` after the field; invalid numbers are
   refused with a field error.
8. A file with comments or bad JSON is never rewritten; the log has one
   line about it.
9. The editor shows the file text and picks up a plugin addition when it
   has no unsaved edits; Save is disabled until the text changes; Save
   writes byte for byte and reloads bili; invalid JSON shows an error and
   writes nothing; Insert example fills the editor without saving and is
   shown only for an otherwise empty file, ignoring the marker flag; Cancel restores the loaded text;
   the file path is the one the running bili reports.
10. With bili stopped nothing is added; manual Save still writes the file.
11. `npm run typecheck`, `npm run lint`, `npm test`, `bb plugin build .`
    pass; new logic has unit tests against a temp file and a fake bili.

## Boundaries

- Always: add only missing `providers.<route>.models.<model>.context`
  entries; atomic writes; reload bili through its own endpoint.
- Ask first: adding automatic edits beyond model sizes and the [marker default](SPEC.md#settings-and-controls); adding a dependency
  (for example a JSONC parser to keep comments).
- Never: change an existing value automatically; rewrite a file that does
  not parse; restart bili to apply the config.

## Out of Scope (Deferred)

- Keeping comments/JSONC formatting on automatic writes (needs a JSONC
  editing dependency).
- Reading the config path from an external bili started with a different
  environment (`GET /__bili/config` returns `path`).
- `output` (max output tokens) declarations.
- Removing or updating entries the plugin added; sizes for providers other
  than Codex, Claude Code and Kimi Code.
- Fixing bili itself (recognise Codex by `originator=bb`, drop the Claude
  cap for Opus 5.5) — an upstream issue.

## Decisions

1. **One route per provider.** Checked by hand on 2026-12-19 with bili
   0.1.219: a Codex request through `HTTPS_PROXY` picked up the size only
   under `mitm://chatgpt.com` (`https://chatgpt.com` left it at 1050000);
   Claude Code through `/bili/https://api.anthropic.com` picked it up under
   `https://api.anthropic.com` (`windowSource: configured`, 1000000).
   Follow [provider routing](SPEC-provider-routing.md). Codex and Kimi Code use the
   session host and port under `mitm://`. Claude Code uses the effective
   upstream URL including any path prefix. Existing keys stay in the file
   until the user edits them.
2. **Add only.** The plugin adds a missing model once, with the
   provider's default, and never changes an existing value; corrections
   are the user's, in the editor. (Revision 1 wrote the size bb reported
   and overwrote; dropped because bb reports it only after the first turn
   and the user wants a predictable file.)
3. **Switches.** Disabling a provider or clearing its default stops additions.
