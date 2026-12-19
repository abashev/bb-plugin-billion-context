import assert from "node:assert/strict";
import { test } from "node:test";
import type { BiliController, ServerSnapshot } from "../bili/controller.ts";
import { probeAddress } from "../bili/probe.ts";
import type { ProbeResult } from "../bili/probe.ts";
import {
  HOST,
  close,
  createFakeController,
  freePort,
  healthPid,
  isSettled,
  listenExternalBili,
  listenSilentTcp,
  listenUnrelatedHttp,
  logText,
  settingsFor,
  waitFor,
} from "./helpers.ts";

/** Runs `body` with a controller that is always disposed afterwards. */
async function withController(
  controller: BiliController,
  body: (controller: BiliController) => Promise<void>,
): Promise<void> {
  try {
    await body(controller);
  } finally {
    await controller.dispose();
  }
}

function assertControls(
  snapshot: ServerSnapshot,
  expected: { canStart: boolean; canStop: boolean },
): void {
  assert.deepEqual(
    { canStart: snapshot.canStart, canStop: snapshot.canStop },
    expected,
    JSON.stringify(snapshot.state),
  );
}

const startedProcesses = (snapshot: ServerSnapshot) =>
  logText(snapshot).filter((line) => line.includes("Process started")).length;

test("checking before the first probe, stopped when nothing listens", async () => {
  const port = await freePort();
  await withController(createFakeController(), async (controller) => {
    assert.equal(controller.snapshot().state.status, "checking");
    assertControls(controller.snapshot(), { canStart: false, canStop: false });

    const snapshot = await controller.refresh(settingsFor(port));
    assert.deepEqual(snapshot.state, { status: "stopped" });
    assertControls(snapshot, { canStart: true, canStop: false });
    assert.equal(snapshot.addressLocked, false);
    assert.deepEqual(snapshot.logs, []);
  });
});

test("start runs one bili, turns green only after health, and stop frees the port", async () => {
  const port = await freePort();
  const changes: number[] = [];
  const controller = createFakeController(
    {},
    { onChange: () => changes.push(Date.now()) },
  );
  await withController(controller, async () => {
    await controller.refresh(settingsFor(port));
    const starts = [
      controller.start(settingsFor(port)),
      controller.start(settingsFor(port)),
      controller.start(settingsFor(port)),
    ];

    const during = controller.snapshot();
    assert.equal(during.state.status, "starting");
    assertControls(during, { canStart: false, canStop: false });
    assert.equal(during.addressLocked, true);

    await Promise.all(starts);
    const running = controller.snapshot();
    assert.equal(running.state.status, "running");
    assert.equal(
      running.state.status === "running" && running.state.owner,
      "plugin",
    );
    assertControls(running, { canStart: false, canStop: true });
    assert.equal(running.addressLocked, true);
    assert.equal(startedProcesses(running), 1);
    assert.equal(running.runLogLevel, "info");
    assert.ok(changes.length > 0);

    const health = await probeAddress(HOST, port, 1000);
    assert.equal(health.kind, "healthy");
    assert.equal(
      running.state.status === "running" && running.state.instanceId,
      health.kind === "healthy" && health.instanceId,
    );

    const stopping = controller.stop();
    assert.equal(controller.snapshot().state.status, "stopping");
    assertControls(controller.snapshot(), { canStart: false, canStop: false });

    const stopped = await stopping;
    assert.deepEqual(stopped.state, { status: "stopped" });
    assertControls(stopped, { canStart: true, canStop: false });
    assert.equal(stopped.addressLocked, false);
    assert.deepEqual(await probeAddress(HOST, port, 1000), { kind: "free" });
  });
});

