// Default context sizes for new models (ContextSizer against a temp file and
// fake bili calls) and the plugin wiring: thread.idle, connected providers,
// the config editor RPCs.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { ContextSizer } from "../bili/contextSize.ts";
import { createPlugin } from "../server.ts";
import type { BiliConfig, View } from "../server.ts";
import {
  HOST,
  close,
  fakeBiliOptions,
  freePort,
  settingsFor,
  waitFor,
} from "./helpers.ts";

const SESSION = "01a28ff9-62f9";
const SESSIONS = {
  sessions: [
    { id: "other", model: "x", upstreamOrigin: "https://example.com" },
    { id: SESSION, model: "gpt-6-luna", upstreamOrigin: "https://chatgpt.com" },
  ],
};
const CODEX_DEFAULT = 230000;

function tempConfig(text?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "bili-size-"));
  const file = path.join(dir, "billion-context.json");
  if (text !== undefined) writeFileSync(file, text);
  return file;
}

type Calls = {
  session: number;
  sessions: number;
  reload: number;
  changed: number;
};

function sizerFor(
  configPath: string,
  overrides: {
    defaultSize?: (providerId: string) => number | null;
    session?: string | null;
    sessions?: unknown;
    configPath?: () => Promise<string>;
  } = {},
) {
  const calls: Calls = { session: 0, sessions: 0, reload: 0, changed: 0 };
  const logs: string[] = [];
  const sizer = new ContextSizer({
    claudeEndpoint: () => "https://api.anthropic.com",
    defaultSize:
      overrides.defaultSize ??
      ((id) => (id === "codex" ? CODEX_DEFAULT : null)),
    session: async () => {
      calls.session += 1;
      return overrides.session === null
        ? null
        : { id: overrides.session ?? SESSION, modelWindow: null };
    },
    sessions: async () => {
      calls.sessions += 1;
      return overrides.sessions === undefined ? SESSIONS : overrides.sessions;
    },
    reload: async () => {
      calls.reload += 1;
      return { ok: true };
    },
    changed: () => {
      calls.changed += 1;
    },
    configPath: overrides.configPath ?? (async () => configPath),
    log: (level, message) => logs.push(`${level}: ${message}`),
  });
  return { sizer, calls, logs };
}

const lunaUnder = (file: string, route: string): unknown =>
  JSON.parse(readFileSync(file, "utf8")).providers[route]?.models["gpt-6-luna"]
    ?.context;

test("a new model gets the provider's default only under its provider route", async () => {
  const file = tempConfig('{ "providers": {}, "passthrough": false }');
  const { sizer, calls, logs } = sizerFor(file);
  await sizer.onIdle("thr_a", "codex");
  assert.equal(lunaUnder(file, "mitm://chatgpt.com"), CODEX_DEFAULT);
  assert.equal(lunaUnder(file, "https://chatgpt.com"), undefined);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).passthrough, false);
  assert.equal(calls.reload, 1);
  assert.equal(calls.changed, 1);
  assert.deepEqual(logs, [
    "info: Added gpt-6-luna to bili config (mitm://chatgpt.com): 230000",
  ]);
});

test("a model already in the file keeps its value and nothing is written", async () => {
  const text = JSON.stringify({
    providers: {
      "mitm://chatgpt.com": { models: { "gpt-6-luna": { context: 258400 } } },
      "https://chatgpt.com": { models: { "gpt-6-luna": { context: 1 } } },
    },
  });
  const file = tempConfig(text);
  const mtime = statSync(file).mtimeMs;
  const { sizer, calls, logs } = sizerFor(file);
  await sizer.onIdle("thr_a", "codex");
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(statSync(file).mtimeMs, mtime);
  assert.deepEqual(calls, { session: 1, sessions: 1, reload: 0, changed: 0 });
  assert.deepEqual(logs, []);
});

test("later answers of a checked thread cost nothing", async () => {
  const file = tempConfig();
  const { sizer, calls } = sizerFor(file);
  await sizer.onIdle("thr_a", "codex");
  const mtime = statSync(file).mtimeMs;
  await sizer.onIdle("thr_a", "codex");
  await sizer.onIdle("thr_a", "codex");
  assert.deepEqual(calls, { session: 1, sessions: 1, reload: 1, changed: 1 });
  assert.equal(statSync(file).mtimeMs, mtime);
});

test("creates the file when bili has none yet", async () => {
  const file = tempConfig();
  await sizerFor(file).sizer.onIdle("thr_a", "codex");
  assert.equal(lunaUnder(file, "mitm://chatgpt.com"), CODEX_DEFAULT);
});

