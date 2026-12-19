# Implementation plan: overview panel

This plan implements [SPEC-overview-panel.md](../SPEC-overview-panel.md).

## Decisions

- **The server formats the cards.** Following the rule that decisions belong
  in `server.ts` and `bili/`, `bili/overview.ts` turns the `/__bili/overview`
  body into ten `{ id, title, value, tone }` cards. The panel only lays them
  out. The formatting and colour rules are therefore covered by Node tests.
- **The fetch uses the same transport as the health probe.** It sends a plain
  `node:http` GET with `agent: false`, a timeout and a body cap, so the
  system proxy and CORS never apply. The body cap is 4 MB, because the
  overview body grows with the `recent` and `byProtocol` lists.
- **One RPC method.** `getOverview` returns `{ address, dashboardUrl,
result }`. `result` is either `{ ok: true, cards }` or
  `{ ok: false, message }`. It never touches the controller's state.
- **Polling lives in the panel component.** The panel loads when it mounts
  and every 30 s while it stays mounted. bb mounts it only while the
  disclosure is open, so closing the panel stops the timer.
- **Colours.** Cards use the dashboard's hex values, light and dark. The
  dark value is applied through bb's `.dark` class.

## Tasks

- [x] **1. `bili/overview.ts` with tests**
  - `formatTokens` (`fmtW`), `formatUsd` (`fmtUsd`), `toCards(body)`,
    `fetchOverview(host, port, timeoutMs)`.
  - Acceptance: the ten cards are in spec order. Missing fields give `—`.
    The tones are good/bad/null as specified. The fetch reports unreachable,
    non-bili, timeout and oversized responses as errors.
  - Verify: `npm test` (`tests/overview.test.ts`, free ports only).
- [x] **2. RPC `getOverview` in `server.ts`**
  - Acceptance: it uses the saved host and port. The dashboard URL brackets
    IPv6 hosts. A server test exercises it through the plugin factory.
  - Verify: `npm test`, `npm run typecheck`.
- [x] **3. Sidebar-footer disclosure in `app.tsx`**
  - Acceptance: the header matches Provider usage (title, reload with spin,
    collapse). The body is a 2×5 grid with the not-running and stale-error
    states, the **Open dashboard** link at the bottom and the 30 s polling.
  - Verify: `npm run typecheck`, `npm run lint`, `bb plugin build .`, then a
    manual check in bb.
- [x] **4. Docs**
  - Fold the change into `SPEC.md` and `README.md`, and mark the delta
    `Status: implemented`.

## Risks

- `experimental_sidebarFooter` is an experimental API. If it is missing at
  runtime, guard the call so the settings section still loads.
