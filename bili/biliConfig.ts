// Shared by the settings page and the server. Keep file access in biliConfigFile.ts.

type JsonObject = Record<string, unknown>;

export type ConfigCheck =
  { ok: true; config: JsonObject } | { ok: false; message: string };

export type ConfigEdit =
  { ok: true; changed: boolean; text: string } | { ok: false; message: string };

/** What the editor starts with when bili has no config file yet. */
export const EMPTY_CONFIG_TEXT = '{\n  "providers": {}\n}\n';

export const ANTHROPIC_URL = "https://api.anthropic.com";

/** Sizes bb reported on 2026-12 for the models it runs through bili. */
const EXAMPLE_PROVIDERS: Record<string, Record<string, number>> = {
  "mitm://chatgpt.com": {
    "gpt-6.3-astra": 258400,
    "gpt-6-sol": 258400,
    "gpt-6-luna": 258400,
  },
  [ANTHROPIC_URL]: {
    "claude-opus-5-5": 1000000,
  },
};

/** Codex and Kimi Code use bili's HTTPS proxy. Its model key includes only the host and port. */
export function mitmRouteKey(upstreamOrigin: string): string | null {
  const host = URL.parse(upstreamOrigin)?.host;
  return host ? `mitm://${host}` : null;
}

/**
 * Strict JSON with an object at the top. Comments and trailing commas,
 * which bili itself accepts, are refused: rewriting would drop them.
 */
export function checkConfigText(text: string): ConfigCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
  return isObject(parsed)
    ? { ok: true, config: parsed }
    : { ok: false, message: "the top level must be a JSON object" };
}

/** Missing means bili uses its own default. Invalid values need a manual edit. */
export function visibilityMarkers(text: string): boolean | undefined | null {
  const check = checkConfigText(text);
  return check.ok ? markerValue(check.config) : null;
}

function markerValue({ compress }: JsonObject): boolean | undefined | null {
  if (compress === undefined) return undefined;
  if (!isObject(compress)) return null;
  const value = compress.visibilityMarkers;
  return value === undefined || typeof value === "boolean" ? value : null;
}

/** On startup only fill a missing value. A switch edit sets it explicitly. */
export function withVisibilityMarkers(
  text: string,
  enabled?: boolean,
): ConfigEdit {
  const check = checkConfigText(text);
  if (!check.ok) return check;
  const current = markerValue(check.config);
  if (current === null)
    return {
      ok: false,
      message: "Check compress.visibilityMarkers in bili config.",
    };
  if (current !== undefined && (enabled === undefined || enabled === current))
    return { ok: true, changed: false, text };
  const { compress } = check.config;
  check.config.compress = {
    ...(isObject(compress) ? compress : {}),
    visibilityMarkers: enabled ?? false,
  };
  return {
    ok: true,
    changed: true,
    text: JSON.stringify(check.config, null, 2) + "\n",
  };
}

/** Fill only a missing context on this provider's route. */
export function withMissingContextSize(
  text: string,
  route: string,
  model: string,
  size: number,
): ConfigEdit {
  const check = checkConfigText(text);
  if (!check.ok) return check;
  const entry = descend(check.config, ["providers", route, "models", model]);
  if (entry === null)
    return {
      ok: false,
      message: `${route} → ${model}: a value on the way is not an object`,
    };
  if (entry.context !== undefined) return { ok: true, changed: false, text };
  entry.context = size;
  return {
    ok: true,
    changed: true,
    text: `${JSON.stringify(check.config, null, 2)}\n`,
  };
}

/** A marker preference alone still leaves room for the example models. */
export function isEmptyConfig(text: string): boolean {
  if (text.trim() === "") return true;
  const check = checkConfigText(text);
  return (
    check.ok &&
    Object.entries(check.config).every(
      ([key, value]) =>
        isObject(value) &&
        ((key === "providers" && Object.keys(value).length === 0) ||
          (key === "compress" &&
            Object.keys(value).length === 1 &&
            typeof value.visibilityMarkers === "boolean")),
    )
  );
}

/**
 * The editor text with the example sizes added. Models already declared
 * keep their values; text that does not parse is replaced by the example.
 */
export function insertExample(text: string): string {
  const check = checkConfigText(text);
  const config = check.ok ? check.config : {};
  for (const [route, sizes] of Object.entries(EXAMPLE_PROVIDERS)) {
    for (const [model, size] of Object.entries(sizes)) {
      const entry = descend(config, ["providers", route, "models", model]);
      if (entry !== null && entry.context === undefined) entry.context = size;
    }
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * The object at `path`, creating missing levels. Null when a level exists
 * but is not an object: the user's value is never replaced.
 */
function descend(root: JsonObject, path: readonly string[]): JsonObject | null {
  let node = root;
  for (const key of path) {
    const value = node[key];
    if (value === undefined) {
      const child: JsonObject = {};
      node[key] = child;
      node = child;
    } else if (isObject(value)) {
      node = value;
    } else {
      return null;
    }
  }
  return node;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