test("an empty default or another provider reads nothing; the thread stays unchecked", async () => {
  const file = tempConfig();
  let size: number | null = null;
  const { sizer, calls } = sizerFor(file, {
    defaultSize: (id) => (id === "codex" ? size : null),
  });
  await sizer.onIdle("thr_a", "codex");
  await sizer.onIdle("thr_b", "gemini");
  assert.deepEqual(calls, { session: 0, sessions: 0, reload: 0, changed: 0 });
  size = 128000;
  await sizer.onIdle("thr_a", "codex");
  assert.equal(lunaUnder(file, "mitm://chatgpt.com"), 128000);
});

test("a thread without a bili session yet is tried again next turn", async () => {
  const file = tempConfig();
  const { sizer, calls } = sizerFor(file, { session: null });
  await sizer.onIdle("thr_a", "codex");
  await sizer.onIdle("thr_a", "codex");
  assert.equal(calls.session, 2);
  assert.equal(calls.sessions, 0);
});

test("nothing is written when bili does not answer", async () => {
  const file = tempConfig();
  const { sizer, calls } = sizerFor(file, { sessions: null });
  await sizer.onIdle("thr_a", "codex");
  await sizer.onIdle("thr_a", "codex");
  assert.equal(calls.sessions, 1);
  assert.throws(() => statSync(file));
});

test("a file bili parses but JSON does not is left alone, logged once", async () => {
  const text = '{\n  // mine\n  "providers": {},\n}\n';
  const file = tempConfig(text);
  const { sizer, calls, logs } = sizerFor(file);
  await sizer.onIdle("thr_a", "codex");
  await sizer.onIdle("thr_b", "codex");
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(calls.reload, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? "", /^warn: Not updating .*billion-context\.json: /);
});

// --- plugin wiring ---------------------------------------------------------

const THREAD = "thr_sized";
const servers: Server[] = [];
after(async () => {
  for (const server of servers) await close(server);
});

/**
 * A bili that lists one session and counts config reloads. With
 * `configPath` it reports that file in `GET /__bili/config`; without, that
 * route is missing.
 */
async function listenBili(port: number, configPath: string | null = null) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    let body: unknown = { ok: true, instanceId: "size-instance" };
    if (req.url === "/__bili/sessions") body = SESSIONS;
    if (req.url === "/__bili/config") {
      if (configPath === null) {
        res.writeHead(404).end();
        return;
      }
      body = { path: configPath, raw: "{}" };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(port, HOST, resolve));
  servers.push(server);
  return seen;
}

async function loadPlugin(
  port: number,
  configPath: string,
  stored: Record<string, unknown> = {},
  modelWindow = () => 258400,
) {
  const host = createFakePluginHost({
    pluginId: "billion-context",
    sdk: {
      providers: {
        list: async () => [
          { id: "codex", available: true },
          { id: "acp-kimi-code", available: true },
          { id: "claude-code", available: false },
          { id: "gemini", available: true },
        ],
      },
      threads: {
        events: {
          list: async () => [
            {
              type: "thread/contextWindowUsage/updated",
              data: {
                providerThreadId: SESSION,
                contextWindowUsage: {
                  estimated: false,
                  usedTokens: 1000,
                  modelContextWindow: modelWindow(),
                },
              },
            },
          ],
        },
      },
    },
  });
  await host.bb.storage.kv.set("settings", { ...settingsFor(port), ...stored });
  const factory = createPlugin({
    ...fakeBiliOptions({ BILI_CONFIG_FILE: configPath }),
  });
  await factory(host.bb);
  const { harness } = host;
  const idle = (providerId = "codex") =>
    harness.emitThreadEvent("thread.idle", {
      thread: { id: THREAD, providerId } as never,
      lastAssistantText: null,
    });
  return { harness, idle };
}

