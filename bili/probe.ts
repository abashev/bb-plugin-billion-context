// Address check: asks GET /__bili/health whether a healthy bili answers.
//
// An open TCP port alone never counts as healthy. Only a 200 response whose
// JSON body has `ok: true` and a non-empty `instanceId` does.
import { request } from "node:http";

export type ProbeResult =
  | { kind: "free" }
  | { kind: "healthy"; instanceId: string }
  | { kind: "occupied"; reason: string };

export type Probe = (
  host: string,
  port: number,
  timeoutMs: number,
) => Promise<ProbeResult>;

const MAX_BODY_BYTES = 64 * 1024;
const NOT_BILI = "Another service is listening on this port.";

/** Codes that mean nothing accepted the connection at this address. */
const FREE_ERROR_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

export const probeAddress: Probe = (host, port, timeoutMs) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve(result);
    };

    const req = request(
      {
        hostname: host,
        port,
        path: "/__bili/health",
        method: "GET",
        agent: false,
        headers: { accept: "application/json" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES)
            finish({ kind: "occupied", reason: NOT_BILI });
          else chunks.push(chunk);
        });
        res.on("end", () => {
          const instanceId =
            res.statusCode === 200
              ? readInstanceId(Buffer.concat(chunks).toString("utf8"))
              : null;
          finish(
            instanceId === null
              ? { kind: "occupied", reason: NOT_BILI }
              : { kind: "healthy", instanceId },
          );
        });
        res.on("error", () => finish({ kind: "occupied", reason: NOT_BILI }));
      },
    );

    const timer = setTimeout(() => {
      finish({
        kind: "occupied",
        reason: `The port did not answer the health check within ${formatSeconds(timeoutMs)}.`,
      });
    }, timeoutMs);

    req.on("error", (error: NodeJS.ErrnoException) => {
      finish(
        error.code !== undefined && FREE_ERROR_CODES.has(error.code)
          ? { kind: "free" }
          : { kind: "occupied", reason: NOT_BILI },
      );
    });
    req.end();
  });

function readInstanceId(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { ok, instanceId } = parsed as Record<string, unknown>;
    return ok === true && typeof instanceId === "string" && instanceId !== ""
      ? instanceId
      : null;
  } catch {
    return null;
  }
}

export function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
}
