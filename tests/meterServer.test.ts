// The context meter RPCs against a fake bili HTTP server and a stubbed list of
// thread events (where bb records the provider's thread id).
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { METER_CHANNEL, createPlugin } from "../server.ts";
import type { Meter, MeterUpdate } from "../server.ts";
import {
  HOST,
  close,
  fakeBiliOptions,
  freePort,
  settingsFor,
} from "./helpers.ts";

const SESSION = "session-a3af9cd6";
const THREAD = "thr_meter";

type Bili = { server: Server; paths: string[] };

/** A bili that knows one session with two requests, the second after a fold. */
async function listenSessionBili(port: number): Promise<Bili> {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    const url = new URL(req.url ?? "/", "http://bili");
    let body: unknown = { ok: true, instanceId: "meter-instance" };
    let status = 200;
    if (url.pathname === `/__bili/sessions/${SESSION}/detail`) {
      body = {
        contextWindow: 200000,
        ledger: {
          lines: [
            { seq: 1, at: 100, input: 40000, foldSeq: null },
            { seq: 2, at: 200, input: 30000, foldSeq: 1 },
          ],
        },
      };
    } else if (url.pathname.startsWith("/__bili/sessions/")) {
      status = 404;
      body = { error: "not found" };
    } else if (url.pathname === "/__bili/plugin/status") {
      const known = url.searchParams.get("conversationId") === SESSION;
      status = known ? 200 : 404;
      body = known
        ? {
            ok: true,
            contextLimit: 200000,
            contextTokens: 52000,
            contextTokensAt: 300,
            requests: 3,
            contextView: { folds: [{ seq: 1, at: 150 }] },
          }
        : { ok: false };
    }
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(port, HOST, resolve));
  return { server, paths };
}

type Events = Record<string, string | null>;

async function loadPlugin(port: number, events: Events, showMeter = true) {
  const host = createFakePluginHost({
    pluginId: "billion-context",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          providerId: threadId === THREAD ? "codex" : threadId,
        }),
        events: {
          list: async ({ threadId }: { threadId: string }) => {
            if (!(threadId in events)) throw new Error("no such thread");
            const providerThreadId = events[threadId];
            return providerThreadId === null
              ? []
              : [
                  {
                    type: "thread/contextWindowUsage/updated",
                    data: {
                      providerThreadId,
                      contextWindowUsage: {
                        usedTokens: 1,
                        modelContextWindow: 1000000,
                        estimated: true,
                      },
                    },
                  },
                ];
          },
        },
      },
    } as never,
  });
  await host.bb.storage.kv.set("settings", {
    ...settingsFor(port),
    showMeter,
  });
  const factory = createPlugin({
    ...fakeBiliOptions(),
    watchIntervalMs: 60000,
  });
  await factory(host.bb);
  const harness = host.harness;
  const call = <T>(method: string, input: unknown) =>
    harness.behavior.callRpc(method, input) as Promise<T>;
  return { harness, call };
}

const bilis: Server[] = [];
after(async () => {
  await Promise.all(bilis.map(close));
});

async function setup(events: Events = { [THREAD]: SESSION }, showMeter = true) {
  const port = await freePort();
  const bili = await listenSessionBili(port);
  bilis.push(bili.server);
  const plugin = await loadPlugin(port, events, showMeter);
  return { ...plugin, bili, port };
}

