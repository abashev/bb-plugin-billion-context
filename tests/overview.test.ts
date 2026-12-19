import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:net";
import { test } from "node:test";
import {
  dashboardUrl,
  fetchOverview,
  formatAddress,
  formatTokens,
  formatUsd,
  toCards,
} from "../bili/overview.ts";
import { HOST, close, freePort, listenSilentTcp } from "./helpers.ts";

/** Values behind the dashboard figures quoted in the spec request. */
const SAMPLE = {
  sessions: 33,
  live: 26,
  requests: 1100,
  inputTokens: 100_800_000,
  cachedTokens: 94_500_000,
  outputTokens: 774_000,
  grossSavedTotal: 35_700_000,
  netSavedTotal: 34_300_000,
  hasFoldData: true,
  paybackUsdTotal: { saved: 7.1365, spent: 6.8818, turns: 900 },
  hitPct: 94,
  hasMoneyData: true,
  costUsdTotal: 62.45,
};

const byId = (cards: ReturnType<typeof toCards>) =>
  Object.fromEntries(cards.map((card) => [card.id, card]));

test("formatTokens matches the dashboard's fmtW tiers", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(1000), "1.0K");
  assert.equal(formatTokens(1128), "1.1K");
  assert.equal(formatTokens(9999), "10.0K");
  assert.equal(formatTokens(10_000), "10K");
  assert.equal(formatTokens(457_150), "457K");
  assert.equal(formatTokens(1_000_000), "1.0M");
  assert.equal(formatTokens(35_682_267), "35.7M");
  assert.equal(formatTokens(1_234_567_890), "1.23B");
  assert.equal(formatTokens(-2500), "-2.5K");
});

test("formatUsd keeps four decimals under a dollar and two above", () => {
  assert.equal(formatUsd(0), "$0.0000");
  assert.equal(formatUsd(0.2545), "$0.2545");
  assert.equal(formatUsd(1), "$1.00");
  assert.equal(formatUsd(62.451), "$62.45");
  assert.equal(formatUsd(-0.5), "−$0.5000");
});

test("cards come in dashboard order with dashboard formatting", () => {
  const cards = toCards(SAMPLE);
  assert.deepEqual(
    cards.map((card) => [card.title, card.value]),
    [
      ["Total sessions", "33"],
      ["Total requests", "1.1K"],
      ["Compressed savings", "35.7M"],
      ["Net savings", "34.3M"],
      ["Compression payback", "≈ $0.2547"],
      ["Cache hit rate", "94.0%"],
      ["Input tokens", "100.8M"],
      ["Cached tokens", "94.5M"],
      ["Output tokens", "774K"],
      ["Spend (USD)", "$62.45"],
    ],
  );
});

test("savings are green and payback is coloured by its sign", () => {
  const cards = byId(toCards(SAMPLE));
  assert.equal(cards.gross?.tone, "good");
  assert.equal(cards.net?.tone, "good");
  assert.equal(cards.payback?.tone, "good");
  for (const id of ["sessions", "requests", "hitPct", "spend"]) {
    assert.equal(cards[id]?.tone, null, id);
  }

  const losing = byId(
    toCards({ ...SAMPLE, paybackUsdTotal: { saved: 1, spent: 1.5 } }),
  );
  assert.equal(losing.payback?.value, "≈ −$0.5000");
  assert.equal(losing.payback?.tone, "bad");

  const even = byId(
    toCards({ ...SAMPLE, paybackUsdTotal: { saved: 1, spent: 1 } }),
  );
  assert.equal(even.payback?.tone, null);
});

test("missing data shows a dash without colour", () => {
  const cards = toCards({});
  assert.equal(cards.length, 10);
  const values = byId(cards);
  assert.equal(values.sessions?.value, "0");
  for (const id of [
    "requests",
    "gross",
    "net",
    "payback",
    "hitPct",
    "input",
    "cached",
    "output",
    "spend",
  ]) {
    assert.equal(values[id]?.value, "—", id);
    assert.equal(values[id]?.tone, null, id);
  }
});

test("negative net savings keep their sign", () => {
  const cards = byId(toCards({ hasFoldData: true, netSavedTotal: -12_345 }));
  assert.equal(cards.net?.value, "-12K");
});

test("addresses and dashboard links bracket IPv6 hosts", () => {
  assert.equal(formatAddress("127.0.0.1", 9000), "127.0.0.1:9000");
  assert.equal(formatAddress("::1", 9000), "[::1]:9000");
  assert.equal(
    dashboardUrl("::1", 9000),
    "http://[::1]:9000/__bili/#/overview",
  );
});

async function serve(
  handler: Parameters<typeof createServer>[1],
): Promise<{ port: number; server: Server }> {
  const port = await freePort();
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(port, HOST, resolve));
  return { port, server };
}

test("fetchOverview reads the cards from a bili overview endpoint", async () => {
  const { port, server } = await serve((req, res) => {
    if (req.url !== "/__bili/overview") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ overview: SAMPLE, version: "0.1.219" }));
  });
  try {
    const result = await fetchOverview(HOST, port, 1000);
    assert.ok(result.ok);
    assert.deepEqual(result.cards, toCards(SAMPLE));
  } finally {
    await close(server);
  }
});

test("fetchOverview reports a stopped bili", async () => {
  const port = await freePort();
  assert.deepEqual(await fetchOverview(HOST, port, 1000), {
    ok: false,
    message: `bili is not running at ${HOST}:${port}.`,
  });
});

test("fetchOverview rejects services that are not bili", async () => {
  const bodies: [number, string][] = [
    [500, JSON.stringify({ overview: SAMPLE })],
    [200, "not json"],
    [200, JSON.stringify({ ok: true })],
    [200, JSON.stringify({ overview: [1, 2] })],
  ];
  for (const [status, body] of bodies) {
    const { port, server } = await serve((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    });
    try {
      assert.deepEqual(
        await fetchOverview(HOST, port, 1000),
        { ok: false, message: `The service at ${HOST}:${port} is not bili.` },
        body,
      );
    } finally {
      await close(server);
    }
  }
});

test("fetchOverview reports a service without the overview endpoint", async () => {
  const { port, server } = await serve((_req, res) => {
    res.writeHead(404).end("not found");
  });
  try {
    assert.deepEqual(await fetchOverview(HOST, port, 1000), {
      ok: false,
      message: `The service at ${HOST}:${port} has no bili overview.`,
    });
  } finally {
    await close(server);
  }
});

test("fetchOverview refuses an overview larger than 4 MB", async () => {
  const { port, server } = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ overview: { pad: "x".repeat(4 * 1024 * 1024) } }));
  });
  try {
    assert.deepEqual(await fetchOverview(HOST, port, 2000), {
      ok: false,
      message: "bili's overview is too large.",
    });
  } finally {
    await close(server);
  }
});

test("fetchOverview gives up on a port that never answers", async () => {
  const port = await freePort();
  const server = await listenSilentTcp(port);
  try {
    assert.deepEqual(await fetchOverview(HOST, port, 200), {
      ok: false,
      message: `bili at ${HOST}:${port} did not answer within 0.2 s.`,
    });
  } finally {
    await close(server);
  }
});
