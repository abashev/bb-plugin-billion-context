// A stand-in for `bili start`, run with Node by the tests. Like bili, it
// writes every log line to stderr.
//
// FAKE_BILI_MODE picks the scenario: healthy (default), unhealthy (health
// check answers 503), exit (bind failure), or hang (never listens).
// FAKE_BILI_LINES prints extra lines, FAKE_BILI_CRASH_MS exits with code 3
// after that delay, and FAKE_BILI_IGNORE_SIGTERM=1 ignores SIGTERM.
// FAKE_BILI_HEALTHY_AFTER_MS answers 503 until that much time has passed,
// FAKE_BILI_NEW_ID_MS switches to a new instanceId after that delay, and
// FAKE_BILI_HANDOVER_MS hands the port to a replacement after that delay the
// way bili's self-restart does: the replacement inherits stdio, and this
// process exits once the replacement answers.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, get } from "node:http";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const host = option("--host") ?? "127.0.0.1";
const port = Number(option("--port") ?? "8787");
const mode = process.env.FAKE_BILI_MODE ?? "healthy";
const replacement = process.env.FAKE_BILI_REPLACEMENT === "1";
const startedAt = Date.now();
let instanceId = randomUUID();

const say = (level: string, text: string) =>
  process.stderr.write(`2026-12-19T00:00:00.000 [${level}] [v=test] ${text}\n`);
const afterMs = (name: string, action: () => void) => {
  const ms = process.env[name];
  if (ms !== undefined) setTimeout(action, Number(ms));
};

if (replacement) {
  say("info", "replacement started");
  // Never outlive a failed test by long.
  setTimeout(() => process.exit(0), 10_000).unref();
} else {
  say(
    "info",
    `args=${args.join(" ")} ACP_DEBUG=${process.env.ACP_DEBUG ?? ""}`,
  );
  if (process.env.FAKE_BILI_PRINT_DOMAINS)
    say("info", `domains=${process.env.BILI_MITM_DOMAINS}`);
  say("debug", "debug detail");
  say("warn", "warning detail");
  say("error", "error detail");
}

if (process.env.FAKE_BILI_IGNORE_SIGTERM === "1") {
  process.on("SIGTERM", () => say("info", "ignoring SIGTERM"));
}

const server = createServer((req, res) => {
  const warmedUp =
    Date.now() - startedAt >=
    Number(process.env.FAKE_BILI_HEALTHY_AFTER_MS ?? 0);
  const healthy =
    req.url === "/__bili/health" && mode !== "unhealthy" && warmedUp;
  res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" });
  res.end(
    JSON.stringify(
      healthy ? { ok: true, instanceId, pid: process.pid } : { ok: false },
    ),
  );
});

if (mode === "exit") {
  say("error", `listen EADDRINUSE: address already in use ${host}:${port}`);
  process.exit(1);
} else if (mode === "hang") {
  setInterval(() => {}, 1000);
} else if (replacement) {
  // The old process closes the port just before spawning this one.
  const listen = () => server.listen(port, host);
  server.on("error", () => setTimeout(listen, 20));
  server.on("listening", () => {
    say("info", "replacement listening");
    // Ticks start well after the old process has exited.
    setTimeout(
      () => setInterval(() => say("info", "replacement tick"), 50),
      500,
    );
  });
  listen();
} else {
  server.on("error", (error) => {
    say("error", error.message);
    process.exit(1);
  });
  server.listen(port, host, () => {
    say("info", `listening on ${host}:${port}`);
    const extra = Number(process.env.FAKE_BILI_LINES ?? "0");
    for (let index = 1; index <= extra; index++) say("info", `line ${index}`);
    afterMs("FAKE_BILI_CRASH_MS", () => {
      say("error", "fatal: crashed");
      process.exit(3);
    });
    afterMs("FAKE_BILI_NEW_ID_MS", () => {
      instanceId = randomUUID();
    });
    afterMs("FAKE_BILI_HANDOVER_MS", handOver);
  });
}

function handOver() {
  say("info", "restarting");
  server.close();
  server.closeAllConnections();
  spawn(process.execPath, process.argv.slice(1), {
    stdio: "inherit",
    env: { ...process.env, FAKE_BILI_REPLACEMENT: "1" },
  }).unref();
  const poll = () =>
    get({ host, port, path: "/__bili/health", agent: false }, (res) => {
      res.resume();
      process.exit(0);
    }).on("error", () => setTimeout(poll, 20));
  poll();
}
