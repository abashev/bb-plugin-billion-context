import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  EMPTY_CONFIG_TEXT,
  checkConfigText,
  insertExample,
  isEmptyConfig,
  mitmRouteKey,
  visibilityMarkers,
  withMissingContextSize,
} from "../bili/biliConfig.ts";
import {
  biliConfigPath,
  configPathFrom,
  readConfigText,
  writeConfigText,
} from "../bili/biliConfigFile.ts";

const CODEX_ROUTE = "mitm://chatgpt.com";

test("the MITM route uses only the session host and port", () => {
  assert.equal(mitmRouteKey("https://chatgpt.com"), CODEX_ROUTE);
  assert.equal(
    mitmRouteKey("https://api.kimi.ai/coding/v1"),
    "mitm://api.kimi.ai",
  );
  assert.equal(
    mitmRouteKey("https://api.example.com:8443/v1"),
    "mitm://api.example.com:8443",
  );
  assert.equal(mitmRouteKey("not a url"), null);
  assert.equal(mitmRouteKey(""), null);
});

test("adds the size only under the selected route and keeps everything else", () => {
  const before = JSON.stringify({
    compress: { maxContextLimit: 150000 },
    providers: {
      "mitm://chatgpt.com": {
        proxy: "http://127.0.0.1:9000",
        models: { "gpt-old": { context: 1, output: 2 } },
      },
    },
  });
  const result = withMissingContextSize(
    before,
    CODEX_ROUTE,
    "gpt-6-sol",
    258400,
  );
  assert.ok(result.ok);
  assert.equal(result.changed, true);
  assert.deepEqual(JSON.parse(result.text), {
    compress: { maxContextLimit: 150000 },
    providers: {
      "mitm://chatgpt.com": {
        proxy: "http://127.0.0.1:9000",
        models: {
          "gpt-old": { context: 1, output: 2 },
          "gpt-6-sol": { context: 258400 },
        },
      },
    },
  });
  assert.ok(result.text.endsWith("}\n"));
});

test("never changes an existing size", () => {
  const before = JSON.stringify({
    providers: {
      "https://api.anthropic.com": {
        models: { "claude-opus-5-5": { context: 200000, output: 64000 } },
      },
    },
  });
  const result = withMissingContextSize(
    before,
    "https://api.anthropic.com",
    "claude-opus-5-5",
    400000,
  );
  assert.ok(result.ok);
  assert.deepEqual(result, { ok: true, changed: false, text: before });
});

test("leaves the text alone when every size already matches", () => {
  const once = withMissingContextSize(EMPTY_CONFIG_TEXT, CODEX_ROUTE, "m", 5);
  assert.ok(once.ok);
  const twice = withMissingContextSize(once.text, CODEX_ROUTE, "m", 5);
  assert.deepEqual(twice, { ok: true, changed: false, text: once.text });
});

test("refuses comments, bad JSON and non-object values on the way", () => {
  const commented = '{ // mine\n "providers": {} }';
  const result = withMissingContextSize(commented, CODEX_ROUTE, "m", 5);
  assert.equal(result.ok, false);
  assert.equal(checkConfigText("[]").ok, false);
  assert.equal(checkConfigText("{").ok, false);
  const stringRoute = JSON.stringify({
    providers: { "mitm://chatgpt.com": "http://proxy" },
  });
  const blocked = withMissingContextSize(stringRoute, CODEX_ROUTE, "m", 5);
  assert.equal(blocked.ok, false);
});

test("the example adds sizes without overwriting declared ones", () => {
  const before = JSON.stringify({
    upstreamProxy: "http://p",
    providers: {
      "mitm://chatgpt.com": { models: { "gpt-6-sol": { context: 1 } } },
    },
  });
  const after = JSON.parse(insertExample(before));
  assert.equal(after.upstreamProxy, "http://p");
  assert.equal(
    after.providers["mitm://chatgpt.com"].models["gpt-6-sol"].context,
    1,
  );
  assert.equal(
    after.providers["mitm://chatgpt.com"].models["gpt-6-luna"].context,
    258400,
  );
  assert.equal(
    after.providers["https://api.anthropic.com"].models["claude-opus-5-5"]
      .context,
    1000000,
  );
  // Text that does not parse is replaced by the example alone.
  assert.ok(checkConfigText(insertExample("{ broken")).ok);
});

test("finds the config file the way bili does", () => {
  const home = "/home/me";
  assert.equal(
    biliConfigPath({ HOME: home }),
    "/home/me/.config/billion-context/billion-context.json",
  );
  assert.equal(
    biliConfigPath({ HOME: home, XDG_CONFIG_HOME: "/xdg" }),
    "/xdg/billion-context/billion-context.json",
  );
  assert.equal(
    biliConfigPath({ HOME: home, XDG_CONFIG_HOME: "" }),
    "/home/me/.config/billion-context/billion-context.json",
  );
  assert.equal(
    biliConfigPath({ HOME: home, BILI_CONFIG_FILE: "/etc/bili.json" }),
    "/etc/bili.json",
  );
  assert.equal(
    biliConfigPath({ HOME: home, BILI_CONFIG_FILE: "work" }),
    "/home/me/.config/billion-context/work.json",
  );
});

test("takes the config path a running bili reports", () => {
  const file = "/home/me/.config/billion-context/work.json";
  assert.equal(configPathFrom({ path: file, raw: "{}" }), file);
  for (const json of [
    null,
    "text",
    {},
    { path: 42 },
    { path: "" },
    { path: "relative/billion-context.json" },
  ])
    assert.equal(configPathFrom(json), null, JSON.stringify(json));
});

test("a file without settings counts as empty", () => {
  for (const text of [
    "",
    "  \n",
    "{}",
    EMPTY_CONFIG_TEXT,
    '{ "providers": {} }',
  ])
    assert.equal(isEmptyConfig(text), true, JSON.stringify(text));
  for (const text of [
    '{ "passthrough": false }',
    '{ "providers": { "https://x.com": {} } }',
    "{ broken",
    "[]",
  ])
    assert.equal(isEmptyConfig(text), false, text);
});

test("reads a missing file as null and writes atomically", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bili-config-"));
  const file = path.join(dir, "nested", "billion-context.json");
  assert.equal(readConfigText(file), null);
  writeConfigText(file, "{}\n");
  assert.equal(readConfigText(file), "{}\n");
  writeFileSync(file, "old");
  writeConfigText(file, '{ "a": 1 }\n');
  assert.equal(readFileSync(file, "utf8"), '{ "a": 1 }\n');
  assert.deepEqual(readdirSync(path.dirname(file)), ["billion-context.json"]);
});

test("the switch distinguishes explicit choices, missing settings and invalid JSON", () => {
  assert.equal(visibilityMarkers(EMPTY_CONFIG_TEXT), undefined);
  assert.equal(visibilityMarkers('{"compress":{}}'), undefined);
  for (const invalid of [
    "{",
    '{"compress":[]}',
    '{"compress":{"visibilityMarkers":0}}',
  ])
    assert.equal(visibilityMarkers(invalid), null);
  for (const enabled of [true, false]) {
    const text = JSON.stringify({
      compress: { visibilityMarkers: enabled },
      providers: {},
    });
    assert.equal(isEmptyConfig(text), true);
    assert.equal(visibilityMarkers(insertExample(text)), enabled);
  }
  assert.equal(
    isEmptyConfig(
      '{"compress":{"visibilityMarkers":false,"maxContextLimit":42}}',
    ),
    false,
  );
});
