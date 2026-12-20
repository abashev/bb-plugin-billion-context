# Spec Delta: Context meter above the composer

Status: implemented

## Objective

A small context meter in every thread, above the composer on the right. At a
glance it shows how big the thread's context has been, turn after turn,
against the context window limit. It helps the user see when bili's
compression kicks in and how close a thread gets to the limit, without
opening the context ring's popover.

The meter has its own switch in the plugin's settings, on by default.

## Current Behavior

The plugin contributes a settings page and the Codex environment (see
[SPEC.md](SPEC.md), [SPEC-codex-env.md](SPEC-codex-env.md),
[SPEC-autostart.md](SPEC-autostart.md)). It draws nothing in threads.
bb's own context ring at the bottom of the composer shows only the latest
used / window ratio.

## New Behavior

### Placement and look

- The meter is a composer banner (`app.composer.customize`, scope `thread`,
  `chrome: "bare"`). It renders in the stack right above an existing
  thread's composer, not on the New thread screen or in queued-message
  editors (variant A of the mockups; floating over the transcript was
  rejected because bb's SDK does not promise it).
- It sits at the right edge and takes a quarter of the composer's width.
- It is transparent: no card, no background, no border. Only the line, the
  label and the bars are drawn, in bb's theme colors, so it works in light
  and dark themes.
- Height is about 32 px.

### What it draws

- **Limit line.** A dashed horizontal line at the top of the bar area is the
  context window limit. The label with the limit in short form (`200k`,
  `272k`, `1M`) stands to the left of the chart, level with the line.
- **Limit value.** The limit is bili's own limit for the session
  (`contextLimit` from bili), the number bili compares the context with
  when it decides to compress. Not bb's `modelContextWindow`.
- **Bars.** One bar per request, as in bili's Context trajectory: height is
  the request's input tokens against the limit, capped at the line. Bars are
  about 3 px wide with 1 px gaps; as many as fit, older ones fall off the
  left. The newest bar uses the foreground color, older ones a dimmer
  shade, and requests where bili folded context (compression) are red.
- **Tooltip.** Hovering the meter shows the newest value, for example
  `107k / 200k`.
- **No data.** A thread bili does not know (bili stopped, the thread's
  traffic not going through bili, no requests yet) shows no meter.

### Data from bili

The plugin server reads bili and sends the app only the bars and the limit.
The bili session is the thread's `providerThreadId` (checked: this thread's
`providerThreadId` is its bili session id).

- **History, once per thread open:** `GET /__bili/sessions/<id>/detail`,
  `ledger.lines[]` (`input`, `foldSeq`) and `contextWindow`. This is the same
  data bili's Context trajectory draws from; the response is large (about
  600 KB for a long session, ~25 ms on localhost), so it is read only when a
  thread's meter mounts, not on every update.
- **Updates:** `GET /__bili/plugin/status?conversationId=<id>` (about 9 KB):
  `contextLimit`, `contextTokens`, `contextTokensAt` and `contextView.folds`.
  A new `contextTokensAt` adds a bar; a new fold marks it red.

### Updates

- The meter asks for an update when bb's context ring would change: when the
  thread's realtime change carries `thread/contextWindowUsage/updated`,
  `thread/context/cleared` or `thread/compacted`.
- No polling: an idle thread does not cause requests.

### Setting

- The settings page gets a switch **Show context meter**, on by default,
  saved with the other settings (`showMeter: boolean`).
- Turning it off hides the meter in all open threads without a reload;
  turning it on restores meters for enabled providers with data.
- [Provider switches](SPEC-provider-routing.md) hide and restore the
  corresponding meters immediately. Ignore stale requests on a switch
  change. Resolve the provider from the thread and apply both settings
  to history and updates.

## Success Criteria

1. With the switch on, an existing thread whose traffic goes through bili
   shows the meter above the composer on the right, a quarter of the
   composer wide, with no background.
2. The limit label left of the chart shows bili's limit, `200k` for this
   kind of session.
3. Opening a thread shows its history right away, matching bili's Context
   trajectory for the session (same shape, folds in red).
4. After each agent turn the meter gains a bar; the tooltip shows bili's
   current context and limit.
5. A thread bili does not know shows no meter and no errors.
6. With the switch off, no thread shows the meter; switching back on shows
   it, without reloading bb.
7. Old stored settings without `showMeter` load with the meter on.
8. The New thread screen and queued-message editors show no meter.
9. Unit tests cover limit formatting, mapping bili's detail and status to
   bars (folds, trimming, new bar on new `contextTokensAt`), the RPC for an
   unknown session, and the setting's default and save; `npm test`,
   `npm run typecheck`, `npm run lint`, `bb plugin build .` pass.

What must not change: the settings page's existing controls, automatic
start, the Codex environment.

## Boundaries

- Inherits SPEC.md's boundaries.
- New: the plugin now contributes a frontend surface in threads
  (`app.composer.customize` banner). It does not replace bb's composer or
  context ring.
- Reads bili's HTTP API only (GET); never writes to bili.

## Out of Scope (Deferred)

- Per-category bars (system, tools, messages) — bili has them in `contextView.categories`, not asked for now.
- The meter on the New thread screen or in the thread context card.
- A configurable limit — the limit follows bili.
