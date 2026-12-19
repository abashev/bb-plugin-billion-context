// Context meter data: one bar per request against bili's context limit, as in
// the bili dashboard's Context trajectory.
//
// History comes once from GET /__bili/sessions/<id>/detail (`ledger.lines`,
// large); updates come from GET /__bili/plugin/status (small). The newest
// ledger line and the status reading share `at` and token count, so a status
// reading newer than the newest bar is a new request. Folds are matched by
// time: a fold between the previous bar and the new one marks the new bar.
// No Node imports: the app uses formatLimit and MAX_BARS too.
import { z } from "zod";

export type MeterBar = { at: number; tokens: number; fold: boolean };
/** `requests` counts every request, also those older than the newest bars. */
export type Meter = { limit: number; requests: number; bars: MeterBar[] };
/** `requests` is `null` when bili does not say; a jump means missed bars. */
export type MeterUpdate = {
  limit: number;
  requests: number | null;
  bar: MeterBar | null;
};

/** More than fit a quarter of the widest composer at 4 px per bar. */
export const MAX_BARS = 200;

const positive = z.number().finite().positive();
const finite = z.number().finite();

const detailSchema = z.object({
  contextWindow: positive,
  ledger: z.object({ lines: z.array(z.unknown()) }),
});

const lineSchema = z.object({
  at: finite,
  input: finite,
  foldSeq: z.number().nullish(),
});

const statusSchema = z.object({
  contextLimit: positive,
  contextTokens: finite.nullish(),
  contextTokensAt: finite.nullish(),
  requests: z.number().int().nonnegative().nullish().catch(null),
  contextView: z
    .object({ folds: z.array(z.object({ at: finite })).catch([]) })
    .nullish(),
});

/** `200k`, `272k`, `1M`, `1.05M`. */
export function formatLimit(tokens: number): string {
  if (tokens >= 1e6) return `${Number((tokens / 1e6).toFixed(2))}M`;
  if (tokens >= 1e3) return `${Math.round(tokens / 1e3)}k`;
  return String(Math.round(tokens));
}

/** The meter from a session's detail; `null` when it is not one. */
export function meterFromDetail(json: unknown): Meter | null {
  const detail = detailSchema.safeParse(json);
  if (!detail.success) return null;
  const bars: MeterBar[] = [];
  for (const raw of detail.data.ledger.lines) {
    const line = lineSchema.safeParse(raw);
    if (!line.success) continue;
    const { at, input, foldSeq } = line.data;
    bars.push({ at, tokens: input, fold: foldSeq != null });
  }
  return {
    limit: detail.data.contextWindow,
    requests: bars.length,
    bars: bars.slice(-MAX_BARS),
  };
}

/**
 * The limit and, when the reading is newer than `since` (the newest bar's
 * `at`, `null` with no bars), the new bar.
 */
export function barFromStatus(
  json: unknown,
  since: number | null,
): MeterUpdate | null {
  const status = statusSchema.safeParse(json);
  if (!status.success) return null;
  const { contextLimit, contextTokens, contextTokensAt, contextView } =
    status.data;
  const requests = status.data.requests ?? null;
  if (
    contextTokens == null ||
    contextTokensAt == null ||
    (since !== null && contextTokensAt <= since)
  )
    return { limit: contextLimit, requests, bar: null };
  const fold = (contextView?.folds ?? []).some(
    (entry) =>
      entry.at <= contextTokensAt && (since === null || entry.at > since),
  );
  return {
    limit: contextLimit,
    requests,
    bar: { at: contextTokensAt, tokens: contextTokens, fold },
  };
}

/**
 * Whether bili saw requests the meter has no bars for (the thread ran while
 * no meter was open, or an event was lost); then the history is loaded again.
 */
export function missedRequests(meter: Meter, update: MeterUpdate): boolean {
  if (update.requests === null) return false;
  return update.requests !== meter.requests + (update.bar ? 1 : 0);
}

/** The meter with the update's limit and its bar, if any, at the end. */
export function extendMeter(meter: Meter, update: MeterUpdate): Meter {
  if (update.bar === null) return { ...meter, limit: update.limit };
  return {
    limit: update.limit,
    requests: meter.requests + 1,
    bars: [...meter.bars, update.bar].slice(-MAX_BARS),
  };
}
