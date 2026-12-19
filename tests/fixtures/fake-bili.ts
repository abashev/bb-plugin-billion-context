// A stand-in for `bili start`, run with Node by the tests.
//
// FAKE_BILI_MODE picks the scenario: healthy (default), unhealthy (health
// check answers 503), exit (bind failure), or hang (never listens).
// FAKE_BILI_LINES prints extra lines, FAKE_BILI_CRASH_MS exits with code 3
// after that delay, and FAKE_BILI_IGNORE_SIGTERM=1 ignores SIGTERM.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const host = option("--host") ?? "127.0.0.1";
const port = Number(option("--port") ?? "8787");
const mode = process.env.FAKE_BILI_MODE ?? "healthy";
const instanceId = randomUUID();

const line = (level: string, text: string) =>
  `2026-12-19T00:00:00.000 [${level}] [v=test] ${text}`;

console.log(
  line(
    "info",
    `args=${args.join(" ")} ACP_DEBUG=${process.env.ACP_DEBUG ?? ""}`,
  ),
);
console.log(line("debug", "debug detail"));
console.error(line("warn", "warning detail"));
console.error(line("error", "error detail"));

if (process.env.FAKE_BILI_IGNORE_SIGTERM === "1") {
  process.on("SIGTERM", () => console.log(line("info", "ignoring SIGTERM")));
}

if (mode === "exit") {
  console.error(
    line("error", `listen EADDRINUSE: address already in use ${host}:${port}`),
  );
  process.exit(1);
} else if (mode === "hang") {
  setInterval(() => {}, 1000);
} else {
  const server = createServer((req, res) => {
    const healthy = req.url === "/__bili/health" && mode !== "unhealthy";
    res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        healthy ? { ok: true, instanceId, pid: process.pid } : { ok: false },
      ),
    );
  });
  server.on("error", (error) => {
    console.error(line("error", error.message));
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(line("info", `listening on ${host}:${port}`));
    const extra = Number(process.env.FAKE_BILI_LINES ?? "0");
    for (let index = 1; index <= extra; index++)
      console.log(line("info", `line ${index}`));
    const crashMs = process.env.FAKE_BILI_CRASH_MS;
    if (crashMs !== undefined) {
      setTimeout(() => {
        console.error(line("error", "fatal: crashed"));
        process.exit(3);
      }, Number(crashMs));
    }
  });
}