test("the plugin adds a Codex thread's new model with the Codex default", async () => {
  const port = await freePort();
  const seen = await listenBili(port);
  const file = tempConfig();
  const { harness, idle } = await loadPlugin(port, file);
  try {
    await idle();
    await idle();
    assert.equal(lunaUnder(file, "mitm://chatgpt.com"), CODEX_DEFAULT);
    assert.deepEqual(seen, [
      "GET /__bili/sessions",
      "GET /__bili/config",
      "POST /__bili/config/reload",
    ]);
    assert.ok(
      harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "billion-context-config",
      ),
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("the Claude Code default applies to Claude Code threads", async () => {
  const port = await freePort();
  await listenBili(port);
  const file = tempConfig();
  const { harness, idle } = await loadPlugin(port, file, {
    claudeContextSize: 64,
  });
  try {
    await idle("claude-code");
    assert.equal(lunaUnder(file, "https://api.anthropic.com"), 64000);
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("an empty default never touches bili or the file", async () => {
  const port = await freePort();
  const seen = await listenBili(port);
  const file = tempConfig();
  const { harness, idle } = await loadPlugin(port, file, {
    codexContextSize: null,
  });
  try {
    await idle();
    assert.deepEqual(seen, []);
    assert.throws(() => statSync(file));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("only connected supported providers get a settings row", async () => {
  const port = await freePort();
  const { harness } = await loadPlugin(port, tempConfig());
  try {
    assert.deepEqual(
      await harness.behavior.callRpc("getContextProviders", null),
      ["codex", "acp-kimi-code"],
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("the editor reads, validates, writes as typed and reloads", async () => {
  const port = await freePort();
  const seen = await listenBili(port);
  const file = tempConfig();
  const { harness } = await loadPlugin(port, file);
  try {
    const empty = (await harness.behavior.callRpc(
      "getBiliConfig",
      null,
    )) as BiliConfig;
    assert.deepEqual(empty, {
      path: file,
      text: '{\n  "providers": {}\n}\n',
      exists: false,
      error: null,
    });

    const bad = await harness.behavior.callRpc("saveBiliConfig", {
      text: "{ nope",
    });
    assert.equal((bad as { ok: boolean }).ok, false);
    assert.throws(() => statSync(file));

    const typed = '{ "providers": {   } }';
    assert.deepEqual(
      await harness.behavior.callRpc("saveBiliConfig", { text: typed }),
      { ok: true, reloaded: true },
    );
    assert.equal(readFileSync(file, "utf8"), typed);
    assert.deepEqual(
      seen.filter((line) => line.startsWith("POST")),
      ["POST /__bili/config/reload"],
    );
    const saved = (await harness.behavior.callRpc(
      "getBiliConfig",
      null,
    )) as BiliConfig;
    assert.equal(saved.text, typed);
    assert.equal(saved.exists, true);
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("the file a running bili reports wins over the computed path", async () => {
  const port = await freePort();
  const reported = tempConfig();
  await listenBili(port, reported);
  const computed = tempConfig();
  const { harness, idle } = await loadPlugin(port, computed);
  try {
    const config = (await harness.behavior.callRpc(
      "getBiliConfig",
      null,
    )) as BiliConfig;
    assert.equal(config.path, reported);
    await harness.behavior.callRpc("saveBiliConfig", { text: "{}" });
    assert.equal(readFileSync(reported, "utf8"), "{}");
    await idle();
    assert.equal(lunaUnder(reported, "mitm://chatgpt.com"), CODEX_DEFAULT);
    assert.throws(() => statSync(computed));
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("editor save works with bili stopped", async () => {
  const port = await freePort();
  const file = tempConfig();
  const { harness } = await loadPlugin(port, file);
  try {
    assert.deepEqual(
      await harness.behavior.callRpc("saveBiliConfig", { text: "{}" }),
      { ok: true, reloaded: false },
    );
    assert.equal(readFileSync(file, "utf8"), "{}");
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("Claude uses the full configured endpoint and never migrates old entries", async (t) => {
  const port = await freePort();
  await listenBili(port);
  const old = { models: { old: { context: 99 } } };
  const file = tempConfig(
    JSON.stringify({ providers: { "https://api.anthropic.com": old } }),
  );
  const { harness, idle } = await loadPlugin(port, file, {
    claudeEndpoint: "https://gateway.test:4433/org/anthropic/",
  });
  t.after(() => harness.lifecycle.dispose());
  await idle("claude-code");
  await harness.behavior.callRpc("saveSettings", {
    claudeEndpoint: "https://new.test",
  });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).providers, {
    "https://api.anthropic.com": old,
    "https://gateway.test:4433/org/anthropic": {
      models: { "gpt-6-luna": { context: 400000 } },
    },
  });
});

test("disabled providers skip additions and can be re-enabled", async (t) => {
  const port = await freePort();
  const seen = await listenBili(port);
  const file = tempConfig();
  const { harness, idle } = await loadPlugin(port, file, {
    claudeEnabled: false,
    codexEnabled: false,
  });
  t.after(() => harness.lifecycle.dispose());
  await idle("codex");
  await idle("claude-code");
  assert.deepEqual(seen, []);
  await harness.behavior.callRpc("saveSettings", { claudeEnabled: true });
  await idle("claude-code");
  assert.equal(lunaUnder(file, "https://api.anthropic.com"), 400000);
});

test("disabling a provider during config lookup cancels its pending write", async () => {
  const file = tempConfig();
  let enabled = true;
  const { sizer, calls } = sizerFor(file, {
    defaultSize: () => (enabled ? CODEX_DEFAULT : null),
    configPath: async () => {
      enabled = false;
      return file;
    },
  });
  await sizer.onIdle("thr_a", "codex");
  assert.equal(calls.reload, 0);
  assert.throws(() => statSync(file));
});

test("starting our bili hides markers by default and preserves explicit choices", async (t) => {
  for (const before of [
    undefined,
    '{"compress":{"maxContextLimit":42}}',
    '{"compress":{"visibilityMarkers":true}}',
    '{"compress":false}',
    "{ broken",
  ]) {
    const file = tempConfig(before);
    const { harness } = await loadPlugin(await freePort(), file, {
      autoStart: true,
    });
    t.after(() => harness.lifecycle.dispose());
    await waitFor(
      async () =>
        ((await harness.behavior.callRpc("getState", null)) as View).server
          .state.status,
      (status) => status === "running",
    );
    const text = readFileSync(file, "utf8");
    if (before === undefined) {
      assert.deepEqual(JSON.parse(text), {
        providers: {},
        compress: { visibilityMarkers: false },
      });
    } else if (before.includes("maxContextLimit")) {
      assert.deepEqual(JSON.parse(text), {
        compress: { maxContextLimit: 42, visibilityMarkers: false },
      });
    } else {
      assert.equal(text, before);
    }
  }
});

test("marker changes follow the running server's file and reload it without dropping models", async (t) => {
  const port = await freePort();
  const file = tempConfig('{"compress":{"maxContextLimit":42}}');
  const seen = await listenBili(port, file);
  const { harness, idle } = await loadPlugin(port, tempConfig());
  t.after(() => harness.lifecycle.dispose());
  const call = harness.behavior.callRpc;
  const before = (await call("getBiliConfig", null)) as BiliConfig;
  assert.equal(
    readFileSync(file, "utf8"),
    '{"compress":{"maxContextLimit":42}}',
  );
  await idle();
  for (const enabled of [false, true]) {
    const result = await call("saveBiliConfig", {
      visibilityMarkers: enabled,
      path: file,
    });
    assert.deepEqual(result, { ok: true, reloaded: true });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).compress, {
      maxContextLimit: 42,
      visibilityMarkers: enabled,
    });
    assert.equal(lunaUnder(file, "mitm://chatgpt.com"), CODEX_DEFAULT);
  }
  assert.equal(seen.filter((line) => line.startsWith("POST")).length, 3);
  const stale = (await call("saveBiliConfig", {
    text: "{}",
    path: file,
    previous: before.text,
  })) as { ok: boolean };
  assert.equal(stale.ok, false);
  assert.equal(lunaUnder(file, "mitm://chatgpt.com"), CODEX_DEFAULT);
});

test("the switch refuses a different file or invalid compression settings", async (t) => {
  const file = tempConfig();
  const { harness } = await loadPlugin(await freePort(), file);
  t.after(() => harness.lifecycle.dispose());
  for (const text of [
    "{ broken",
    '{"compress":null}',
    '{"compress":{"visibilityMarkers":"yes"}}',
    "{}",
  ]) {
    writeFileSync(file, text);
    const result = (await harness.behavior.callRpc("saveBiliConfig", {
      visibilityMarkers: false,
      path: text === "{}" ? "old" : file,
    })) as { ok: boolean };
    assert.equal(result.ok, false);
    assert.equal(readFileSync(file, "utf8"), text);
  }
});

test("Kimi uses the exact ACP window unless overridden, cleared or disabled", async (t) => {
  for (const [stored, expected] of [
    [{}, 258400],
    [{ kimiContextSize: 128 }, 128000],
    [{ kimiContextSize: null }, null],
    [{ kimiEnabled: false }, null],
  ] as const) {
    const port = await freePort();
    const seen = await listenBili(port);
    const file = tempConfig();
    const { harness, idle } = await loadPlugin(port, file, stored);
    t.after(() => harness.lifecycle.dispose());
    await idle("acp-kimi-code");
    if (expected === null) assert.deepEqual(seen, []);
    else assert.equal(lunaUnder(file, "mitm://chatgpt.com"), expected);
  }
});

test("Kimi retries auto sizing when ACP has no usable window yet", async (t) => {
  const port = await freePort();
  const seen = await listenBili(port);
  const file = tempConfig();
  let window = 0;
  const { harness, idle } = await loadPlugin(port, file, {}, () => window);
  t.after(() => harness.lifecycle.dispose());
  await idle("acp-kimi-code");
  assert.deepEqual(seen, []);
  window = 262144;
  await idle("acp-kimi-code");
  assert.equal(lunaUnder(file, "mitm://chatgpt.com"), window);
});
