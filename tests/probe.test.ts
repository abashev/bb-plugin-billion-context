import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { probeAddress } from "../bili/probe.ts";
import {
  HOST,
  close,
  freePort,
  listenExternalBili,
  listenSilentTcp,
  listenUnrelatedHttp,
} from "./helpers.ts";

test("a port nothing listens on is free", async () => {
  const port = await freePort();
  assert.deepEqual(await probeAddress(HOST, port, 1000), { kind: "free" });
});

test("a bili health response is healthy and carries its instanceId", async () => {
  const port = await freePort();
  const server = await listenExternalBili(port, "abc");
  try {
    assert.deepEqual(await probeAddress(HOST, port, 1000), {
      kind: "healthy",
      instanceId: "abc",
    });
  } finally {
    await close(server);
  }
});

test("an HTTP service that is not bili occupies the port", async () => {
  const port = await freePort();
  const server = await listenUnrelatedHttp(port);
  try {
    const result = await probeAddress(HOST, port, 1000);
    assert.equal(result.kind, "occupied");
  } finally {
    await close(server);
  }
});

test("health without ok:true or instanceId is not healthy", async () => {
  for (const body of [{ ok: false, instanceId: "x" }, { ok: true }, "nope"]) {
    const port = await freePort();
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(port, HOST, resolve));
    try {
      const result = await probeAddress(HOST, port, 1000);
      assert.equal(result.kind, "occupied", JSON.stringify(body));
    } finally {
      await close(server);
    }
  }
});

test("an open port that never answers times out as occupied", async () => {
  const port = await freePort();
  const server = await listenSilentTcp(port);
  try {
    const started = Date.now();
    const result = await probeAddress(HOST, port, 300);
    assert.equal(result.kind, "occupied");
    assert.ok(Date.now() - started < 2000);
    if (result.kind === "occupied") assert.match(result.reason, /within/);
  } finally {
    await close(server);
  }
});
