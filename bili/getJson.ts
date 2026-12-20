// JSON requests to bili: the context meter's reads and the config reload.
import { request } from "node:http";

/** A session's detail is large (hundreds of KB); anything past this is wrong. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** GETs JSON from bili at this address; `null` on any failure. Never throws. */
export function getJson(
  host: string,
  port: number,
  path: string,
  timeoutMs: number,
): Promise<unknown> {
  return requestJson("GET", host, port, path, timeoutMs);
}

/** POSTs without a body (bili's actions); `null` on any failure. */
export function postJson(
  host: string,
  port: number,
  path: string,
  timeoutMs: number,
): Promise<unknown> {
  return requestJson("POST", host, port, path, timeoutMs);
}

function requestJson(
  method: "GET" | "POST",
  host: string,
  port: number,
  path: string,
  timeoutMs: number,
): Promise<unknown> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve(value);
    };
    const req = request(
      {
        hostname: host,
        port,
        path,
        method,
        agent: false,
        headers: { accept: "application/json" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) finish(null);
          else chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode !== 200) {
            finish(null);
            return;
          }
          try {
            finish(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            finish(null);
          }
        });
        res.on("error", () => finish(null));
      },
    );
    const timer = setTimeout(() => finish(null), timeoutMs);
    req.on("error", () => finish(null));
    req.end();
  });
}
