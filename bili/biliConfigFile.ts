// Where bili keeps its config file and how the plugin reads and writes it.
// The path rules follow bili's own: BILI_CONFIG_FILE (a path, or a bare
// name inside the config directory), else the XDG config directory.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** bili's config file for this environment. */
export function biliConfigPath(env: NodeJS.ProcessEnv): string {
  const home = env.HOME || homedir();
  const base = env.XDG_CONFIG_HOME
    ? path.resolve(env.XDG_CONFIG_HOME)
    : path.join(home, ".config");
  const dir = path.join(base, "billion-context");
  const ref = env.BILI_CONFIG_FILE;
  if (!ref) return path.join(dir, "billion-context.json");
  if (ref.includes("/") || ref.includes("\\") || isFile(ref))
    return path.resolve(ref);
  return path.join(dir, `${ref}.json`);
}

/**
 * The config file a running bili reports in `GET /__bili/config`; null when
 * the answer has no absolute path (bili is not running, or is too old).
 */
export function configPathFrom(json: unknown): string | null {
  if (typeof json !== "object" || json === null) return null;
  const value = (json as { path?: unknown }).path;
  return typeof value === "string" && path.isAbsolute(value) ? value : null;
}

/** The file's text, or null when it does not exist. Other errors throw. */
export function readConfigText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Replaces the file in one step: bili never reads half a file. */
export function writeConfigText(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temp, "wx", 0o600);
    writeSync(descriptor, text);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temp, file);
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temp);
    } catch {
      // Already renamed or never created.
    }
    throw error;
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
