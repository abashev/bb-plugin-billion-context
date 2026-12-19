# Spec Delta: Overview panel in the sidebar footer

Status: implemented

## Objective

Show bili's headline statistics in bb without opening the bili dashboard.
A button in the bb sidebar footer (bottom left, next to **Provider usage**)
opens a compact panel with the ten cards from the dashboard's Overview page
(`http://<host>:<port>/__bili/#/overview`). Each card shows only its title
and value. The panel helps the user see at a glance whether compression is
paying off.

This is a new requirement. The [V1 spec](SPEC.md) puts every control in
**Settings → Installed plugins → Billion Context**. This change adds one
read-only surface outside Settings. It does not change the existing controls.

## Current behavior

- The plugin only renders a settings section ([SPEC.md](SPEC.md#settings-and-controls)).
- bili's statistics are visible only in the bili web dashboard, under
  `GET /__bili/overview` → `{ overview: {...}, ... }`.

## New behavior

### Entry point

- The plugin registers a sidebar-footer disclosure through
  `app.experimental_sidebarFooter.register({ kind: "disclosure", ... })`. The
  `id` is `overview`, the label is **Billion Context** and the icon is the
  plugin's own ∞ glyph `billion-context/infinity` (`icons/infinity.svg`,
  declared in `bb.branding.experimental_icons`; bb has no built-in
  `Infinity` icon). The same SVG is the plugin's branding icon. bb renders the icon button and opens the panel above
  the footer row. This is the same surface **Provider usage** uses.
- Opening the panel never starts, stops or reconfigures bili.

### Layout

- The header row has the title **Billion Context** on the left and a refresh
  icon button on the right. It matches the Provider usage header in
  placement, size and behaviour. While a refresh is running, the icon spins
  and the button is disabled.
- The body is a grid of 2 columns × 5 rows, in dashboard order, read left to
  right and top to bottom:

| #   | Title               | Value from `overview`            | Formatting (same as the dashboard)             |
| --- | ------------------- | -------------------------------- | ---------------------------------------------- |
| 1   | Total sessions      | `sessions`                       | integer                                        |
| 2   | Total requests      | `requests`                       | `fmtW`, `—` when 0/missing                     |
| 3   | Compressed savings  | `grossSavedTotal`                | `fmtW`, `—` when 0/missing                     |
| 4   | Net savings         | `netSavedTotal` if `hasFoldData` | signed `fmtW`, otherwise `—`                   |
| 5   | Compression payback | `paybackUsdTotal.saved − .spent` | `≈ ` + `fmtUsd`, `—` when no `paybackUsdTotal` |
| 6   | Cache hit rate      | `hitPct`                         | one decimal + `%`, `—` when null               |
| 7   | Input tokens        | `inputTokens`                    | `fmtW`, `—` when 0/missing                     |
| 8   | Cached tokens       | `cachedTokens`                   | `fmtW`, `—` when 0/missing                     |
| 9   | Output tokens       | `outputTokens`                   | `fmtW`, `—` when 0/missing                     |
| 10  | Spend (USD)         | `costUsdTotal` if `hasMoneyData` | `fmtUsd`, otherwise `—`                        |

- Each cell has a small muted title above a larger tabular-number value. The
  panel shows no subtitles. Cells use bb's surface, border and text tokens.
- `fmtW` and `fmtUsd` copy the dashboard formatters: `fmtW` shows
  `1.23B` / `35.7M` / `457K` / `1.1K` / `999`; `fmtUsd` shows 2 decimals at
  or above $1 and 4 decimals below, with `−` for negatives.

### Colours (from the bili dashboard)

| Card                            | Rule                                                      | Light                 | Dark                  |
| ------------------------------- | --------------------------------------------------------- | --------------------- | --------------------- |
| Compressed savings, Net savings | Green whenever a value is shown; a `—` stays neutral      | `#1a7f37`             | `#3fb950`             |
| Compression payback             | Green when net > 0, red when net < 0, neutral at 0 or `—` | `#1a7f37` / `#cf222e` | `#3fb950` / `#f85149` |
| All other cards                 | Default text colour                                       | —                     | —                     |

The light or dark value follows bb's current theme.

### Data and refresh

- A new server RPC method `getOverview` reads
  `GET http://<saved host>:<saved port>/__bili/overview` from the plugin
  server, not from the browser. This avoids CORS and the system proxy (same
  `node:http` path as the health probe, with a 5 s timeout and a body size
  cap). It returns only the ten values above, already validated with zod.
- It works for any healthy bili at the saved address, plugin-owned or
  external.
- The panel loads data when it opens, every 30 s while it stays open, and
  when the user clicks refresh. It does not poll while closed. It keeps the
  last result on screen until the next load finishes.
- States:
  - **Loading (first time):** the ten cells show `—` and the refresh icon spins.
  - **bili not reachable or not bili:** the grid is replaced by one muted line,
    "bili is not running at host:port", plus a link **Open settings** that
    opens the plugin's settings page. A service that answers 404 on
    `/__bili/overview` (another service, or an older bili without the
    endpoint) shows "The service at host:port has no bili overview." instead.
  - **Request failed after earlier success:** keep the last values and show a
    short error line under the grid ("Couldn't refresh overview.").

## Success criteria

1. A sidebar-footer button with the ∞ icon appears next to Provider
   usage. Clicking it opens the panel, and clicking again closes it.
2. With a running bili, the ten values match the dashboard Overview cards for
   the same moment, with the same formatting.
3. The panel has exactly 2 columns and 5 rows in the order above, with no
   subtitles.
4. Compressed and net savings are green. Payback is green or red by sign.
   Colours switch with bb's light and dark themes.
5. The refresh button in the top-right corner re-fetches. It spins and is
   disabled during the request. While the panel is open, it also refreshes
   every 30 s. Closing it stops the timer.
6. A link **Open dashboard** at the bottom of the panel opens
   `http://<host>:<port>/__bili/#/overview`.
7. With bili stopped, the panel shows the not-running line and the settings
   link, and logs no unhandled errors. Opening the panel never launches bili.
8. Tests cover `getOverview` against a fake bili `/__bili/overview` on a free
   port: mapping, missing fields → `—`, timeout and non-bili responses. They
   also cover `fmtW` and `fmtUsd` boundary values. Existing tests stay green.
   `npm run typecheck`, `npm run lint` and `npm test` pass.

## Boundaries (deltas only)

- **Always:** fetch from the server side at the saved address only. Never
  use port 18787 in tests.
- **Ask first:** polling while the panel is closed, or showing subtitles
  and tooltips.
- **Never:** start or stop bili from the panel, or show any field beyond the
  ten listed above (no session titles or upstream URLs).

## Files

| Path                     | Change                                                                     |
| ------------------------ | -------------------------------------------------------------------------- |
| `bili/overview.ts`       | New: fetch `/__bili/overview`, map it to the ten fields, `fmtW` / `fmtUsd` |
| `server.ts`              | New RPC method `getOverview`                                               |
| `app.tsx`                | Register the sidebar-footer disclosure and render the panel                |
| `tests/overview.test.ts` | New tests; fake overview endpoint in `tests/fixtures/`                     |
| `SPEC.md`, `README.md`   | Fold in after the change ships                                             |

## Out of scope (deferred)

- Subtitles, tooltips and dollar breakdowns per card: the panel is meant to stay compact.
- The by-protocol table, recent sessions and system status: those belong in the dashboard.
- Background refresh while the panel is closed: nobody would see the data.

## Decisions

1. While the panel is open, it refreshes every 30 s. It does not refresh while closed.
2. The label is **Billion Context**, the same as the plugin name (`bb.name` in `package.json`).
3. A link **Open dashboard** sits at the bottom of the panel.
