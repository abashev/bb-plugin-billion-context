import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  httpsProxyEntries,
  findExecutable,
  locateBiliCerts,
} from "../bili/httpsProxyEnv.ts";

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "bili-codex-env-"));
}

/** Lays out a global npm install: `<root>/lib/.../dist/index.js` + bin link. */
function fakeInstall(buildInfo: string | null, folder = "dist") {
  const root = tempDir();
  const pkg = path.join(root, "lib", "node_modules", "billion-context");
  const dist = path.join(pkg, folder);
  mkdirSync(dist, { recursive: true });
  const script = path.join(dist, "index.js");
  writeFileSync(script, "#!/usr/bin/env node\n");
  chmodSync(script, 0o755);
  if (buildInfo !== null)
    writeFileSync(path.join(dist, "build-info.json"), buildInfo);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const link = path.join(bin, "bili");
  symlinkSync(path.relative(bin, script), link);
  return { root, bin, link, script, pkg };
}

const HOME = "/home/tester";

test("main channel resolves the default data folder through the bin symlink", () => {
  const install = fakeInstall(JSON.stringify({ channel: "main" }));
  const certs = locateBiliCerts(install.link, { HOME });
  assert.deepEqual(certs, {
    channel: "main",
    dataDir: path.join(HOME, ".local/share/billion-context"),
    combinedCa: path.join(
      HOME,
      ".local/share/billion-context/ca/combined-ca.pem",
    ),
    rootCa: path.join(HOME, ".local/share/billion-context/ca/root-ca.pem"),
  });
});

test("another channel gets its own data folder", () => {
  const install = fakeInstall(JSON.stringify({ channel: "beta" }));
  const certs = locateBiliCerts(install.link, { HOME });
  assert.equal(certs.channel, "beta");
  assert.equal(
    certs.combinedCa,
    path.join(HOME, ".local/share/billion-context-beta/ca/combined-ca.pem"),
  );
});

test("build-info.json one level up is found too", () => {
  const install = fakeInstall(null);
  writeFileSync(
    path.join(install.pkg, "build-info.json"),
    JSON.stringify({ channel: "rc.1" }),
  );
  assert.equal(locateBiliCerts(install.link, { HOME }).channel, "rc.1");
});

test("missing, unreadable or invalid build info means the dev channel", () => {
  for (const info of [null, "not json", JSON.stringify({ channel: "-bad" })]) {
    const certs = locateBiliCerts(fakeInstall(info).link, { HOME });
    assert.equal(certs.channel, "dev", String(info));
    assert.equal(
      certs.dataDir,
      path.join(HOME, ".local/share/billion-context-dev"),
    );
  }
});

test("a script under src/ is a dev checkout", () => {
  const install = fakeInstall(JSON.stringify({ channel: "main" }), "src");
  assert.equal(locateBiliCerts(install.link, { HOME }).channel, "dev");
});

test("XDG_DATA_HOME replaces ~/.local/share", () => {
  const install = fakeInstall(JSON.stringify({ channel: "main" }));
  const certs = locateBiliCerts(install.link, {
    HOME,
    XDG_DATA_HOME: "/data",
  });
  assert.equal(certs.rootCa, "/data/billion-context/ca/root-ca.pem");
  // bili does not resolve a relative value; neither do we.
  const relative = locateBiliCerts(install.link, {
    HOME,
    XDG_DATA_HOME: "data",
  });
  assert.equal(relative.rootCa, "data/billion-context/ca/root-ca.pem");
  const empty = locateBiliCerts(install.link, { HOME, XDG_DATA_HOME: "" });
  assert.equal(empty.dataDir, path.join(HOME, ".local/share/billion-context"));
});

test("findExecutable searches PATH and accepts explicit paths", () => {
  const install = fakeInstall(null);
  const empty = tempDir();
  const PATH = [empty, install.bin].join(path.delimiter);
  assert.equal(findExecutable("bili", { PATH }), install.link);
  assert.equal(findExecutable("bili", { PATH: empty }), null);
  assert.equal(findExecutable("bili", {}), null);
  assert.equal(findExecutable(install.script, {}), install.script);
  assert.equal(findExecutable(path.join(empty, "nope"), {}), null);
});

test("codex entries carry the proxy origin and both certificates", () => {
  const entries = httpsProxyEntries("codex", "http://127.0.0.1:4000", {
    channel: "main",
    dataDir: "/d",
    combinedCa: "/d/ca/combined-ca.pem",
    rootCa: "/d/ca/root-ca.pem",
  });
  assert.deepEqual(
    entries.map(({ name, value, recordValue }) => ({
      name,
      value,
      recordValue,
    })),
    [
      {
        name: "HTTPS_PROXY",
        value: "http://127.0.0.1:4000",
        recordValue: true,
      },
      {
        name: "SSL_CERT_FILE",
        value: "/d/ca/combined-ca.pem",
        recordValue: true,
      },
      {
        name: "NODE_EXTRA_CA_CERTS",
        value: "/d/ca/root-ca.pem",
        recordValue: true,
      },
      {
        name: "BILLION_CONTEXT_PROXY",
        value: "http://127.0.0.1:4000",
        recordValue: true,
      },
    ],
  );
  for (const entry of entries)
    assert.match(
      entry.reason,
      /billion-context proxy at http:\/\/127\.0\.0\.1:4000/,
    );
});
