import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { probeAddress } from "../bili/probe.ts";
import { CHANGED_CHANNEL, CONFIG_CHANNEL, createPlugin } from "../server.ts";
import type { PluginOptions, View } from "../server.ts";
import {
  FAKE_BILI,
  HOST,
  close,
  fakeBiliOptions,
  freePort,
  healthPid,
  listenExternalBili,
  listenOverviewBili,
  listenUnrelatedHttp,
  waitFor,
} from "./helpers.ts";

const WATCH_INTERVAL_MS = 50;

type SaveResult =
  | { ok: true; view: View }
  | { ok: false; errors: Record<string, string>; view: View };

/**
 * Loads the plugin with `stored` as its saved settings. Automatic start is
 * off unless a test turns it on, so nothing ever starts on port 18787.
 */
async function loadPlugin(
  env: Record<string, string> = {},
  stored: Record<string, unknown> = { autoStart: false },
  overrides: Partial<PluginOptions> = {},
) {
  const factory = createPlugin({
    ...fakeBiliOptions(env),
    command: process.execPath,
    commandArgs: [FAKE_BILI],
    watchIntervalMs: WATCH_INTERVAL_MS,
    ...overrides,
  });
  const host = createFakePluginHost({ pluginId: "billion-context" });
  await host.bb.storage.kv.set("settings", stored);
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

test("with automatic start off, loading and opening the page never start bili", async () => {
  const { harness, call } = await loadPlugin();
  try {
    const initial = await call("getState");
    assert.deepEqual(initial.settings, {
      host: "127.0.0.1",
      port: 18787,
      logLevel: "info",
      autoStart: false,
      showMeter: true,
      codexEnabled: true,
      claudeEnabled: true,
      kimiEnabled: true,
      claudeEndpoint: "",
      codexContextSize: 230,
      claudeContextSize: 400,
      kimiContextSize: "auto",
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
      codexEnabled: false,
      claudeEndpoint: "https://gateway.test/api",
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
      codexEnabled: false,
      claudeEndpoint: "https://gateway.test/api",
      autoStart: false,
      showMeter: true,
      claudeEnabled: true,
      kimiEnabled: true,
      codexContextSize: 230,
      claudeContextSize: 400,
      kimiContextSize: "auto",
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
    const expected = {
      host: HOST,
      port,
      logLevel: "debug",
      autoStart: false,
      showMeter: true,
      codexEnabled: true,
      claudeEnabled: true,
      kimiEnabled: true,
      claudeEndpoint: "",
      codexContextSize: 230,
      claudeContextSize: 400,
      kimiContextSize: "auto",
    };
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
    const channels = harness.inspection.realtimeSignals
      .slice(signalsBefore)
      .map((signal) => signal.channel);
    assert.ok(channels.includes(CHANGED_CHANNEL));
    assert.ok(channels.includes(CONFIG_CHANNEL));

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

/** Saved settings with automatic start on (the default) at `port`. */
const autoStartAt = (port: number) => ({ host: HOST, port, logLevel: "info" });

const logLines = (view: View) => view.server.logs.map((entry) => entry.text);

/** Waits a few watch intervals so a wrong start would have happened. */
const afterSomeChecks = () =>
  new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS * 6));

const isOwnRunning = (view: View) =>
  view.server.state.status === "running" &&
  view.server.state.owner === "plugin";

test("automatic start runs a plugin-owned bili on load and unload stops it", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin({}, autoStartAt(port));
  let unloaded = false;
  try {
    const view = await waitFor(() => call("getState"), isOwnRunning);
    assert.equal(view.settings.autoStart, true);
    assert.equal(view.server.canStop, true);
    assert.ok(
      logLines(view).some((line) =>
        line.endsWith("Starting automatically: the plugin loaded"),
      ),
    );
    assert.equal(pidsOf(view).length, 1);

    await harness.lifecycle.dispose();
    unloaded = true;
    assert.deepEqual(await probeAddress(HOST, port, 1000), { kind: "free" });
  } finally {
    if (!unloaded) await harness.lifecycle.dispose();
  }
});

test("an external bili at load stays external and survives unload", async () => {
  const port = await freePort();
  const external = await listenExternalBili(port, "outside");
  try {
    const { harness, call } = await loadPlugin({}, autoStartAt(port));
    try {
      await afterSomeChecks();
      const view = await call("getState");
      assert.deepEqual(view.server.state, {
        status: "running",
        owner: "external",
        instanceId: "outside",
      });
      assert.equal(pidsOf(view).length, 0);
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

test("the plugin takes over once the external bili is gone", async () => {
  const port = await freePort();
  const external = await listenExternalBili(port, "outside");
  const { harness, call } = await loadPlugin({}, autoStartAt(port));
  try {
    await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    await close(external);
    const view = await waitFor(() => call("getState"), isOwnRunning);
    assert.ok(
      logLines(view).some((line) =>
        line.endsWith("Starting automatically: the external bili is gone"),
      ),
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("a plugin-owned bili that exits is started again", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin({}, autoStartAt(port));
  try {
    await waitFor(() => call("getState"), isOwnRunning);
    const firstPid = await healthPid(port);
    process.kill(firstPid, "SIGKILL");

    const view = await waitFor(
      () => call("getState"),
      (state) => isOwnRunning(state) && pidsOf(state).length === 2,
    );
    assert.notEqual(await healthPid(port), firstPid);
    assert.ok(
      logLines(view).some((line) =>
        line.endsWith("Starting automatically: bili exited"),
      ),
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("after Stop nothing starts until Start", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin({}, autoStartAt(port));
  try {
    await waitFor(() => call("getState"), isOwnRunning);
    await call("stop");
    await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "stopped",
    );
    await afterSomeChecks();
    const stopped = await call("getState");
    assert.equal(stopped.server.state.status, "stopped");
    assert.equal(pidsOf(stopped).length, 1);

    await call("start");
    await waitFor(() => call("getState"), isOwnRunning);
    // Start resumes the watch: an exit is restarted again.
    process.kill(await healthPid(port), "SIGKILL");
    await waitFor(
      () => call("getState"),
      (view) => isOwnRunning(view) && pidsOf(view).length === 2,
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("another service on the port never leads to a start", async () => {
  const port = await freePort();
  const other = await listenUnrelatedHttp(port);
  try {
    const { harness, call } = await loadPlugin({}, autoStartAt(port));
    try {
      await afterSomeChecks();
      const view = await call("getState");
      assert.equal(view.server.state.status, "portInUse");
      assert.equal(pidsOf(view).length, 0);
    } finally {
      await harness.lifecycle.dispose();
    }
  } finally {
    await close(other);
  }
});

test("a bili that cannot start is logged once per failure streak", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin({}, autoStartAt(port), {
    command: "bili-does-not-exist",
    commandArgs: [],
  });
  try {
    await afterSomeChecks();
    const view = await call("getState");
    assert.equal(view.server.state.status, "startFailed");
    const failures = logLines(view).filter((line) => /ENOENT/.test(line));
    assert.equal(failures.length, 1, logLines(view).join("\n"));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("turning automatic start on starts bili at a free address right away", async () => {
  const port = await freePort();
  // The next scheduled check is a minute away, so only the save can start it.
  const { harness, call } = await loadPlugin(
    {},
    { ...autoStartAt(port), autoStart: false },
    { watchIntervalMs: 60_000 },
  );
  try {
    await call("refresh");
    assert.equal(pidsOf(await call("getState")).length, 0);
    const saved = await call<SaveResult>("saveSettings", { autoStart: true });
    assert.equal(saved.ok, true);
    await waitFor(() => call("getState"), isOwnRunning);
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("the panel says a crashed bili will be started again", async () => {
  const port = await freePort();
  const { harness, call } = await loadPlugin({}, autoStartAt(port), {
    watchIntervalMs: 60_000,
  });
  try {
    await waitFor(() => call("getState"), isOwnRunning);
    process.kill(await healthPid(port), "SIGKILL");
    const view = await waitFor(
      () => call("getState"),
      (state) => state.server.state.status === "stopped",
    );
    assert.match(view.server.message ?? "", /the plugin will start it again/);
  } finally {
    await harness.lifecycle.dispose();
  }
});