test("a healthy bili started elsewhere is external: green, no controls, no logs", async () => {
  const port = await freePort();
  const external = await listenExternalBili(port, "elsewhere");
  try {
    const controller = createFakeController();
    await withController(controller, async () => {
      const snapshot = await controller.refresh(settingsFor(port));
      assert.deepEqual(snapshot.state, {
        status: "running",
        owner: "external",
        instanceId: "elsewhere",
      });
      assertControls(snapshot, { canStart: false, canStop: false });
      assert.equal(snapshot.logsAvailable, false);
      assert.equal(snapshot.addressLocked, false);

      const afterStart = await controller.start(settingsFor(port));
      assert.equal(afterStart.state.status, "running");
      assert.equal(startedProcesses(afterStart), 0);
      assert.equal((await controller.stop()).state.status, "running");
    });

    // Unloading the plugin leaves the external instance alone.
    assert.equal((await probeAddress(HOST, port, 1000)).kind, "healthy");
  } finally {
    await close(external);
  }
});

test("an external instance that goes away reads as stopped once the port is free", async () => {
  const port = await freePort();
  const external = await listenExternalBili(port);
  await withController(createFakeController(), async (controller) => {
    assert.equal(
      (await controller.refresh(settingsFor(port))).state.status,
      "running",
    );
    await close(external);
    assert.deepEqual((await controller.refresh(settingsFor(port))).state, {
      status: "stopped",
    });
  });
});

test("another service on the port is never green", async () => {
  const port = await freePort();
  for (const listen of [listenUnrelatedHttp, listenSilentTcp]) {
    const server = await listen(port);
    try {
      const controller = createFakeController({}, { probeTimeoutMs: 300 });
      await withController(controller, async () => {
        const snapshot = await controller.refresh(settingsFor(port));
        assert.deepEqual(snapshot.state, { status: "portInUse" });
        assertControls(snapshot, { canStart: false, canStop: false });
        assert.ok(snapshot.message);

        const afterStart = await controller.start(settingsFor(port));
        assert.deepEqual(afterStart.state, { status: "portInUse" });
        assert.equal(startedProcesses(afterStart), 0);
      });
    } finally {
      await close(server);
    }
  }
});

test("a missing executable fails readably and allows another try", async () => {
  const port = await freePort();
  const controller = createFakeController(
    {},
    { command: "bili-does-not-exist", commandArgs: [] },
  );
  await withController(controller, async () => {
    const snapshot = await controller.start(settingsFor(port));
    assert.deepEqual(snapshot.state, { status: "startFailed" });
    assertControls(snapshot, { canStart: true, canStop: false });
    assert.match(snapshot.message ?? "", /Could not find bili-does-not-exist/);
    assert.ok(logText(snapshot).some((line) => /ENOENT/.test(line)));
  });
});

test("a bind failure fails readably and is not retried", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_MODE: "exit" });
  await withController(controller, async () => {
    const snapshot = await controller.start(settingsFor(port));
    assert.deepEqual(snapshot.state, { status: "startFailed" });
    assertControls(snapshot, { canStart: true, canStop: false });
    assert.match(snapshot.message ?? "", /exited with code 1 during startup/);
    assert.ok(logText(snapshot).some((line) => /EADDRINUSE/.test(line)));

    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(startedProcesses(controller.snapshot()), 1);
    // The failure stays visible across refreshes until the next action.
    assert.deepEqual((await controller.refresh(settingsFor(port))).state, {
      status: "startFailed",
    });
  });
});

test("an unexpected exit is logged, explained, and not restarted", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_CRASH_MS: "300" });
  await withController(controller, async () => {
    await controller.start(settingsFor(port));
    assert.equal(controller.snapshot().state.status, "running");

    const snapshot = await waitFor(
      () => controller.snapshot(),
      (value) => value.state.status === "stopped",
    );
    assertControls(snapshot, { canStart: true, canStop: false });
    assert.match(snapshot.message ?? "", /unexpectedly and was not restarted/);
    const lines = logText(snapshot);
    assert.ok(lines.some((line) => line.includes("fatal: crashed")));
    assert.ok(lines.some((line) => line.includes("exited with code 3")));
    assert.equal(startedProcesses(snapshot), 1);

    const elsewhere = await controller.refresh(settingsFor(await freePort()));
    assert.deepEqual(elsewhere.state, { status: "stopped" });
    assert.equal(elsewhere.message, null);
  });
});

