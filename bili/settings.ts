// Plugin settings: the stored shape, defaults, and server-side validation.
//
// The settings page edits one field at a time. Each edit is validated here on
// the server; an invalid value is reported next to its field and the last
// valid value stays saved.
import { isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { z } from "zod";
import { ANTHROPIC_URL } from "./biliConfig.ts";

export const LOG_LEVELS = ["info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type Settings = {
  host: string;
  port: number;
  logLevel: LogLevel;
  /** Start bili when the plugin loads and whenever the address is free. */
  autoStart: boolean;
  /** Show the context meter above the composer in threads. */
  showMeter: boolean;
  codexEnabled: boolean;
  claudeEnabled: boolean;
  kimiEnabled: boolean;
  claudeEndpoint: string;
  /**
   * Context size, in thousands of tokens, the plugin gives a Codex model it
   * adds to bili's config; null adds nothing.
   */
  codexContextSize: number | null;
  /** The same for Claude Code models. */
  claudeContextSize: number | null;
  kimiContextSize: number | "auto" | null;
};

export type SettingsField = keyof Settings;

/** A partial edit as typed by the user; host and port arrive as raw text. */
export type SettingsEdit = {
  host?: string;
  port?: string;
  logLevel?: LogLevel;
  autoStart?: boolean;
  showMeter?: boolean;
  codexEnabled?: boolean;
  claudeEnabled?: boolean;
  kimiEnabled?: boolean;
  claudeEndpoint?: string;
  codexContextSize?: string;
  claudeContextSize?: string;
  kimiContextSize?: string;
};

export type SettingsErrors = Partial<Record<SettingsField, string>>;

export type SettingsEditResult =
  { ok: true; settings: Settings } | { ok: false; errors: SettingsErrors };

export const DEFAULT_SETTINGS: Settings = {
  host: "127.0.0.1",
  port: 18787,
  logLevel: "info",
  autoStart: true,
  showMeter: true,
  codexEnabled: true,
  claudeEnabled: true,
  kimiEnabled: true,
  claudeEndpoint: "",
  codexContextSize: 230,
  claudeContextSize: 400,
  // Kimi models have different context windows. Use the exact window reported by ACP.
  kimiContextSize: "auto",
};

const ENDPOINT_ERROR =
  "Enter a trusted HTTPS base URL or local loopback HTTP URL without credentials, query or fragment, or clear the field.";
const LOOP_ERROR =
  "The Claude Code endpoint must differ from the bili listener.";

function normalizeEndpoint(value: string): string | null {
  const text = value.trim();
  if (!text) return "";
  if (!/^https?:\/\/[^/]+/i.test(text) || /[\s\\?#]/.test(text)) return null;
  const url = URL.parse(text);
  if (!url || url.username || url.password || url.port === "0") return null;
  const host = url.hostname;
  if (
    url.protocol === "http:" &&
    host !== "localhost" &&
    host !== "[::1]" &&
    !(isIP(host) === 4 && host.startsWith("127."))
  )
    return null;
  return url.href.replace(/\/+$/, "");
}

function loopsBack(endpoint: string, settings: Settings): boolean {
  const url = new URL(endpoint);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  return (
    port === settings.port &&
    (host === settings.host.toLowerCase() || isLocalHost(host))
  );
}

/** A broken stored override must never silently select Anthropic. */
export function claudeUpstream(settings: Settings): string | null {
  const endpoint = normalizeEndpoint(settings.claudeEndpoint);
  if (endpoint === null || (endpoint && loopsBack(endpoint, settings)))
    return null;
  return endpoint || ANTHROPIC_URL;
}

export function providerEnabled(
  settings: Settings,
  providerId: string,
): boolean {
  if (providerId === "codex") return settings.codexEnabled;
  if (providerId === "claude-code") return settings.claudeEnabled;
  return providerId === "acp-kimi-code" && settings.kimiEnabled;
}

const HOST_ERROR =
  "Enter a host name or IP address without a scheme, port, or path.";
const PORT_ERROR = "Enter a whole number from 1 to 65535.";
const CONTEXT_SIZE_ERROR =
  "Enter thousands of tokens, a whole number from 1 to 100000, or leave it empty.";

const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

const hostSchema = z
  .string()
  .trim()
  .min(1, "Enter a host.")
  .refine((value) => isIP(value) !== 0 || HOSTNAME.test(value), HOST_ERROR);

// bili binds to this address, so it has to belong to this machine.
const localHostSchema = hostSchema.refine(
  isLocalHost,
  "Enter an address of this machine, such as 127.0.0.1 or localhost.",
);

const portNumberSchema = z.number().int().min(1).max(65535);

const portTextSchema = z
  .string()
  .trim()
  .regex(/^\d{1,5}$/)
  .transform(Number)
  .pipe(portNumberSchema);

const logLevelSchema = z.enum(LOG_LEVELS);

const contextSizeSchema = z.number().int().min(1).max(100000).nullable();

/** Empty text clears the size; otherwise whole thousands of tokens. */
const contextSizeTextSchema = z
  .string()
  .trim()
  .regex(/^\d{0,6}$/)
  .transform((value) => (value === "" ? null : Number(value)))
  .pipe(contextSizeSchema);

const storedSettingsSchema = z.object({
  host: hostSchema.catch(DEFAULT_SETTINGS.host),
  port: portNumberSchema.catch(DEFAULT_SETTINGS.port),
  logLevel: logLevelSchema.catch(DEFAULT_SETTINGS.logLevel),
  autoStart: z.boolean().catch(DEFAULT_SETTINGS.autoStart),
  showMeter: z.boolean().catch(DEFAULT_SETTINGS.showMeter),
  codexEnabled: z.boolean().catch(true),
  claudeEnabled: z.boolean().catch(true),
  kimiEnabled: z.boolean().catch(true),
  claudeEndpoint: z
    .string()
    .default("")
    .transform(normalizeEndpoint)
    .transform((value) => value ?? "Invalid endpoint")
    .catch("Invalid endpoint"),
  codexContextSize: contextSizeSchema.catch(DEFAULT_SETTINGS.codexContextSize),
  claudeContextSize: contextSizeSchema.catch(
    DEFAULT_SETTINGS.claudeContextSize,
  ),
  kimiContextSize: contextSizeSchema
    .or(z.literal("auto"))
    .catch(DEFAULT_SETTINGS.kimiContextSize),
});

/** Reads a stored value, falling back to defaults field by field. */
export function parseStoredSettings(value: unknown): Settings {
  const parsed = storedSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS };
}

/** Applies a partial edit to the current settings, validating each field. */
export function applySettingsEdit(
  current: Settings,
  edit: SettingsEdit,
): SettingsEditResult {
  const next: Settings = { ...current };
  const errors: SettingsErrors = {};

  if (edit.host !== undefined) {
    const host = localHostSchema.safeParse(edit.host);
    if (host.success) next.host = host.data;
    else errors.host = host.error.issues[0]?.message ?? HOST_ERROR;
  }
  if (edit.port !== undefined) {
    const port = portTextSchema.safeParse(edit.port);
    if (port.success) next.port = port.data;
    else errors.port = PORT_ERROR;
  }
  if (edit.logLevel !== undefined) {
    const logLevel = logLevelSchema.safeParse(edit.logLevel);
    if (logLevel.success) next.logLevel = logLevel.data;
    else errors.logLevel = "Choose Info or Debug.";
  }
  if (edit.autoStart !== undefined) next.autoStart = edit.autoStart;
  if (edit.showMeter !== undefined) next.showMeter = edit.showMeter;
  if (edit.codexEnabled !== undefined) next.codexEnabled = edit.codexEnabled;
  if (edit.kimiEnabled !== undefined) next.kimiEnabled = edit.kimiEnabled;
  if (edit.claudeEnabled !== undefined) next.claudeEnabled = edit.claudeEnabled;
  if (edit.claudeEndpoint !== undefined) {
    const endpoint = normalizeEndpoint(edit.claudeEndpoint);
    if (endpoint === null) errors.claudeEndpoint = ENDPOINT_ERROR;
    else next.claudeEndpoint = endpoint;
  }
  if (next.claudeEndpoint && claudeUpstream(next) === null) {
    if (edit.claudeEndpoint !== undefined) errors.claudeEndpoint ??= LOOP_ERROR;
    else if (claudeUpstream(current) !== null) {
      if (next.port !== current.port) errors.port = LOOP_ERROR;
      else errors.host = LOOP_ERROR;
    }
  }
  for (const field of [
    "codexContextSize",
    "claudeContextSize",
    "kimiContextSize",
  ] as const) {
    const text = edit[field];
    if (text === undefined) continue;
    if (field === "kimiContextSize" && text.trim().toLowerCase() === "auto") {
      next.kimiContextSize = "auto";
      continue;
    }
    const size = contextSizeTextSchema.safeParse(text);
    if (size.success) next[field] = size.data;
    else errors[field] = CONTEXT_SIZE_ERROR;
  }

  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, settings: next };
}

function isLocalHost(host: string): boolean {
  const name = host.toLowerCase();
  if (name === "localhost" || name === hostname().toLowerCase()) return true;
  if (isIP(name) === 4 && name.startsWith("127.")) return true;
  if (["0.0.0.0", "::", "::1"].includes(name)) return true;
  return Object.values(networkInterfaces()).some((addresses) =>
    addresses?.some((entry) => entry.address.toLowerCase() === name),
  );
}
