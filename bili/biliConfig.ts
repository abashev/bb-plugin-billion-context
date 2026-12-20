// bili's config file as text: context size declarations and the example the
// settings page inserts. No Node imports, so the settings page can use it.
//
// bili looks a model's window up under the route its traffic came through:
// `mitm://<host>` for login clients behind HTTPS_PROXY (Codex),
// `https://<host>` for `/bili/<url>` traffic (Claude Code). Nothing in a
// session says which one it was, so sizes go under both; bili never mixes
// the two.

type JsonObject = Record<string, unknown>;

export type ConfigCheck =
  { ok: true; config: JsonObject } | { ok: false; message: string };

export type ContextSizeEdit =
  { ok: true; changed: boolean; text: string } | { ok: false; message: string };

/** What the editor starts with when bili has no config file yet. */
export const EMPTY_CONFIG_TEXT = '{\n  "providers": {}\n}\n';

/** Sizes bb reported on 2026-12 for the models it runs through bili. */
const EXAMPLE_PROVIDERS: Record<string, Record<string, number>> = {
  "mitm://chatgpt.com": {
    "gpt-6.3-astra": 258400,
    "gpt-6-sol": 258400,
    "gpt-6-luna": 258400,
  },
  "https://api.anthropic.com": {
    "claude-opus-5-5": 1000000,
  },
};

/** Both route keys bili may look a session's model up under. */
export function routeKeys(upstreamOrigin: string): string[] {
  let host: string;
  try {
    host = new URL(upstreamOrigin).host;
  } catch {
    return [];
  }
  return host === "" ? [] : [`mitm://${host}`, `https://${host}`];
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

/**
 * Adds `providers[route].models[model].context` under every route where the
 * model has none, keeping everything else; an existing value is never
 * changed. `changed` is false when nothing was missing.
 */
export function withMissingContextSize(
  text: string,
  routes: readonly string[],
  model: string,
  size: number,
): ContextSizeEdit {
  const check = checkConfigText(text);
  if (!check.ok) return check;
  const config = check.config;
  let changed = false;
  for (const route of routes) {
    const entry = descend(config, ["providers", route, "models", model]);
    if (entry === null)
      return {
        ok: false,
        message: `${route} → ${model}: a value on the way is not an object`,
      };
    if (entry.context !== undefined) continue;
    entry.context = size;
    changed = true;
  }
  return {
    ok: true,
    changed,
    text: changed ? `${JSON.stringify(config, null, 2)}\n` : text,
  };
}

/** True when the text sets nothing: blank, `{}`, or an empty `providers`. */
export function isEmptyConfig(text: string): boolean {
  if (text.trim() === "") return true;
  const check = checkConfigText(text);
  return (
    check.ok &&
    Object.entries(check.config).every(
      ([key, value]) =>
        key === "providers" &&
        isObject(value) &&
        Object.keys(value).length === 0,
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
