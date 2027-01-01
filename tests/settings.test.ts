import assert from "node:assert/strict";
import { hostname } from "node:os";
import { test } from "node:test";
import {
  DEFAULT_SETTINGS,
  applySettingsEdit,
  parseStoredSettings,
} from "../bili/settings.ts";

test("defaults to 127.0.0.1:18787 with Info logging, automatic start, the meter and default context sizes", () => {
  assert.deepEqual(DEFAULT_SETTINGS, {
    host: "127.0.0.1",
    port: 18787,
    logLevel: "info",
    autoStart: true,
    showMeter: true,
    codexEnabled: true,
    claudeEnabled: true,
    kimiEnabled: true,
    claudeEndpoint: "",
    codexContextSize: 230,
    claudeContextSize: 400,
    kimiContextSize: "auto",
  });
  assert.deepEqual(parseStoredSettings(undefined), DEFAULT_SETTINGS);
});

test("keeps valid stored fields and replaces broken ones", () => {
  assert.deepEqual(
    parseStoredSettings({
      host: "localhost",
      port: 0,
      logLevel: "debug",
      autoStart: false,
      showMeter: false,
      codexContextSize: 0,
      claudeContextSize: null,
    }),
    {
      host: "localhost",
      port: 18787,
      logLevel: "debug",
      autoStart: false,
      showMeter: false,
      codexEnabled: true,
      claudeEnabled: true,
      kimiEnabled: true,
      claudeEndpoint: "",
      codexContextSize: 230,
      claudeContextSize: null,
      kimiContextSize: "auto",
    },
  );
  // Settings saved before automatic start existed turn it on.
  assert.equal(
    parseStoredSettings({ host: "localhost", port: 1, logLevel: "info" })
      .autoStart,
    true,
  );
  assert.equal(parseStoredSettings({ autoStart: "yes" }).autoStart, true);
  // Settings saved before the meter existed show it.
  assert.equal(parseStoredSettings({ autoStart: false }).showMeter, true);
  assert.equal(parseStoredSettings({ showMeter: "no" }).showMeter, true);
  // Settings saved before default context sizes existed get the defaults.
  assert.equal(parseStoredSettings({ showMeter: false }).codexContextSize, 230);
  assert.deepEqual(parseStoredSettings("garbage"), DEFAULT_SETTINGS);
});

test("accepts addresses of this machine", () => {
  const hosts = ["127.0.0.1", "127.0.0.2", "localhost", "::1", "0.0.0.0"];
  for (const host of [...hosts, hostname()]) {
    const result = applySettingsEdit(DEFAULT_SETTINGS, { host });
    assert.equal(result.ok, true, host);
  }
});

test("rejects addresses of other machines", () => {
  for (const host of ["example.com", "8.8.8.8", "192.0.2.10"]) {
    assert.deepEqual(applySettingsEdit(DEFAULT_SETTINGS, { host }), {
      ok: false,
      errors: {
        host: "Enter an address of this machine, such as 127.0.0.1 or localhost.",
      },
    });
  }
});

test("trims the host before saving", () => {
  const result = applySettingsEdit(DEFAULT_SETTINGS, { host: "  localhost " });
  assert.deepEqual(result, {
    ok: true,
    settings: { ...DEFAULT_SETTINGS, host: "localhost" },
  });
});

test("rejects a blank host or one with a scheme, port, or path", () => {
  for (const host of ["", "   ", "http://localhost", "localhost:80", "a/b"]) {
    const result = applySettingsEdit(DEFAULT_SETTINGS, { host });
    assert.equal(result.ok, false, host);
    if (!result.ok) assert.ok(result.errors.host, host);
  }
});

test("accepts whole ports from 1 to 65535", () => {
  for (const port of ["1", "8787", "65535"]) {
    const result = applySettingsEdit(DEFAULT_SETTINGS, { port });
    assert.deepEqual(result, {
      ok: true,
      settings: { ...DEFAULT_SETTINGS, port: Number(port) },
    });
  }
});

test("rejects fractional, zero, out-of-range, and non-numeric ports", () => {
  for (const port of ["1.5", "0", "65536", "", "abc", "-1", "1e3"]) {
    const result = applySettingsEdit(DEFAULT_SETTINGS, { port });
    assert.equal(result.ok, false, port);
    if (!result.ok) {
      assert.equal(result.errors.port, "Enter a whole number from 1 to 65535.");
    }
  }
});

test("a failed edit reports every invalid field and changes nothing", () => {
  const result = applySettingsEdit(DEFAULT_SETTINGS, {
    host: "",
    port: "0",
    logLevel: "debug",
  });
  assert.equal(result.ok, false);
  if (!result.ok)
    assert.deepEqual(Object.keys(result.errors).sort(), ["host", "port"]);
});