test("a replacement bili at the same address is external", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_CRASH_MS: "300" });
  await withController(controller, async () => {
    await controller.start(settingsFor(port));
    await waitFor(
      () => controller.snapshot(),
      (value) => value.state.status === "stopped",
    );
    const replacement = await listenExternalBili(port, "replacement");
    try {
      const snapshot = await controller.refresh(settingsFor(port));
      assert.deepEqual(snapshot.state, {
        status: "running",
        owner: "external",
        instanceId: "replacement",
      });
      assertControls(snapshot, { canStart: false, canStop: false });
    } finally {
      await close(replacement);
    }
  });
});

test("a plugin-owned bili that fails health is unhealthy and can be stopped", async () => {
  const port = await freePort();
  const controller = createFakeController(
    { FAKE_BILI_MODE: "unhealthy" },
    { startupTimeoutMs: 500 },
  );
  await withController(controller, async () => {
    const snapshot = await controller.start(settingsFor(port));
    assert.deepEqual(snapshot.state, { status: "unhealthy" });
    assertControls(snapshot, { canStart: false, canStop: true });
    assert.match(snapshot.message ?? "", /health check within 0.5 s/);
    assert.equal(snapshot.addressLocked, true);

    const stopped = await controller.stop();
    assert.deepEqual(stopped.state, { status: "stopped" });
    assertControls(stopped, { canStart: true, canStop: false });
  });
});

test("a bili that never listens times out as unhealthy and the panel stays usable", async () => {
  const port = await freePort();
  const controller = createFakeController(
    { FAKE_BILI_MODE: "hang" },
    { startupTimeoutMs: 400 },
  );
  await withController(controller, async () => {
    const snapshot = await controller.start(settingsFor(port));
    assert.deepEqual(snapshot.state, { status: "unhealthy" });
    assertControls(snapshot, { canStart: false, canStop: true });
    assert.deepEqual((await controller.stop()).state, { status: "stopped" });
  });
});

test("stop falls back to SIGKILL when bili ignores SIGTERM", async () => {
  const port = await freePort();
  const controller = createFakeController(
    { FAKE_BILI_IGNORE_SIGTERM: "1" },
    { stopTimeoutMs: 300 },
  );
  await withController(controller, async () => {
    await controller.start(settingsFor(port));
    const stopped = await controller.stop();
    assert.deepEqual(stopped.state, { status: "stopped" });
    const lines = logText(stopped);
    assert.ok(lines.some((line) => line.includes("sending SIGKILL")));
    assert.ok(lines.some((line) => line.includes("exited on signal SIGKILL")));
  });
});

test("logs are live, keep the newest 500 lines, survive stop, and reset on start", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_LINES: "501" });
  await withController(controller, async () => {
    await controller.start(settingsFor(port));
    const running = await waitFor(
      () => controller.snapshot(),
      (value) => logText(value).includes(lastLine(value, "line 501")),
    );
    assert.equal(running.logs.length, 500);
    assert.ok(!logText(running).some((line) => line.endsWith("] line 1")));
    const ids = running.logs.map((entry) => entry.id);
    assert.deepEqual(
      ids,
      [...ids].sort((a, b) => a - b),
    );

    const stopped = await controller.stop();
    assert.equal(stopped.logs.length, 500);
    assert.ok(logText(stopped).some((line) => line.endsWith("] line 501")));
    assert.ok(logText(stopped).at(-1)?.includes("exited"));

    // The next Start drops the previous run's lines.
    const lastStoppedId = stopped.logs.at(-1)?.id ?? 0;
    await controller.start(settingsFor(port));
    const restarted = controller.snapshot();
    assert.ok(restarted.logs.every((entry) => entry.id > lastStoppedId));
  });
});

