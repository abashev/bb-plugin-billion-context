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
  routeKeys,
  withMissingContextSize,
} from "../bili/biliConfig.ts";
import {
  biliConfigPath,
  configPathFrom,
  readConfigText,
  writeConfigText,
} from "../bili/biliConfigFile.ts";

const CODEX_ROUTES = ["mitm://chatgpt.com", "https://chatgpt.com"];

test("route keys cover both ways traffic reaches bili", () => {
  assert.deepEqual(routeKeys("https://chatgpt.com"), CODEX_ROUTES);
  assert.deepEqual(routeKeys("https://api.example.com:8443/v1"), [
    "mitm://api.example.com:8443",
    "https://api.example.com:8443",
  ]);
  assert.deepEqual(routeKeys("not a url"), []);
  assert.deepEqual(routeKeys(""), []);
});

test("adds the size under both routes and keeps everything else", () => {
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
    CODEX_ROUTES,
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
      "https://chatgpt.com": { models: { "gpt-6-sol": { context: 258400 } } },
    },
  });
  assert.ok(result.text.endsWith("}\n"));
});

test("never changes an existing size, only fills the missing route", () => {
  const before = JSON.stringify({
    providers: {
      "https://api.anthropic.com": {
        models: { "claude-opus-5-5": { context: 200000, output: 64000 } },
      },
    },
  });
  const result = withMissingContextSize(
    before,
    ["mitm://api.anthropic.com", "https://api.anthropic.com"],
    "claude-opus-5-5",
    400000,
  );
  assert.ok(result.ok);
  assert.equal(result.changed, true);
  assert.deepEqual(JSON.parse(result.text).providers, {
    "https://api.anthropic.com": {
      models: { "claude-opus-5-5": { context: 200000, output: 64000 } },
    },
    "mitm://api.anthropic.com": {
      models: { "claude-opus-5-5": { context: 400000 } },
    },
  });
  const again = withMissingContextSize(
    result.text,
    ["mitm://api.anthropic.com", "https://api.anthropic.com"],
    "claude-opus-5-5",
    1,
  );
  assert.deepEqual(again, { ok: true, changed: false, text: result.text });
});

test("leaves the text alone when every size already matches", () => {
  const once = withMissingContextSize(EMPTY_CONFIG_TEXT, CODEX_ROUTES, "m", 5);
  assert.ok(once.ok);
  const twice = withMissingContextSize(once.text, CODEX_ROUTES, "m", 5);
  assert.deepEqual(twice, { ok: true, changed: false, text: once.text });
});

test("refuses comments, bad JSON and non-object values on the way", () => {
  const commented = '{ // mine\n "providers": {} }';
  const result = withMissingContextSize(commented, CODEX_ROUTES, "m", 5);
  assert.equal(result.ok, false);
  assert.equal(checkConfigText("[]").ok, false);
  assert.equal(checkConfigText("{").ok, false);
  const stringRoute = JSON.stringify({
    providers: { "mitm://chatgpt.com": "http://proxy" },
  });
  const blocked = withMissingContextSize(stringRoute, CODEX_ROUTES, "m", 5);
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
