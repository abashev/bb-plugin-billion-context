import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_BARS,
  barFromStatus,
  extendMeter,
  formatLimit,
  meterFromDetail,
  missedRequests,
} from "../bili/meter.ts";

const line = (
  seq: number,
  at: number,
  input: number,
  foldSeq: number | null = null,
) => ({
  seq,
  at,
  input,
  cached: 0,
  output: 10,
  foldSeq,
});

const status = (
  contextTokensAt: number,
  contextTokens: number,
  folds: number[] = [],
  contextLimit = 200000,
  requests: number | null = 4,
) => ({
  ok: true,
  contextLimit,
  requests,
  contextTokens,
  contextTokensAt,
  contextView: { folds: folds.map((at, i) => ({ seq: i + 1, at })) },
});

test("formats the limit in short form", () => {
  assert.equal(formatLimit(200000), "200k");
  assert.equal(formatLimit(272000), "272k");
  assert.equal(formatLimit(128500), "129k");
  assert.equal(formatLimit(1000000), "1M");
  assert.equal(formatLimit(1050000), "1.05M");
  assert.equal(formatLimit(950), "950");
});

test("turns bili's ledger into bars, folds in red", () => {
  const meter = meterFromDetail({
    contextWindow: 200000,
    ledger: {
      lines: [line(1, 100, 40000), line(2, 200, 90000), line(3, 300, 60000, 7)],
    },
  });
  assert.deepEqual(meter, {
    limit: 200000,
    requests: 3,
    bars: [
      { at: 100, tokens: 40000, fold: false },
      { at: 200, tokens: 90000, fold: false },
      { at: 300, tokens: 60000, fold: true },
    ],
  });
});

test("keeps only the newest bars", () => {
  const lines = Array.from({ length: MAX_BARS + 5 }, (_, i) =>
    line(i + 1, i + 1, 1000 * (i + 1)),
  );
  const meter = meterFromDetail({ contextWindow: 200000, ledger: { lines } });
  assert.equal(meter?.bars.length, MAX_BARS);
  assert.equal(meter?.requests, MAX_BARS + 5);
  assert.equal(meter?.bars[0]?.at, 6);
  assert.equal(meter?.bars.at(-1)?.at, MAX_BARS + 5);
});

test("a session without requests has an empty meter", () => {
  assert.deepEqual(
    meterFromDetail({ contextWindow: 272000, ledger: { lines: [] } }),
    { limit: 272000, requests: 0, bars: [] },
  );
});

test("a detail without a limit or a ledger gives no meter", () => {
  assert.equal(meterFromDetail({ ledger: { lines: [] } }), null);
  assert.equal(
    meterFromDetail({ contextWindow: 0, ledger: { lines: [] } }),
    null,
  );
  assert.equal(meterFromDetail({ contextWindow: 200000 }), null);
  assert.equal(meterFromDetail({ error: "not found" }), null);
  assert.equal(meterFromDetail(null), null);
});

test("skips ledger lines that are not requests", () => {
  const meter = meterFromDetail({
    contextWindow: 200000,
    ledger: { lines: [line(1, 100, 40000), { seq: 2 }, line(3, 300, 50000)] },
  });
  assert.deepEqual(
    meter?.bars.map((bar) => bar.at),
    [100, 300],
  );
});

test("a newer context reading is a new bar", () => {
  assert.deepEqual(barFromStatus(status(400, 120000), 300), {
    limit: 200000,
    requests: 4,
    bar: { at: 400, tokens: 120000, fold: false },
  });
});

test("the same context reading adds no bar but still gives the limit", () => {
  assert.deepEqual(barFromStatus(status(300, 120000, [], 272000), 300), {
    limit: 272000,
    requests: 4,
    bar: null,
  });
});

test("a fold since the last bar makes the new bar red", () => {
  assert.equal(barFromStatus(status(400, 90000, [350]), 300)?.bar?.fold, true);
  // Older folds belong to earlier bars.
  assert.equal(barFromStatus(status(400, 90000, [250]), 300)?.bar?.fold, false);
});

test("with no bars yet any reading is new", () => {
  assert.deepEqual(barFromStatus(status(400, 5000), null)?.bar, {
    at: 400,
    tokens: 5000,
    fold: false,
  });
});

test("a status without a reading or limit gives nothing", () => {
  assert.equal(barFromStatus({ ok: false, error: "bad" }, 300), null);
  assert.deepEqual(
    barFromStatus({ ok: true, contextLimit: 200000, contextTokens: null }, 300),
    { limit: 200000, requests: null, bar: null },
  );
  assert.equal(barFromStatus({ ok: true, contextLimit: null }, 300), null);
});

test("a status without a request count still gives a bar", () => {
  assert.equal(
    barFromStatus(status(400, 5000, [], 200000, null), 300)?.requests,
    null,
  );
});

const bar = (at: number, tokens = 1000) => ({ at, tokens, fold: false });

test("an update adds its bar and limit", () => {
  const meter = { limit: 200000, requests: 2, bars: [bar(1), bar(2)] };
  const update = { limit: 272000, requests: 3, bar: bar(3) };
  assert.equal(missedRequests(meter, update), false);
  assert.deepEqual(extendMeter(meter, update), {
    limit: 272000,
    requests: 3,
    bars: [bar(1), bar(2), bar(3)],
  });
});

test("an update without a bar only changes the limit", () => {
  const meter = { limit: 200000, requests: 2, bars: [bar(1), bar(2)] };
  const update = { limit: 1000000, requests: 2, bar: null };
  assert.equal(missedRequests(meter, update), false);
  assert.deepEqual(extendMeter(meter, update), { ...meter, limit: 1000000 });
});

test("a jump in requests means bars were missed", () => {
  const meter = { limit: 200000, requests: 2, bars: [bar(1), bar(2)] };
  assert.equal(
    missedRequests(meter, { limit: 200000, requests: 5, bar: bar(5) }),
    true,
  );
  assert.equal(
    missedRequests(meter, { limit: 200000, requests: 3, bar: null }),
    true,
  );
  assert.equal(
    missedRequests(meter, { limit: 200000, requests: null, bar: bar(5) }),
    false,
  );
});

test("the meter keeps the newest bars", () => {
  const bars = Array.from({ length: MAX_BARS }, (_, index) => bar(index));
  const meter = { limit: 200000, requests: MAX_BARS + 10, bars };
  const next = extendMeter(meter, {
    limit: 200000,
    requests: MAX_BARS + 11,
    bar: bar(MAX_BARS),
  });
  assert.equal(next.bars.length, MAX_BARS);
  assert.equal(next.bars[0]?.at, 1);
  assert.equal(next.bars.at(-1)?.at, MAX_BARS);
});
