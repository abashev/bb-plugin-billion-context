// Certificate lookup and HTTPS proxy settings for Codex and Kimi Code.
//
// The certificate lookup repeats bili's own rules (bili 0.1.219,
// `dataChannel()` / `dataDirName()` / `resolveCombinedCaPath()`): the folder
// bili is installed in only names its release channel, and the channel names
// the data folder under `$XDG_DATA_HOME` or `~/.local/share`.
import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type BiliCerts = {
  channel: string;
  dataDir: string;
  /** bili's root plus the system roots; what `bili codex` sets as SSL_CERT_FILE. */
  combinedCa: string;
  /** bili's root only; for Node's NODE_EXTRA_CA_CERTS. */
  rootCa: string;
};

export type ProxyEnvEntry = {
  name: string;
  value: string;
  reason: string;
  recordValue: true;
};

type Env = Readonly<Record<string, string | undefined>>;

const CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The executable `name` would run: itself when it is a path, else from PATH. */
export function findExecutable(name: string, env: Env): string | null {
  if (name.includes("/") || name.includes(path.sep))
    return isExecutable(name) ? name : null;
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (dir === "") continue;
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Certificate paths bili installed at `executable` uses. */
export function locateBiliCerts(executable: string, env: Env): BiliCerts {
  const channel = readChannel(realScriptDir(executable));
  const name =
    channel === "main" ? "billion-context" : `billion-context-${channel}`;
  // As bili's resolveCaCertPath(): XDG_DATA_HOME as given, not resolved.
  const base =
    env.XDG_DATA_HOME || path.join(env.HOME || homedir(), ".local/share");
  const dataDir = path.join(base, name);
  return {
    channel,
    dataDir,
    combinedCa: path.join(dataDir, "ca", "combined-ca.pem"),
    rootCa: path.join(dataDir, "ca", "root-ca.pem"),
  };
}

export function httpsProxyEntries(
  provider: "codex" | "acp-kimi-code",
  origin: string,
  certs: BiliCerts,
): ProxyEnvEntry[] {
  const reason = `billion-context proxy at ${origin}`;
  const entry = (name: string, value: string): ProxyEnvEntry => ({
    name,
    value,
    reason,
    recordValue: true,
  });
  const common = [
    entry("HTTPS_PROXY", origin),
    entry("SSL_CERT_FILE", certs.combinedCa),
  ];
  // Match `bili kimi`. Changing KIMI_CODE_BASE_URL would change the OAuth
  // credential scope. bb rejects the entire list for a lowercase env name.
  if (provider === "acp-kimi-code")
    return [...common, entry("NODE_EXTRA_CA_CERTS", certs.combinedCa)];
  return [
    ...common,
    entry("NODE_EXTRA_CA_CERTS", certs.rootCa),
    entry("BILLION_CONTEXT_PROXY", origin),
  ];
}

function realScriptDir(executable: string): string {
  try {
    return path.dirname(realpathSync(executable));
  } catch {
    return path.dirname(executable);
  }
}

/** bili's `dataChannel()`: build-info.json next to the script or one level up. */
function readChannel(scriptDir: string): string {
  if (path.basename(scriptDir) === "src") return "dev";
  for (const dir of [scriptDir, path.dirname(scriptDir)]) {
    let channel: unknown;
    try {
      const info: unknown = JSON.parse(
        readFileSync(path.join(dir, "build-info.json"), "utf8"),
      );
      channel =
        typeof info === "object" && info !== null
          ? (info as { channel?: unknown }).channel
          : undefined;
    } catch {
      continue;
    }
    if (typeof channel === "string" && CHANNEL_RE.test(channel)) return channel;
  }
  return "dev";
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
