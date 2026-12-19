import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { probeAddress } from "../bili/probe.ts";
import { CHANGED_CHANNEL, createPlugin } from "../server.ts";
import type { View } from "../server.ts";
import {
  FAKE_BILI,
  HOST,
  close,
  fakeBiliOptions,
  freePort,
  listenExternalBili,
  listenOverviewBili,
  waitFor,
} from "./helpers.ts";

type SaveResult =
  | { ok: true; view: View }
  | { ok: false; errors: Record<string, string>; view: View };

async function loadPlugin(env: Record<string, string> = {}) {
  const factory = createPlugin({
    ...fakeBiliOptions(env),
    command: process.execPath,
    commandArgs: [FAKE_BILI],
  });
  const host = createFakePluginHost({ pluginId: "billion-context" });
  await factory(host.bb);
  const { harness } = host;
  const call = async <T = View>(method: string, input: unknown = null) =>
    (await harness.behavior.callRpc(method, input)) as T;
  return { factory, harness, call };
}

const pidsOf = (view: View) =>
  view.server.logs
    .map((entry) => /Process started \(pid (\d+)\)/.exec(entry.text)?.[1])
    .filter((pid) => pid !== undefined);

test("loading the plugin and opening the page never start bili", async () => {
  const { harness, call } = await loadPlugin();
  try {
    const initial = await call("getState");
    assert.deepEqual(initial.settings, {
      host: "127.0.0.1",
      port: 18787,
      logLevel: "info",
    });
    assert.equal(initial.server.state.status, "checking");
    assert.deepEqual(initial.server.logs, []);
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("invalid edits are rejected per field and keep the last valid values", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin();
  try {
    await call<SaveResult>("saveSettings", { host: HOST, port: String(port) });
    for (const edit of [
      { host: "   " },
      { port: "1.5" },
      { port: "0" },
      { port: "65536" },
    ]) {
      const result = await call<SaveResult>("saveSettings", edit);
      assert.equal(result.ok, false, JSON.stringify(edit));
      if (!result.ok) {
        assert.ok(
          result.errors[Object.keys(edit)[0] ?? ""],
          JSON.stringify(edit),
        );
      }
      assert.equal(result.view.settings.port, port);
      assert.equal(result.view.settings.host, HOST);
    }

    // Start uses the last valid address.
    await call("start");
    const running = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    assert.equal(running.settings.port, port);
    assert.equal((await probeAddress(HOST, port, 1000)).kind, "healthy");
  } finally {
    await harness.lifecycle.dispose();
  }
  assert.deepEqual(await probeAddress(HOST, port, 1000), { kind: "free" });
});

test("settings survive a reload", async () => {
  const port = await freePort();
  const { factory, harness, call } = await loadPlugin();
  try {
    const saved = await call<SaveResult>("saveSettings", {
      host: "localhost",
      port: String(port),
      logLevel: "debug",
    });
    assert.equal(saved.ok, true);
    const next = await harness.lifecycle.reload(factory);
    const view = (await next.harness.behavior.callRpc(
      "getState",
      null,
    )) as View;
    assert.deepEqual(view.settings, {
      host: "localhost",
      port,
      logLevel: "debug",
    });
    await next.harness.lifecycle.dispose();
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("saves sent together all apply, and a new address is checked without starting", async () => {
  const port = await freePort();
  const { factory, harness, call } = await loadPlugin();
  try {
    const results = await Promise.all([
      call<SaveResult>("saveSettings", { port: String(port) }),
      call<SaveResult>("saveSettings", { logLevel: "debug" }),
    ]);
    assert.deepEqual(
      results.map((result) => result.ok),
      [true, true],
    );
    const expected = { host: HOST, port, logLevel: "debug" };
    assert.deepEqual((await call("getState")).settings, expected);

    const checked = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "stopped",
    );
    assert.equal(checked.server.canStart, true);
    assert.deepEqual(checked.server.logs, []);

    const next = await harness.lifecycle.reload(factory);
    const reloaded = (await next.harness.behavior.callRpc(
      "getState",
      null,
    )) as View;
    assert.deepEqual(reloaded.settings, expected);
    await next.harness.lifecycle.dispose();
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("start publishes progress, then the address locks while bili runs", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin();
  try {
    await call<SaveResult>("saveSettings", { port: String(port) });
    await call("refresh");
    const signalsBefore = harness.inspection.realtimeSignals.length;

    const starting = await call("start");
    assert.equal(starting.server.state.status, "starting");
    assert.equal(starting.server.canStart, false);
    assert.equal(starting.server.canStop, false);

    const running = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    assert.equal(running.server.addressLocked, true);
    assert.ok(harness.inspection.realtimeSignals.length > signalsBefore);
    assert.ok(
      harness.inspection.realtimeSignals.every(
        (signal) => signal.channel === CHANGED_CHANNEL,
      ),
    );

    const otherPort = await freePort();
    const locked = await call<SaveResult>("saveSettings", {
      port: String(otherPort),
    });
    assert.equal(locked.ok, false);
    if (!locked.ok) {
      assert.equal(
        locked.errors.port,
        "Stop the server before changing the address.",
      );
    }
    assert.equal(locked.view.settings.port, port);

    await call("stop");
    const stopped = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "stopped",
    );
    assert.equal(stopped.server.addressLocked, false);
    const moved = await call<SaveResult>("saveSettings", {
      port: String(otherPort),
    });
    assert.equal(moved.ok, true);
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("switching to Debug mid-run keeps the process and applies on next start", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin();
  try {
    await call<SaveResult>("saveSettings", { port: String(port) });
    await call("start");
    const infoRun = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    assert.equal(infoRun.server.runLogLevel, "info");
    const [infoPid] = pidsOf(infoRun);

    const switched = await call<SaveResult>("saveSettings", {
      logLevel: "debug",
    });
    assert.equal(switched.ok, true);
    assert.equal(switched.view.settings.logLevel, "debug");
    assert.equal(switched.view.server.runLogLevel, "info");
    assert.equal(switched.view.server.state.status, "running");
    assert.deepEqual(pidsOf(switched.view), [infoPid]);
    assert.ok(
      !switched.view.server.logs.some((e) => e.text.includes("[debug]")),
    );

    await call("stop");
    await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "stopped",
    );
    await call("start");
    const debugRun = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    assert.equal(debugRun.server.runLogLevel, "debug");
    assert.ok(debugRun.server.logs.some((e) => e.text.includes("[debug]")));
    assert.notDeepEqual(pidsOf(debugRun), [infoPid]);

    await call<SaveResult>("saveSettings", { logLevel: "info" });
    await call("stop");
    await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "stopped",
    );
    await call("start");
    const infoAgain = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    const lines = infoAgain.server.logs.map((entry) => entry.text);
    assert.ok(!lines.some((line) => line.includes("[debug]")));
    assert.ok(lines.some((line) => line.includes("[warn]")));
    assert.ok(lines.some((line) => line.includes("[error]")));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("an external bili survives page use, log level changes, and unload", async () => {
  const port = await freePort();
  const external = await listenExternalBili(port, "outside");
  try {
    const { harness, call } = await loadPlugin();
    try {
      await call<SaveResult>("saveSettings", { port: String(port) });
      const view = await call("refresh");
      assert.deepEqual(view.server.state, {
        status: "running",
        owner: "external",
        instanceId: "outside",
      });
      assert.equal(view.server.canStart, false);
      assert.equal(view.server.canStop, false);
      assert.equal(view.server.logsAvailable, false);

      await call("start");
      await waitFor(
        () => call("getState"),
        (state) => state.server.state.status === "running",
      );
      await call("stop");
      await call<SaveResult>("saveSettings", { logLevel: "debug" });
      const after = await call("refresh");
      assert.equal(after.server.state.status, "running");
      assert.equal(pidsOf(after).length, 0);
      assert.deepEqual(after.server.logs, []);
    } finally {
      await harness.lifecycle.dispose();
    }
    assert.deepEqual(await probeAddress(HOST, port, 1000), {
      kind: "healthy",
      instanceId: "outside",
    });
  } finally {
    await close(external);
  }
});

test("getOverview reads the saved address and reports a stopped bili", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin();
  try {
    await call<SaveResult>("saveSettings", { host: HOST, port: String(port) });
    assert.deepEqual(await call("getOverview"), {
      dashboardUrl: `http://${HOST}:${port}/__bili/#/overview`,
      result: { ok: false, message: `bili is not running at ${HOST}:${port}.` },
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("getOverview returns the dashboard cards of a running bili", async () => {
  const port = await freePort();
  const server = await listenOverviewBili(port, {
    sessions: 3,
    requests: 12_345,
  });
  const { harness, call } = await loadPlugin();
  try {
    await call<SaveResult>("saveSettings", { host: HOST, port: String(port) });
    const overview = await call<{
      result: { ok: true; cards: { id: string; value: string }[] };
    }>("getOverview");
    assert.equal(overview.result.ok, true);
    assert.equal(overview.result.cards.length, 10);
    assert.deepEqual(overview.result.cards.slice(0, 2), [
      { id: "sessions", title: "Total sessions", value: "3", tone: null },
      { id: "requests", title: "Total requests", value: "12K", tone: null },
    ]);
  } finally {
    await harness.lifecycle.dispose();
    await close(server);
  }
});
