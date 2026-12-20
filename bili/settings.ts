// Plugin settings: the stored shape, defaults, and server-side validation.
//
// The settings page edits one field at a time. Each edit is validated here on
// the server; an invalid value is reported next to its field and the last
// valid value stays saved.
import { isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { z } from "zod";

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
  /**
   * Context size, in thousands of tokens, the plugin gives a Codex model it
   * adds to bili's config; null adds nothing.
   */
  codexContextSize: number | null;
  /** The same for Claude Code models. */
  claudeContextSize: number | null;
};

export type SettingsField = keyof Settings;

/** A partial edit as typed by the user; host and port arrive as raw text. */
export type SettingsEdit = {
  host?: string;
  port?: string;
  logLevel?: LogLevel;
  autoStart?: boolean;
  showMeter?: boolean;
  codexContextSize?: string;
  claudeContextSize?: string;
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
  codexContextSize: 230,
  claudeContextSize: 400,
};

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
  codexContextSize: contextSizeSchema.catch(DEFAULT_SETTINGS.codexContextSize),
  claudeContextSize: contextSizeSchema.catch(
    DEFAULT_SETTINGS.claudeContextSize,
  ),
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
  for (const field of ["codexContextSize", "claudeContextSize"] as const) {
    const text = edit[field];
    if (text === undefined) continue;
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
