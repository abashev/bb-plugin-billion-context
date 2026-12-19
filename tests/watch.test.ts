import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ServerSnapshot,
  ServerState,
  StartOptions,
} from "../bili/controller.ts";
import type { Settings } from "../bili/settings.ts";
import { BiliWatch } from "../bili/watch.ts";
import type { WatchedController } from "../bili/watch.ts";
import { settingsFor, waitFor } from "./helpers.ts";

const RUNNING_PLUGIN: ServerState = {
  status: "running",
  owner: "plugin",
  instanceId: "own",
};
const RUNNING_EXTERNAL: ServerState = {
  status: "running",
  owner: "external",
  instanceId: "other",
};

function snapshot(state: ServerState): ServerSnapshot {
  return {
    state,
    message: null,
    canStart: state.status === "stopped" || state.status === "startFailed",
    canStop: false,
    addressLocked: false,
    runLogLevel: null,
    logsAvailable: true,
    logs: [],
  };
}

type FakeController = {
  seen: ServerState;
  startsAs: ServerState;
  refreshes: number;
  starts: StartOptions[];
  refreshDelayMs: number;
  controller: WatchedController;
};

/** A controller whose address answers with `seen` and whose start ends in `startsAs`. */
function fakeController(
  seen: ServerState,
  startsAs: ServerState = RUNNING_PLUGIN,
): FakeController {
  const fake: FakeController = {
    seen,
    startsAs,
    refreshes: 0,
    starts: [],
    refreshDelayMs: 0,
    controller: {
      refresh: async () => {
        fake.refreshes += 1;
        if (fake.refreshDelayMs > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, fake.refreshDelayMs),
          );
        }
        return snapshot(fake.seen);
      },
      start: async (_settings: Settings, options: StartOptions = {}) => {
        fake.starts.push(options);
        fake.seen = fake.startsAs;
        return snapshot(fake.seen);
      },
    },
  };
  return fake;
}

function watchFor(fake: FakeController, settings: Partial<Settings> = {}) {
  const current = { ...settingsFor(1), autoStart: true, ...settings };
  return {
    current,
    watch: new BiliWatch({
      controller: fake.controller,
      settings: () => current,
      intervalMs: 20,
    }),
  };
}

test("starts bili when the address is free", async () => {
  const fake = fakeController({ status: "stopped" });
  const { watch } = watchFor(fake);
  await watch.check();
  assert.deepEqual(fake.starts, [
    { reason: "the plugin loaded", quiet: false },
  ]);
  watch.dispose();
});

test("starts nothing while automatic start is off", async () => {
  const fake = fakeController({ status: "stopped" });
  const { watch, current } = watchFor(fake, { autoStart: false });
  await watch.check();
  assert.equal(fake.refreshes, 0);
  assert.equal(watch.active, false);

  current.autoStart = true;
  assert.equal(watch.active, true);
  await watch.check();
  assert.equal(fake.starts.length, 1);
  watch.dispose();
});

test("leaves an external bili and another service alone", async () => {
  for (const seen of [RUNNING_EXTERNAL, { status: "portInUse" } as const]) {
    const fake = fakeController(seen);
    const { watch } = watchFor(fake);
    await watch.check();
    await watch.check();
    assert.equal(fake.refreshes, 2, seen.status);
    assert.deepEqual(fake.starts, [], seen.status);
    watch.dispose();
  }
});

test("takes over once the external bili is gone", async () => {
  const fake = fakeController(RUNNING_EXTERNAL);
  const { watch } = watchFor(fake);
  await watch.check();
  fake.seen = { status: "stopped" };
  await watch.check();
  assert.deepEqual(fake.starts, [
    { reason: "the external bili is gone", quiet: false },
  ]);
  watch.dispose();
});

test("starts its own bili again after it exits", async () => {
  const fake = fakeController({ status: "stopped" });
  const { watch } = watchFor(fake);
  await watch.check();
  fake.seen = { status: "stopped" };
  await watch.check();
  assert.deepEqual(fake.starts.at(-1), { reason: "bili exited", quiet: false });
  watch.dispose();
});

test("a paused watch starts nothing until it resumes", async () => {
  const fake = fakeController({ status: "stopped" });
  const { watch } = watchFor(fake);
  watch.pause();
  assert.equal(watch.active, false);
  await watch.check();
  assert.equal(fake.starts.length, 0);
  watch.resume();
  await watch.check();
  assert.equal(fake.starts.length, 1);
  watch.dispose();
});

test("pausing during a check prevents its start", async () => {
  const fake = fakeController({ status: "stopped" });
  fake.refreshDelayMs = 30;
  const { watch } = watchFor(fake);
  const pending = watch.check();
  watch.pause();
  await pending;
  assert.equal(fake.starts.length, 0);
  watch.dispose();
});

test("checks never overlap", async () => {
  const fake = fakeController({ status: "stopped" });
  fake.refreshDelayMs = 30;
  const { watch } = watchFor(fake);
  await Promise.all([watch.check(), watch.check(), watch.check()]);
  assert.equal(fake.refreshes, 1);
  assert.equal(fake.starts.length, 1);
  watch.dispose();
});

test("failed starts after the first are quiet until one succeeds", async () => {
  const fake = fakeController({ status: "stopped" }, { status: "startFailed" });
  const { watch } = watchFor(fake);
  await watch.check();
  await watch.check();
  await watch.check();
  assert.deepEqual(
    fake.starts.map((options) => options.quiet),
    [false, true, true],
  );

  fake.startsAs = RUNNING_PLUGIN;
  await watch.check();
  fake.seen = { status: "stopped" };
  fake.startsAs = { status: "startFailed" };
  await watch.check();
  assert.deepEqual(
    fake.starts.map((options) => options.quiet),
    [false, true, true, true, false],
  );
  watch.dispose();
});

test("runs every interval until disposed", async () => {
  const fake = fakeController(RUNNING_EXTERNAL);
  const { watch } = watchFor(fake);
  watch.run();
  await waitFor(
    () => fake.refreshes,
    (count) => count >= 3,
  );
  watch.dispose();
  assert.equal(watch.active, false);
  const count = fake.refreshes;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(fake.refreshes, count);
});
