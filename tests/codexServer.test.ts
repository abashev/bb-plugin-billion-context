import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createPlugin } from "../server.ts";
import type { PluginOptions, View } from "../server.ts";
import {
  FAKE_BILI,
  HOST,
  close,
  fakeBiliOptions,
  freePort,
  listenExternalBili,
  listenUnrelatedHttp,
  settingsFor,
  waitFor,
} from "./helpers.ts";

const LOCAL_HOST_ID = "host_local";

/** A bili install plus its data folder, both in a temp directory. */
function fakeBiliInstall({ withCert = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "bili-codex-server-"));
  const dist = path.join(root, "install", "dist");
  mkdirSync(dist, { recursive: true });
  const executable = path.join(dist, "index.js");
  writeFileSync(executable, "#!/usr/bin/env node\n");
  chmodSync(executable, 0o755);
  writeFileSync(
    path.join(dist, "build-info.json"),
    JSON.stringify({ channel: "main" }),
  );
  const ca = path.join(root, "data", "billion-context", "ca");
  mkdirSync(ca, { recursive: true });
  if (withCert) writeFileSync(path.join(ca, "combined-ca.pem"), "pem");
  return {
    executable,
    xdgDataHome: path.join(root, "data"),
    combinedCa: path.join(ca, "combined-ca.pem"),
    rootCa: path.join(ca, "root-ca.pem"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function loadPlugin(
  port: number,
  install: ReturnType<typeof fakeBiliInstall>,
  overrides: Partial<PluginOptions> = {},
  stored: Record<string, unknown> = {},
) {
  const factory = createPlugin({
    ...fakeBiliOptions({ XDG_DATA_HOME: install.xdgDataHome }),
    command: process.execPath,
    commandArgs: [FAKE_BILI],
    biliExecutable: install.executable,
    ...overrides,
  });
  const host = createFakePluginHost({
    pluginId: "billion-context",
    sdk: {
      system: {
        config: async () =>
          ({ primaryHostId: LOCAL_HOST_ID }) as Awaited<
            ReturnType<typeof host.bb.sdk.system.config>
          >,
      },
    },
  });
  await host.bb.storage.kv.set("settings", { ...settingsFor(port), ...stored });
  await factory(host.bb);
  const { harness } = host;
  const call = async <T = View>(method: string, input: unknown = null) =>
    (await harness.behavior.callRpc(method, input)) as T;

  const { providerEnvResolvers, providerEnvHealthResolvers } =
    harness.inspection.registrations;
  const resolveEnv = providerEnvResolvers.get("codex");
  const resolveHealth = providerEnvHealthResolvers.get("codex");
  assert.ok(resolveEnv && resolveHealth);
  const env = (hostId = LOCAL_HOST_ID) =>
    Promise.resolve(resolveEnv({ hostId, threadId: "thr_1", projectId: null }));
  const health = async (hostId = LOCAL_HOST_ID) =>
    (await resolveHealth({ hostId }))?.statusMessage;
  const claude = (hostId = LOCAL_HOST_ID) =>
    Promise.resolve(
      providerEnvResolvers.get("claude-code")!({
        hostId,
        threadId: "thr_1",
        projectId: null,
      }),
    );
  const claudeHealth = async (hostId = LOCAL_HOST_ID) =>
    (await providerEnvHealthResolvers.get("claude-code")!({ hostId }))
      ?.statusMessage;
  return { harness, call, env, health, claude, claudeHealth };
}

test("a healthy bili on the saved address routes Codex through it", async () => {
  const port = await freePort();
  const install = fakeBiliInstall();
  const bili = await listenExternalBili(port);
  const { harness, env, health } = await loadPlugin(port, install);
  try {
    const origin = `http://${HOST}:${port}`;
    const entries = await env();
    assert.deepEqual(
      entries.map(({ name, value, recordValue }) => ({
        name,
        value,
        recordValue,
      })),
      [
        { name: "HTTPS_PROXY", value: origin, recordValue: true },
        { name: "SSL_CERT_FILE", value: install.combinedCa, recordValue: true },
        {
          name: "NODE_EXTRA_CA_CERTS",
          value: install.rootCa,
          recordValue: true,
        },
        { name: "BILLION_CONTEXT_PROXY", value: origin, recordValue: true },
      ],
    );
    assert.equal(await health(), `Codex → bili at ${origin}`);
  } finally {
    await harness.lifecycle.dispose();
    await close(bili);
    install.cleanup();
  }
});

test("nothing is contributed when bili cannot be used", async (t) => {
  const port = await freePort();

  await t.test("bili is not running", async () => {
    const install = fakeBiliInstall();
    const { harness, env, health } = await loadPlugin(port, install);
    try {
      assert.deepEqual(await env(), []);
      assert.match((await health()) ?? "", /bili is not running/);
    } finally {
      await harness.lifecycle.dispose();
      install.cleanup();
    }
  });

  await t.test("another service holds the port", async () => {
    const install = fakeBiliInstall();
    const other = await listenUnrelatedHttp(port);
    const { harness, env } = await loadPlugin(port, install);
    try {
      assert.deepEqual(await env(), []);
    } finally {
      await harness.lifecycle.dispose();
      await close(other);
      install.cleanup();
    }
  });

  await t.test("the certificate is missing", async () => {
    const install = fakeBiliInstall({ withCert: false });
    const bili = await listenExternalBili(port);
    const { harness, env, health } = await loadPlugin(port, install);
    try {
      assert.deepEqual(await env(), []);
      assert.match((await health()) ?? "", /no certificate at .*combined-ca/);
      const kimi =
        harness.inspection.registrations.providerEnvResolvers.get(
          "acp-kimi-code",
        )!;
      assert.deepEqual(
        await kimi({
          hostId: LOCAL_HOST_ID,
          threadId: "thr_kimi",
          projectId: null,
        }),
        [],
      );
    } finally {
      await harness.lifecycle.dispose();
      await close(bili);
      install.cleanup();
    }
  });

  await t.test("the request is for another machine", async () => {
    const install = fakeBiliInstall();
    const bili = await listenExternalBili(port);
    const { harness, env, health } = await loadPlugin(port, install);
    try {
      assert.deepEqual(await env("host_remote"), []);
      assert.equal(await health("host_remote"), undefined);
    } finally {
      await harness.lifecycle.dispose();
      await close(bili);
      install.cleanup();
    }
  });
});

test("a certificate created after load is picked up", async () => {
  const port = await freePort();
  const install = fakeBiliInstall({ withCert: false });
  const bili = await listenExternalBili(port);
  const { harness, env } = await loadPlugin(port, install);
  try {
    assert.deepEqual(await env(), []);
    writeFileSync(install.combinedCa, "pem");
    assert.equal((await env()).length, 4);
  } finally {
    await harness.lifecycle.dispose();
    await close(bili);
    install.cleanup();
  }
});

test("the origin is the probed address even if settings change meanwhile", async () => {
  const port = await freePort();
  const otherPort = await freePort();
  const install = fakeBiliInstall();
  let duringProbe: (() => Promise<unknown>) | null = null;
  const { harness, call, env } = await loadPlugin(port, install, {
    probe: async (_host, probedPort) => {
      const hook = duringProbe;
      duringProbe = null;
      if (hook) await hook();
      return probedPort === port
        ? { kind: "healthy", instanceId: "probed" }
        : { kind: "free" };
    },
  });
  try {
    duringProbe = () =>
      call("saveSettings", { host: HOST, port: String(otherPort) });
    const entries = await env();
    const proxy = entries.find((entry) => entry.name === "HTTPS_PROXY");
    assert.equal(proxy?.value, `http://${HOST}:${port}`);
  } finally {
    await harness.lifecycle.dispose();
    install.cleanup();
  }
});

test("only Codex, Claude Code and Kimi Code get an environment", async () => {
  const port = await freePort();
  const install = fakeBiliInstall();
  const { harness } = await loadPlugin(port, install);
  try {
    const { providerEnvResolvers, providerEnvHealthResolvers } =
      harness.inspection.registrations;
    assert.deepEqual(
      [...providerEnvResolvers.keys()],
      ["codex", "claude-code", "acp-kimi-code"],
    );
    assert.deepEqual(
      [...providerEnvHealthResolvers.keys()],
      ["codex", "claude-code", "acp-kimi-code"],
    );
  } finally {
    await harness.lifecycle.dispose();
    install.cleanup();
  }
});

test("the settings view says whether Codex is routed", async () => {
  const port = await freePort();
  const install = fakeBiliInstall();
  const { harness, call } = await loadPlugin(port, install);
  try {
    const stopped = await call("refresh");
    assert.equal(stopped.codex.routed, false);
    assert.equal(stopped.codex.certPath, install.combinedCa);

    await call("start");
    const running = await waitFor(
      () => call("getState"),
      (view) => view.server.state.status === "running",
    );
    assert.equal(running.codex.routed, true);
    assert.match(running.codex.message, new RegExp(`${HOST}:${port}`));
  } finally {
    await harness.lifecycle.dispose();
    install.cleanup();
  }
});

test("Claude routes without a CA, preserves path prefixes and clears the override", async (t) => {
  const port = await freePort();
  const install = fakeBiliInstall({ withCert: false });
  t.after(install.cleanup);
  const { harness, call, env, claude, claudeHealth } = await loadPlugin(
    port,
    install,
  );
  t.after(() => harness.lifecycle.dispose());
  assert.deepEqual(await claude(), []);
  assert.match((await claudeHealth()) ?? "", /not running/);
  const bili = await listenExternalBili(port);
  t.after(() => close(bili));
  assert.deepEqual(await env(), []);
  assert.deepEqual(await claude("remote"), []);
  assert.equal(await claudeHealth("remote"), undefined);
  const origin = `http://${HOST}:${port}`;
  assert.equal(await claudeHealth(), `Claude Code → bili at ${origin}`);
  for (const claudeEndpoint of ["", "https://gateway.test:8443/claude/", ""]) {
    await call("saveSettings", { claudeEndpoint });
    assert.deepEqual(
      (await claude()).map(({ name, value }) => [name, value]),
      [
        [
          "ANTHROPIC_BASE_URL",
          `${origin}/bili/${claudeEndpoint.slice(0, -1) || "https://api.anthropic.com"}`,
        ],
        ["DISABLE_AUTO_COMPACT", "1"],
      ],
    );
    assert.equal((await call("refresh")).claude.routed, true);
  }
});

test("provider switches independently gate environment, view and health", async (t) => {
  const port = await freePort();
  const install = fakeBiliInstall();
  t.after(install.cleanup);
  const bili = await listenExternalBili(port);
  t.after(() => close(bili));
  const { harness, call, env, health, claude, claudeHealth } = await loadPlugin(
    port,
    install,
  );
  t.after(() => harness.lifecycle.dispose());
  const codex = await env();
  for (const codexEnabled of [false, true])
    for (const claudeEnabled of [false, true]) {
      await call("saveSettings", {
        codexEnabled,
        claudeEnabled,
        claudeEndpoint: "https://gateway.test",
      });
      const view = await call("refresh");
      assert.equal(view.codex.routed, codexEnabled);
      assert.equal(view.claude.routed, claudeEnabled);
      assert.deepEqual(await env(), codexEnabled ? codex : []);
      assert.equal((await claude()).length, claudeEnabled ? 2 : 0);
      assert.equal(!!(await health()), codexEnabled);
      assert.equal(!!(await claudeHealth()), claudeEnabled);
    }
});

test("a broken stored override blocks only Claude without exposing credentials", async (t) => {
  const port = await freePort();
  const install = fakeBiliInstall();
  t.after(install.cleanup);
  const bili = await listenExternalBili(port);
  t.after(() => close(bili));
  const { harness, call, claude, env, claudeHealth } = await loadPlugin(
    port,
    install,
    {},
    { claudeEndpoint: "https://secret@gateway.test" },
  );
  t.after(() => harness.lifecycle.dispose());
  assert.deepEqual(await claude(), []);
  assert.equal((await env()).length, 4);
  assert.match((await claudeHealth()) ?? "", /endpoint/);
  assert.doesNotMatch(JSON.stringify(await call("refresh")), /secret/);
  await call("saveSettings", { claudeEndpoint: "" });
  assert.equal((await claude()).length, 2);
});

test("Kimi uses the local HTTPS proxy without changing its OAuth scope", async (t) => {
  const port = await freePort();
  const install = fakeBiliInstall();
  t.after(install.cleanup);
  const { harness, call, env } = await loadPlugin(port, install);
  t.after(() => harness.lifecycle.dispose());
  const { providerEnvResolvers, providerEnvHealthResolvers } =
    harness.inspection.registrations;
  const kimi = (hostId = LOCAL_HOST_ID) =>
    providerEnvResolvers.get("acp-kimi-code")!({
      hostId,
      threadId: "thr_kimi",
      projectId: null,
    });
  const health = () =>
    providerEnvHealthResolvers.get("acp-kimi-code")!({ hostId: LOCAL_HOST_ID });
  assert.deepEqual(await kimi(), []);
  const bili = await listenExternalBili(port);
  t.after(() => close(bili));
  assert.deepEqual(await kimi("remote"), []);
  const origin = `http://${HOST}:${port}`;
  const entries = await kimi();
  // The fake host exposes the raw resolver, bypassing bb's env validation.
  for (const { name } of entries) assert.match(name, /^[A-Z_][A-Z0-9_]*$/);
  assert.deepEqual(
    Object.fromEntries(entries.map(({ name, value }) => [name, value])),
    {
      HTTPS_PROXY: origin,
      SSL_CERT_FILE: install.combinedCa,
      NODE_EXTRA_CA_CERTS: install.combinedCa,
    },
  );
  assert.equal(
    (await health())?.statusMessage,
    `Kimi Code → bili at ${origin}`,
  );
  assert.equal((await call("refresh")).kimi.routed, true);
  await call("saveSettings", { kimiEnabled: false });
  assert.deepEqual(await kimi(), []);
  assert.equal(await health(), null);
  assert.equal((await call("refresh")).kimi.routed, false);
  assert.equal((await env()).length, 4);
});

test("managed bili keeps user domains and handles Kimi endpoints", async (t) => {
  const port = await freePort();
  const install = fakeBiliInstall();
  t.after(install.cleanup);
  const { harness, call } = await loadPlugin(
    port,
    install,
    fakeBiliOptions({
      BILI_MITM_DOMAINS: "gateway.example",
      FAKE_BILI_PRINT_DOMAINS: "1",
    }),
  );
  t.after(() => harness.lifecycle.dispose());
  await call("start");
  await waitFor(
    () => call("getState"),
    (view) =>
      view.server.logs.some(({ text }) =>
        text.includes("domains=gateway.example,api.kimi.com,api.kimi.ai"),
      ),
  );
});
