# Plan: Context meter above the composer

Implements [SPEC-context-meter.md](../SPEC-context-meter.md).

## Facts checked before planning

- bili's `detail` `ledger.lines` has one line per request (`lines.length` equals
  the session's `requests`); the newest line's `at` and `input` equal
  `plugin/status`'s `contextTokensAt` and `contextTokens`. So a status whose
  `contextTokensAt` is newer than the newest bar is a new request.
- A fold's `at` falls between the previous request's `at` and the request it
  is marked on (`foldSeq` numbering differs from `contextView.folds[].seq`, so
  folds are matched by time, not by seq).
- bb's thread has no `providerThreadId` field. The thread's
  `thread/contextWindowUsage/updated` events carry it in
  `data.providerThreadId`; the server reads the newest one with
  `bb.sdk.threads.events.list({ threadId, types, order: "desc", limit: 1 })`.

## Components

1. **`bili/meter.ts`** (new, pure + one HTTP helper)
   - `formatLimit(tokens)`: `200000 → "200k"`, `272000 → "272k"`,
     `1000000 → "1M"`, `1050000 → "1.05M"`.
   - `MeterBar = { at, tokens, fold }`, `Meter = { limit, bars }`.
   - `meterFromDetail(json)`: `contextWindow` + `ledger.lines` → `Meter`,
     newest `MAX_BARS` kept; `null` when the shape is wrong.
   - `barFromStatus(json, since)`: `{ limit, bar | null }`; `bar` only when
     `contextTokensAt > since`, red when a fold's `at` is in `(since, at]`.
   - `getJson(host, port, path, timeoutMs)`: GET over `node:http`, `null` on
     any failure (like `fetchOverview`, never throws).
2. **`bili/settings.ts`**: `showMeter: boolean`, default `true`, stored schema
   `.catch(true)`, `SettingsEdit.showMeter?`.
3. **`server.ts`**
   - RPC `getMeter({ threadId })` → `Meter | null`: `null` when `showMeter` is
     off, no bili session for the thread, or bili does not answer.
   - RPC `getMeterUpdate({ threadId, since })` → `{ limit, bar } | null`.
   - Session id lookup via thread events (see above).
   - `METER_CHANNEL` realtime publish after settings are saved, so open
     meters show or hide.
   - `saveSettings` accepts `showMeter`; view carries it.
4. **`app.tsx`**
   - `app.composer.customize({ id: "context-meter", scopes: ["thread"],
banners: [{ id: "context-meter", chrome: "bare", component:
ContextMeter }] })`.
   - `ContextMeter`: `useComposer().scope.threadId`; loads `getMeter` on
     mount and on `METER_CHANNEL`; subscribes to `thread:changed` for its
     thread and calls `getMeterUpdate` on the three event types; draws the
     label, dashed line and bars (CSS, theme variables); `title` tooltip.
   - Settings page: switch **Show context meter**.
5. **Docs**: README section, PLUGIN_OVERVIEW, SPEC.md (new surface), spec
   status.

## Order and risks

Settings → meter.ts → server RPCs → app → docs. Risk: the banner's width and
transparency inside bb's composer stack can only be checked in bb (manual
check, Task 5). Risk: `thread:changed` events without `metadata.eventTypes`;
then the meter updates on any change of its thread, still cheap (9 KB).

## Tasks

- [x] Task 1: `showMeter` setting
  - Acceptance: default on; old stored settings load with it on; saved and
    returned by `saveSettings`.
  - Verify: `npm test -- tests/settings.test.ts`
  - Files: `bili/settings.ts`, `tests/settings.test.ts`
- [x] Task 2: `bili/meter.ts`
  - Acceptance: formatting, detail → bars (folds, trimming, bad shape → null),
    status → bar (new / same `contextTokensAt`, fold window).
  - Verify: `npm test -- tests/meter.test.ts`
  - Files: `bili/meter.ts`, `tests/meter.test.ts`
- [x] Task 3: server RPCs
  - Acceptance: `getMeter` / `getMeterUpdate` against a fake bili HTTP server
    and a stubbed thread events list; `null` for unknown session, bili down,
    switch off; channel published on save.
  - Verify: `npm test`, `npm run typecheck`
  - Files: `server.ts`, `tests/meter.test.ts` or `tests/server.test.ts`,
    `tests/helpers.ts`
- [x] Task 4: meter in the app + settings switch
  - Acceptance: banner registered for thread scope only; switch saves.
  - Verify: `npm run typecheck`, `npm run lint`, `bb plugin build .`
  - Files: `app.tsx`
- [x] Task 5: docs, install, manual check (criteria 1–6, 8)
  - Verify: `bb plugin install --yes "$PWD"`, open this thread in bb.
  - Files: `README.md`, `PLUGIN_OVERVIEW.md`, `SPEC.md`,
    `SPEC-context-meter.md`
