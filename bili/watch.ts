// Keeps a plugin-owned bili running while automatic start is on.
//
// The watch checks the saved address when the plugin loads and then every
// interval, whether or not the settings page is open. When nothing holds the
// address it starts the plugin's own bili: after load, after an external bili
// went away, or after the plugin's own bili exited. An external bili and
// other services are left alone. Stop pauses the watch so a stopped server
// stays stopped; Start resumes it.
import type {
  BiliController,
  ServerState,
  StartOptions,
} from "./controller.ts";
import type { Settings } from "./settings.ts";

export type WatchedController = Pick<BiliController, "refresh" | "start">;

export type WatchOptions = {
  controller: WatchedController;
  /** The current settings; read on every check. */
  settings: () => Settings;
  intervalMs?: number;
};

const DEFAULT_INTERVAL_MS = 10_000;

export class BiliWatch {
  readonly #controller: WatchedController;
  readonly #settings: () => Settings;
  readonly #intervalMs: number;

  #timer: ReturnType<typeof setInterval> | null = null;
  #checking = false;
  #paused = false;
  #disposed = false;
  // State at the end of the previous check; names the reason for a start.
  #lastSeen: ServerState | null = null;
  // The previous start failed; further failures stay out of the log.
  #failing = false;

  constructor(options: WatchOptions) {
    this.#controller = options.controller;
    this.#settings = options.settings;
    this.#intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  /** Whether the watch would start bili now that the address is free. */
  get active(): boolean {
    return !this.#disposed && !this.#paused && this.#settings().autoStart;
  }

  /** Checks now and then every interval until disposed. */
  run(): void {
    if (this.#disposed || this.#timer !== null) return;
    void this.check();
    this.#timer = setInterval(() => void this.check(), this.#intervalMs);
    this.#timer.unref?.();
  }

  /** Starts bili if the address is free; does nothing while a check runs. */
  async check(): Promise<void> {
    if (this.#checking || !this.active) return;
    this.#checking = true;
    try {
      const seen = await this.#controller.refresh(this.#settings());
      if (!seen.canStart || !this.active) {
        this.#failing = false;
        this.#lastSeen = seen.state;
        return;
      }
      const options: StartOptions = {
        reason: reasonFor(this.#lastSeen),
        quiet: this.#failing,
      };
      const result = await this.#controller.start(this.#settings(), options);
      this.#failing = result.state.status === "startFailed";
      this.#lastSeen = result.state;
    } finally {
      this.#checking = false;
    }
  }

  pause(): void {
    this.#paused = true;
  }

  resume(): void {
    this.#paused = false;
    this.#failing = false;
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }
}

function reasonFor(lastSeen: ServerState | null): string {
  if (lastSeen === null) return "the plugin loaded";
  if (lastSeen.status === "running") {
    return lastSeen.owner === "external"
      ? "the external bili is gone"
      : "bili exited";
  }
  if (lastSeen.status === "unhealthy") return "bili exited";
  if (lastSeen.status === "startFailed") return "trying again";
  return "the address is free";
}
