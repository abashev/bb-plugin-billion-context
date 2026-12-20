// Context sizes for new models: after a thread's first answer, adds its
// model to bili's config file with the default size of the thread's provider
// unless the model is already there, and reloads bili. An existing value is
// never changed. Each thread is checked once per plugin load; later answers
// cost nothing.
import {
  EMPTY_CONFIG_TEXT,
  codexRouteKey,
  withMissingContextSize,
} from "./biliConfig.ts";
import { readConfigText, writeConfigText } from "./biliConfigFile.ts";

export type ContextSizerOptions = {
  /**
   * Context size in tokens for a new model of the provider; null when the
   * provider is not supported or its default is empty.
   */
  defaultSize: (providerId: string) => number | null;
  /** Includes any path prefix that bili omits from upstreamOrigin. */
  claudeEndpoint: () => string | null;
  /** The thread's bili session; null before its first context usage event. */
  session: (threadId: string) => Promise<string | null>;
  /** bili's `GET /__bili/sessions`; null when bili does not answer. */
  sessions: () => Promise<unknown>;
  /** bili's `POST /__bili/config/reload`. */
  reload: () => Promise<unknown>;
  /** Called after the plugin changed the file. */
  changed: () => void;
  /** The file bili reads, asked again for every edit. */
  configPath: () => Promise<string>;
  log: (level: "info" | "warn", message: string) => void;
};

export class ContextSizer {
  readonly #options: ContextSizerOptions;
  readonly #checked = new Set<string>();
  #badFileLogged = false;
  /** File edits run one at a time so two threads never race on the file. */
  #writing: Promise<void> = Promise.resolve();

  constructor(options: ContextSizerOptions) {
    this.#options = options;
  }

  /** Called when a thread finishes a turn. Never throws. */
  async onIdle(threadId: string, providerId: string): Promise<void> {
    const options = this.#options;
    if (this.#checked.has(threadId)) return;
    // Unsupported provider or empty default: nothing to read.
    if (options.defaultSize(providerId) === null) return;
    const session = await options.session(threadId).catch(() => null);
    // No answer from a model yet: the next turn tries again.
    if (session === null || this.#checked.has(threadId)) return;
    this.#checked.add(threadId);

    const found = findSession(await options.sessions(), session);
    if (found === null) return;
    const route =
      providerId === "claude-code"
        ? options.claudeEndpoint()
        : codexRouteKey(found.upstreamOrigin);
    if (route === null) return;
    const edit = this.#writing.then(() =>
      this.#add(route, found.model, providerId),
    );
    this.#writing = edit;
    await edit;
  }

  async #add(route: string, model: string, providerId: string): Promise<void> {
    const { log } = this.#options;
    if (this.#options.defaultSize(providerId) === null) return;
    const configPath = await this.#options.configPath();
    // The provider may have been disabled while waiting for the file path.
    const size = this.#options.defaultSize(providerId);
    if (size === null) return;
    try {
      const text = readConfigText(configPath) ?? EMPTY_CONFIG_TEXT;
      const edit = withMissingContextSize(text, route, model, size);
      if (!edit.ok) {
        if (!this.#badFileLogged)
          log("warn", `Not updating ${configPath}: ${edit.message}`);
        this.#badFileLogged = true;
        return;
      }
      if (!edit.changed) return;
      writeConfigText(configPath, edit.text);
      this.#options.changed();
      await this.#options.reload();
      log("info", `Added ${model} to bili config (${route}): ${size}`);
    } catch (error) {
      log("warn", `Could not update ${configPath}: ${String(error)}`);
    }
  }
}
/** The session's model and upstream from bili's session list. */
function findSession(
  json: unknown,
  id: string,
): { model: string; upstreamOrigin: string } | null {
  if (typeof json !== "object" || json === null) return null;
  const sessions = (json as { sessions?: unknown }).sessions;
  if (!Array.isArray(sessions)) return null;
  for (const item of sessions as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const {
      id: itemId,
      model,
      upstreamOrigin,
    } = item as Record<string, unknown>;
    if (itemId !== id) continue;
    return typeof model === "string" &&
      model !== "" &&
      typeof upstreamOrigin === "string"
      ? { model, upstreamOrigin }
      : null;
  }
  return null;
}