test("Info hides debug lines and passes ACP_DEBUG=0; warnings and errors stay", async () => {
  const port = await freePort();
  await withController(createFakeController(), async (controller) => {
    await controller.start(settingsFor(port, "info"));
    const lines = logText(controller.snapshot());
    assert.ok(lines.some((line) => line.includes("ACP_DEBUG=0")));
    assert.ok(!lines.some((line) => line.includes("--debug")));
    assert.ok(!lines.some((line) => line.includes("[debug]")));
    assert.ok(lines.some((line) => line.includes("[warn]")));
    assert.ok(lines.some((line) => line.includes("[error]")));
    assert.ok(lines.some((line) => line.includes("[plugin] Process started")));
  });
});

test("Debug passes --debug and shows debug lines", async () => {
  const port = await freePort();
  await withController(createFakeController(), async (controller) => {
    await controller.start(settingsFor(port, "debug"));
    const snapshot = controller.snapshot();
    const lines = logText(snapshot);
    assert.equal(snapshot.runLogLevel, "debug");
    assert.ok(
      lines.some(
        (line) => line.includes("start --host") && line.includes("--debug"),
      ),
    );
    assert.ok(lines.some((line) => line.includes("[debug]")));
    assert.ok(!lines.some((line) => line.includes("ACP_DEBUG=0")));
  });
});

test("disposing stops the plugin-owned bili and releases the port", async () => {
  const port = await freePort();
  const controller = createFakeController();
  await controller.start(settingsFor(port));
  assert.equal((await probeAddress(HOST, port, 1000)).kind, "healthy");
  await controller.dispose();
  assert.deepEqual(await probeAddress(HOST, port, 1000), { kind: "free" });
  assert.ok(isSettled(controller.snapshot()));
});

/** The full text of the first log line ending with `suffix`, or "". */
function lastLine(snapshot: ServerSnapshot, suffix: string): string {
  return logText(snapshot).find((line) => line.endsWith(`] ${suffix}`)) ?? "";
}

test("a different instance answering on the owned address is unhealthy", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_NEW_ID_MS: "300" });
  await withController(controller, async () => {
    const started = await controller.start(settingsFor(port));
    assert.equal(started.state.status, "running");

    const snapshot = await waitFor(
      () => controller.refresh(settingsFor(port)),
      (value) => value.state.status === "unhealthy",
    );
    assert.equal(
      snapshot.message,
      "A different bili instance answers on this address.",
    );
    assertControls(snapshot, { canStart: false, canStop: true });
    assert.equal(snapshot.addressLocked, true);
  });
});

test("a bili that passes health only after the startup deadline is adopted", async () => {
  const port = await freePort();
  const controller = createFakeController(
    { FAKE_BILI_HEALTHY_AFTER_MS: "800" },
    { startupTimeoutMs: 300 },
  );
  await withController(controller, async () => {
    const started = await controller.start(settingsFor(port));
    assert.deepEqual(started.state, { status: "unhealthy" });

    const snapshot = await waitFor(
      () => controller.refresh(settingsFor(port)),
      (value) => value.state.status === "running",
    );
    assert.equal(
      snapshot.state.status === "running" && snapshot.state.owner,
      "plugin",
    );
    assert.equal(snapshot.message, null);
    assertControls(snapshot, { canStart: false, canStop: true });
  });
});

test("a check that finishes after Start cannot overwrite the newer state", async () => {
  const port = await freePort();
  let releaseFirst: (result: ProbeResult) => void = () => {};
  let calls = 0;
  const controller = createFakeController(
    {},
    {
      probe: (host, probePort, timeoutMs) => {
        calls += 1;
        if (calls > 1) return probeAddress(host, probePort, timeoutMs);
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      },
    },
  );
  await withController(controller, async () => {
    const slowCheck = controller.refresh(settingsFor(port));
    const started = await controller.start(settingsFor(port));
    assert.equal(started.state.status, "running");

    releaseFirst({ kind: "free" });
    await slowCheck;
    assert.equal(controller.snapshot().state.status, "running");
  });
});