test("loads the thread's history from bili's session detail", async () => {
  const { call, harness, bili } = await setup();
  try {
    const meter = await call<Meter | null>("getMeter", { threadId: THREAD });
    assert.deepEqual(meter, {
      providerId: "codex",
      limit: 200000,
      requests: 2,
      bars: [
        { at: 100, tokens: 40000, fold: false },
        { at: 200, tokens: 30000, fold: true },
      ],
    });
    assert.ok(bili.paths.includes(`/__bili/sessions/${SESSION}/detail`));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("an update adds a bar from bili's plugin status", async () => {
  const { call, harness, bili } = await setup();
  try {
    const update = await call<MeterUpdate | null>("getMeterUpdate", {
      threadId: THREAD,
      since: 200,
    });
    assert.deepEqual(update, {
      limit: 200000,
      requests: 3,
      bar: { at: 300, tokens: 52000, fold: false },
    });
    assert.ok(
      bili.paths.includes(`/__bili/plugin/status?conversationId=${SESSION}`),
    );
    assert.ok(!bili.paths.some((path) => path.endsWith("/detail")));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("there is no meter without a bili session", async (t) => {
  await t.test("bili does not know the session", async () => {
    const { call, harness } = await setup({ [THREAD]: "other-session" });
    try {
      assert.equal(await call("getMeter", { threadId: THREAD }), null);
      assert.equal(
        await call("getMeterUpdate", { threadId: THREAD, since: null }),
        null,
      );
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  await t.test("the thread has no context usage yet", async () => {
    const { call, harness, bili } = await setup({ [THREAD]: null });
    try {
      assert.equal(await call("getMeter", { threadId: THREAD }), null);
      assert.ok(
        !bili.paths.some((path) => path.startsWith("/__bili/sessions")),
      );
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  await t.test("bb cannot read the thread", async () => {
    const { call, harness } = await setup({});
    try {
      assert.equal(await call("getMeter", { threadId: THREAD }), null);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  await t.test("bili is not running", async () => {
    const port = await freePort();
    const { call, harness } = await loadPlugin(port, { [THREAD]: SESSION });
    try {
      assert.equal(await call("getMeter", { threadId: THREAD }), null);
      assert.equal(
        await call("getMeterUpdate", { threadId: THREAD, since: 1 }),
        null,
      );
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});

test("the switch turns the meter off without asking bili", async () => {
  const { call, harness, bili } = await setup(undefined, false);
  try {
    assert.equal(await call("getMeter", { threadId: THREAD }), null);
    assert.equal(
      await call("getMeterUpdate", { threadId: THREAD, since: 1 }),
      null,
    );
    assert.ok(!bili.paths.some((path) => path.startsWith("/__bili/sessions")));
    assert.ok(!bili.paths.some((path) => path.startsWith("/__bili/plugin")));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("switching the meter tells open meters, other settings do not", async () => {
  const { call, harness } = await setup();
  const meterSignals = () =>
    harness.inspection.realtimeSignals.filter(
      (signal) => signal.channel === METER_CHANNEL,
    ).length;
  try {
    await call("saveSettings", { logLevel: "debug" });
    assert.equal(meterSignals(), 0);
    const saved = await call<{
      ok: boolean;
      view: { settings: { showMeter: boolean } };
    }>("saveSettings", { showMeter: false });
    assert.equal(saved.ok, true);
    assert.equal(saved.view.settings.showMeter, false);
    assert.equal(meterSignals(), 1);
    assert.equal(await call("getMeter", { threadId: THREAD }), null);
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("meter history and updates follow both switches independently", async (t) => {
  const { call, harness, bili } = await setup({
    [THREAD]: SESSION,
    "claude-code": SESSION,
    "acp-kimi-code": SESSION,
    other: SESSION,
  });
  t.after(() => harness.lifecycle.dispose());
  const check = async (threadId: string, visible: boolean) => {
    const start = bili.paths.length;
    assert.equal(!!(await call("getMeter", { threadId })), visible);
    assert.equal(
      !!(await call("getMeterUpdate", { threadId, since: null })),
      visible,
    );
    if (!visible)
      assert.deepEqual(
        bili.paths
          .slice(start)
          .filter((p) => p.includes("sessions") || p.includes("plugin/status")),
        [],
      );
  };
  await check("other", false);
  await check("acp-kimi-code", true);
  await call("saveSettings", { codexEnabled: false });
  assert.deepEqual(
    harness.inspection.realtimeSignals.find((s) => s.channel === METER_CHANNEL)
      ?.payload,
    ["codex"],
  );
  await check(THREAD, false);
  await check("claude-code", true);
  await call("saveSettings", { showMeter: false, codexEnabled: true });
  await check(THREAD, false);
  await check("claude-code", false);
  await call("saveSettings", { showMeter: true, claudeEnabled: false });
  await check(THREAD, true);
  await check("claude-code", false);
  await call("saveSettings", { claudeEnabled: true, kimiEnabled: false });
  await check("acp-kimi-code", false);
  await check("claude-code", true);
});
