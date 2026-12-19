// Overview statistics: reads GET /__bili/overview and turns it into the ten
// cards of the bili dashboard's Overview page, formatted the same way.
//
// The request goes from the plugin server over plain node:http, like the
// health probe, so neither CORS nor a system proxy applies.
import { request } from "node:http";
import { z } from "zod";
import { OVERVIEW_CARDS } from "./overview-cards.ts";
import type {
  CardTone,
  OverviewCard,
  OverviewCardId,
} from "./overview-cards.ts";

export type OverviewResult =
  { ok: true; cards: OverviewCard[] } | { ok: false; message: string };

const NONE = "—";
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** Codes that mean nothing accepted the connection at this address. */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

const bodySchema = z.object({
  overview: z.record(z.string(), z.unknown()),
});

/** `host:port`, with IPv6 hosts in brackets. */
export function formatAddress(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

/** The bili dashboard's Overview page at this address. */
export function dashboardUrl(host: string, port: number): string {
  return `http://${formatAddress(host, port)}/__bili/#/overview`;
}

/** Token counts as the dashboard shows them (`fmtW`): 1.23B, 35.7M, 457K, 1.1K. */
export function formatTokens(value: number): string {
  const n = Math.round(value);
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (abs >= 1e4) return Math.round(n / 1e3) + "K";
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(n);
}

/** Dollar amounts as the dashboard shows them (`fmtUsd`). */
export function formatUsd(value: number): string {
  const abs = Math.abs(value);
  return (
    (value < 0 ? "−" : "") + "$" + (abs >= 1 ? abs.toFixed(2) : abs.toFixed(4))
  );
}

/** Maps the `overview` object to the dashboard's ten cards, in order. */
export function toCards(overview: Record<string, unknown>): OverviewCard[] {
  const num = (key: string): number | null => readNumber(overview[key]);
  const tokens = (key: string): string => {
    const value = num(key);
    return value ? formatTokens(value) : NONE;
  };
  // Savings are green on the dashboard; a dash carries no colour.
  const saving = (value: string): CardTone => (value === NONE ? null : "good");

  const gross = tokens("grossSavedTotal");

  let net = NONE;
  if (overview.hasFoldData === true) {
    const value = num("netSavedTotal") ?? 0;
    net = (value < 0 ? "-" : "") + formatTokens(Math.abs(value));
  }

  let payback = NONE;
  let paybackTone: CardTone = null;
  const paybackTotal = overview.paybackUsdTotal;
  if (typeof paybackTotal === "object" && paybackTotal !== null) {
    const { saved, spent } = paybackTotal as Record<string, unknown>;
    const value = (readNumber(saved) ?? 0) - (readNumber(spent) ?? 0);
    payback = "≈ " + formatUsd(value);
    if (value !== 0) paybackTone = value > 0 ? "good" : "bad";
  }

  const hitPct = num("hitPct");
  const spend =
    overview.hasMoneyData === true ? formatUsd(num("costUsdTotal") ?? 0) : NONE;

  const values: Record<OverviewCardId, { value: string; tone?: CardTone }> = {
    sessions: { value: String(num("sessions") ?? 0) },
    requests: { value: tokens("requests") },
    gross: { value: gross, tone: saving(gross) },
    net: { value: net, tone: saving(net) },
    payback: { value: payback, tone: paybackTone },
    hitPct: { value: hitPct === null ? NONE : hitPct.toFixed(1) + "%" },
    input: { value: tokens("inputTokens") },
    cached: { value: tokens("cachedTokens") },
    output: { value: tokens("outputTokens") },
    spend: { value: spend },
  };
  return OVERVIEW_CARDS.map(({ id, title }) => ({
    id,
    title,
    value: values[id].value,
    tone: values[id].tone ?? null,
  }));
}

/** Reads the overview from a bili at this address. Never throws. */
export function fetchOverview(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<OverviewResult> {
  const address = formatAddress(host, port);
  const notRunning = `bili is not running at ${address}.`;
  const notBili = `The service at ${address} is not bili.`;
  // An older bili without the overview endpoint answers 404, like any other
  // service, so this message does not claim either.
  const noOverview = `The service at ${address} has no bili overview.`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: OverviewResult) => {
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
        path: "/__bili/overview",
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
            finish({ ok: false, message: "bili's overview is too large." });
          else chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode === 404) {
            finish({ ok: false, message: noOverview });
            return;
          }
          const overview =
            res.statusCode === 200
              ? parseBody(Buffer.concat(chunks).toString("utf8"))
              : null;
          finish(
            overview === null
              ? { ok: false, message: notBili }
              : { ok: true, cards: toCards(overview) },
          );
        });
        res.on("error", () => finish({ ok: false, message: notBili }));
      },
    );

    const timer = setTimeout(() => {
      finish({
        ok: false,
        message: `bili at ${address} did not answer within ${timeoutMs / 1000} s.`,
      });
    }, timeoutMs);

    req.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        message:
          error.code !== undefined && UNREACHABLE_CODES.has(error.code)
            ? notRunning
            : notBili,
      });
    });
    req.end();
  });
}

function parseBody(body: string): Record<string, unknown> | null {
  try {
    const parsed = bodySchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.overview : null;
  } catch {
    return null;
  }
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
