// Shared test helpers: free loopback ports, stand-in listeners, polling, and
// a controller wired to the fake bili in tests/fixtures/fake-bili.ts.
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer as createHttpServer, get } from "node:http";
import { createServer as createTcpServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import { fileURLToPath } from "node:url";
import { BiliController } from "../bili/controller.ts";
import type { ControllerOptions, ServerSnapshot } from "../bili/controller.ts";
import type { Settings } from "../bili/settings.ts";

export const HOST = "127.0.0.1";
export const FAKE_BILI = fileURLToPath(
  new URL("./fixtures/fake-bili.ts", import.meta.url),
);

/** A loopback port nothing listens on right now. */
export async function freePort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const { port } = server.address() as AddressInfo;
  await close(server);
  return port;
}

/** An HTTP server answering the bili health check, like a bili run elsewhere. */
export async function listenExternalBili(
  port: number,
  instanceId = "external-instance",
): Promise<Server> {
  return listen(
    createHttpServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, instanceId }));
    }),
    port,
  );
}

/** An HTTP server answering health and overview, like a running bili. */
export async function listenOverviewBili(
  port: number,
  overview: Record<string, unknown>,
): Promise<Server> {
  return listen(
    createHttpServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          req.url === "/__bili/overview"
            ? { overview }
            : { ok: true, instanceId: "overview-instance" },
        ),
      );
    }),
    port,
  );
}

/** An HTTP server that is not bili. */
export async function listenUnrelatedHttp(port: number): Promise<Server> {
  return listen(
    createHttpServer((_req, res) => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }),
    port,
  );
}

/** A TCP listener that accepts connections, reads, and never answers. */
export async function listenSilentTcp(port: number): Promise<Server> {
  // Reading lets each socket see the client's FIN, so close() can finish.
  return listen(
    createTcpServer((socket) => socket.resume()),
    port,
  );
}

export async function close(server: Server): Promise<void> {
  if ("closeAllConnections" in server) {
    (server as { closeAllConnections(): void }).closeAllConnections();
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function waitFor<T>(
  read: () => T | Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting; last value: ${JSON.stringify(value, null, 2)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Reads the pid from a fake bili's health response. */
export function healthPid(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    get({ host: HOST, port, path: "/__bili/health", agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve((JSON.parse(body) as { pid: number }).pid));
    }).on("error", reject);
  });
}

export function settingsFor(
  port: number,
  logLevel: Settings["logLevel"] = "info",
): Settings {
  return {
    host: HOST,
    port,
    logLevel,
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
}

/** Controller options that run the fake bili with the given environment. */
export function fakeBiliOptions(
  env: Record<string, string> = {},
  overrides: Partial<ControllerOptions> = {},
): ControllerOptions {
  return {
    command: process.execPath,
    commandArgs: [FAKE_BILI],
    env: {
      ...process.env,
      // Never let a test launch seed the user's bili config.
      BILI_CONFIG_FILE: path.join(tmpdir(), `bili-fake-${randomUUID()}.json`),
      ...env,
    },
    probeTimeoutMs: 1000,
    startupTimeoutMs: 5000,
    stopTimeoutMs: 2000,
    pollIntervalMs: 50,
    ...overrides,
  };
}

export function createFakeController(
  env: Record<string, string> = {},
  overrides: Partial<ControllerOptions> = {},
): BiliController {
  return new BiliController(fakeBiliOptions(env, overrides));
}

export function logText(snapshot: ServerSnapshot): string[] {
  return snapshot.logs.map((entry) => entry.text);
}

export const isSettled = (snapshot: ServerSnapshot): boolean =>
  !["checking", "starting", "stopping"].includes(snapshot.state.status);

async function listen<S extends Server>(server: S, port: number): Promise<S> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => resolve());
  });
  return server;
}