test("changes the logging level on its own", () => {
  const result = applySettingsEdit(DEFAULT_SETTINGS, { logLevel: "debug" });
  assert.deepEqual(result, {
    ok: true,
    settings: { ...DEFAULT_SETTINGS, logLevel: "debug" },
  });
});

test("saves the automatic start switch", () => {
  assert.deepEqual(applySettingsEdit(DEFAULT_SETTINGS, { autoStart: false }), {
    ok: true,
    settings: { ...DEFAULT_SETTINGS, autoStart: false },
  });
});

test("saves the context meter switch", () => {
  assert.deepEqual(applySettingsEdit(DEFAULT_SETTINGS, { showMeter: false }), {
    ok: true,
    settings: { ...DEFAULT_SETTINGS, showMeter: false },
  });
});

test("saves default context sizes in thousands; empty clears one", () => {
  assert.deepEqual(
    applySettingsEdit(DEFAULT_SETTINGS, {
      codexContextSize: " 258 ",
      claudeContextSize: "",
    }),
    {
      ok: true,
      settings: {
        ...DEFAULT_SETTINGS,
        codexContextSize: 258,
        claudeContextSize: null,
      },
    },
  );
});

test("rejects context sizes that are not whole thousands from 1 to 100000", () => {
  for (const bad of ["0", "100001", "1.5", "-3", "200k", "abc"]) {
    const result = applySettingsEdit(DEFAULT_SETTINGS, {
      claudeContextSize: bad,
    });
    assert.equal(result.ok, false, bad);
    assert.ok(!result.ok && result.errors.claudeContextSize, bad);
  }
  assert.equal(
    applySettingsEdit(DEFAULT_SETTINGS, { codexContextSize: "100000" }).ok,
    true,
  );
});

test("keeps disabled providers, cleared sizes and normalized Claude endpoints", () => {
  const edit = {
    codexEnabled: false,
    claudeEnabled: false,
    claudeContextSize: "",
    claudeEndpoint: "  https://gateway.test:8443/api/// ",
  };
  const expected = {
    ...DEFAULT_SETTINGS,
    ...edit,
    claudeContextSize: null,
    claudeEndpoint: "https://gateway.test:8443/api",
  };
  assert.deepEqual(applySettingsEdit(DEFAULT_SETTINGS, edit), {
    ok: true,
    settings: expected,
  });
  assert.deepEqual(parseStoredSettings(expected), expected);
  for (const endpoint of [
    "",
    "http://localhost:9001/api",
    "http://[::1]:9001",
  ]) {
    assert.deepEqual(
      applySettingsEdit(expected, { claudeEndpoint: endpoint }),
      { ok: true, settings: { ...expected, claudeEndpoint: endpoint } },
    );
  }
});

test("rejects unsafe endpoints, including loops after changing the listener", () => {
  const settings = { ...DEFAULT_SETTINGS, port: 8991 };
  for (const claudeEndpoint of [
    "api.foo",
    "https://",
    "https:///foo",
    "http://gateway.test",
    "https://user:pass@g.test",
    "https://g.test?",
    "https://g.test#frag",
    "https://g.test:0",
    "https://g.test:66000",
    "http://localhost:8991/abc",
    "http://127.0.0.1:8991",
  ]) {
    const result = applySettingsEdit(settings, { claudeEndpoint });
    assert.ok(!result.ok && result.errors.claudeEndpoint, claudeEndpoint);
  }
  const result = applySettingsEdit(
    { ...settings, claudeEndpoint: "http://localhost:8992" },
    { port: "8992" },
  );
  assert.ok(!result.ok && result.errors.port);
});

test("Kimi accepts auto, manual sizes and an empty field independently", () => {
  for (const [input, expected] of [
    [" auto ", "auto"],
    ["512", 512],
    ["", null],
  ] as const) {
    const result = applySettingsEdit(DEFAULT_SETTINGS, {
      kimiContextSize: input,
      kimiEnabled: false,
    });
    assert.ok(result.ok);
    assert.deepEqual(parseStoredSettings(result.settings), {
      ...DEFAULT_SETTINGS,
      kimiEnabled: false,
      kimiContextSize: expected,
    });
  }
  for (const input of ["0", "-1", "bad", "100001"]) {
    assert.equal(
      applySettingsEdit(DEFAULT_SETTINGS, { kimiContextSize: input }).ok,
      false,
    );
  }
  assert.equal(
    applySettingsEdit(DEFAULT_SETTINGS, { codexContextSize: "auto" }).ok,
    false,
  );
});