test("bili's self-restart replacement is external and its output stays out", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_HANDOVER_MS: "300" });
  let replacementPid: number | null = null;
  try {
    await withController(controller, async () => {
      const started = await controller.start(settingsFor(port));
      assert.equal(started.state.status, "running");

      const external = await waitFor(
        () => controller.refresh(settingsFor(port)),
        (value) =>
          value.state.status === "running" && value.state.owner === "external",
      );
      replacementPid = await healthPid(port);
      assertControls(external, { canStart: false, canStop: false });
      assert.equal(external.addressLocked, false);
      assert.equal(external.logsAvailable, false);
      assert.equal(external.message, null);

      // Let the replacement write for a while before it goes away.
      await new Promise((resolve) => setTimeout(resolve, 800));
      process.kill(replacementPid);
      const stopped = await waitFor(
        () => controller.refresh(settingsFor(port)),
        (value) => value.state.status === "stopped",
      );
      const lines = logText(stopped);
      assert.ok(lines.some((line) => line.includes("restarting")));
      assert.ok(lines.at(-1)?.endsWith("[plugin] Process exited with code 0."));
      assert.ok(!lines.some((line) => line.includes("replacement tick")));
    });
  } finally {
    if (replacementPid !== null) {
      try {
        process.kill(replacementPid);
      } catch {
        // Already gone.
      }
    }
  }
});

test("unloading during startup stops the new process", async () => {
  const port = await freePort();
  const controller = createFakeController({
    FAKE_BILI_HEALTHY_AFTER_MS: "5000",
  });
  const starting = controller.start(settingsFor(port));
  await waitFor(
    () => probeAddress(HOST, port, 500),
    (result) => result.kind !== "free",
  );
  await controller.dispose();
  await starting;
  assert.deepEqual(await probeAddress(HOST, port, 500), { kind: "free" });
});

test("an automatic start logs its reason and keeps the earlier log", async () => {
  const port = await freePort();
  const controller = createFakeController({ FAKE_BILI_CRASH_MS: "300" });
  await withController(controller, async () => {
    await controller.start(settingsFor(port));
    await waitFor(
      () => controller.snapshot(),
      (value) => value.state.status === "stopped",
    );

    const snapshot = await controller.start(settingsFor(port), {
      reason: "bili exited",
    });
    assert.equal(snapshot.state.status, "running");
    const lines = logText(snapshot);
    // The crash stays above the restart.
    const crash = lines.findIndex((line) =>
      line.includes("exited with code 3"),
    );
    const reason = lines.findIndex((line) =>
      line.endsWith("[plugin] Starting automatically: bili exited"),
    );
    assert.ok(crash !== -1 && reason > crash, lines.join("\n"));
    assert.equal(startedProcesses(snapshot), 2);
  });
});

test("a quiet start adds no plugin lines to the log", async () => {
  const port = await freePort();
  const controller = createFakeController(
    {},
    { command: "bili-does-not-exist", commandArgs: [] },
  );
  await withController(controller, async () => {
    const first = await controller.start(settingsFor(port), {
      reason: "the plugin loaded",
    });
    const logged = logText(first);
    assert.ok(logged.some((line) => /ENOENT/.test(line)));

    const again = await controller.start(settingsFor(port), {
      reason: "retrying",
      quiet: true,
    });
    assert.deepEqual(again.state, { status: "startFailed" });
    assert.match(again.message ?? "", /Could not find bili-does-not-exist/);
    // Wait out the exit line's grace period before comparing.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(logText(controller.snapshot()), logged);
  });
});

test("an unexpected exit says the plugin starts bili again when it does", async () => {
  const port = await freePort();
  const controller = createFakeController(
    { FAKE_BILI_CRASH_MS: "300" },
    { restartsAutomatically: () => true },
  );
  await withController(controller, async () => {
    await controller.start(settingsFor(port));
    const snapshot = await waitFor(
      () => controller.snapshot(),
      (value) => value.state.status === "stopped",
    );
    assert.match(
      snapshot.message ?? "",
      /exited with code 3 unexpectedly; the plugin will start it again/,
    );
  });
});
