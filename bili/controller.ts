// Owns the bili process the plugin starts and classifies the configured
// address for the settings page.
//
// Ownership is explicit: an instance is plugin-owned only while the child the
// controller spawned is alive and reports the instanceId it reported at
// startup. Everything else that answers the health check is external and is
// never stopped. The controller does not poll on its own; callers refresh it
// (BiliWatch does that for automatic start).
import { spawn, type ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import { LineSplitter, LogBuffer, isDebugLine } from "./logBuffer.ts";
import type { LogEntry } from "./logBuffer.ts";
import { formatSeconds, probeAddress } from "./probe.ts";
import type { Probe, ProbeResult } from "./probe.ts";
import type { LogLevel, Settings } from "./settings.ts";

export type ServerState =
  | { status: "checking" }
  | { status: "starting" }
  | { status: "stopping" }
  | { status: "stopped" }
  | { status: "running"; owner: "plugin" | "external"; instanceId: string }
  | { status: "portInUse" }
  | { status: "unhealthy" }
  | { status: "startFailed" };

export type ServerSnapshot = {
  state: ServerState;
  /** Why the server is in this state, when that needs explaining. */
  message: string | null;
  canStart: boolean;
  canStop: boolean;
  /** Host and port must not change while this is true. */
  addressLocked: boolean;
  /** Logging level of the running plugin-owned process, if any. */
  runLogLevel: LogLevel | null;
  /** False for an external instance, whose output the plugin cannot see. */
  logsAvailable: boolean;
  logs: LogEntry[];
};

export type Address = Pick<Settings, "host" | "port">;

export type StartOptions = {
  /**
   * Why bili starts without a click. An automatic start logs this reason and
   * keeps the earlier log, so the output of a crash stays above the restart.
   */
  reason?: string;
  /** Adds no plugin lines to the log; used while retries keep failing. */
  quiet?: boolean;
};

export type ControllerOptions = {
  /** Executable to run; production uses `bili`. */
  command: string;
  /** Arguments placed before `start`; tests use them to run a fake bili. */
  commandArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  probe?: Probe;
  probeTimeoutMs?: number;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
  pollIntervalMs?: number;
  /** Whether something starts bili again after it exits on its own. */
  restartsAutomatically?: () => boolean;
  /** Only after confirming the address is free, just before spawning bili. */
  beforeStart?: () => void;
  /** Called after any change visible in the snapshot. */
  onChange?: () => void;
};

type OwnedChild = {
  process: ChildProcess;
  address: Address;
  logLevel: LogLevel;
  quiet: boolean;
  instanceId: string | null;
  closed: boolean;
  exited: Promise<void>;
  markExited: () => void;
};

const KILL_WAIT_MS = 2000;
const DISPOSE_STOP_TIMEOUT_MS = 3000;
// How long output may still arrive after the process exits. A process that
// inherited the pipes (bili's self-restart replacement) keeps them open, so
// "close" may never come; its output is not ours to show.
const OUTPUT_GRACE_MS = 100;

export class BiliController {
  readonly #command: string;
  readonly #commandArgs: readonly string[];
  readonly #env: NodeJS.ProcessEnv;
  readonly #probeAddress: Probe;
  readonly #probeTimeoutMs: number;
  readonly #startupTimeoutMs: number;
  readonly #stopTimeoutMs: number;
  readonly #pollIntervalMs: number;
  readonly #restartsAutomatically: () => boolean;
  readonly #beforeStart?: () => void;
  readonly #onChange: () => void;

  #state: ServerState = { status: "checking" };
  #operation: "starting" | "stopping" | null = null;
  #child: OwnedChild | null = null;
  #checkedAddress: string | null = null;
  #probes = new Map<string, Promise<ProbeResult>>();
  // Bumped whenever the process changes hands, so slower probes started
  // earlier cannot overwrite what is known now.
  #generation = 0;
  // The process whose output the log buffer shows.
  #logSource: OwnedChild | null = null;
  #probeReason: string | null = null;
  #failure: string | null = null;
  #notice: string | null = null;
  #logs = new LogBuffer();
  #disposed = false;

  constructor(options: ControllerOptions) {
    this.#command = options.command;
    this.#commandArgs = options.commandArgs ?? [];
    this.#env = options.env ?? process.env;
    this.#probeAddress = options.probe ?? probeAddress;
    this.#probeTimeoutMs = options.probeTimeoutMs ?? 2000;
    this.#startupTimeoutMs = options.startupTimeoutMs ?? 20000;
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 5000;
    this.#pollIntervalMs = options.pollIntervalMs ?? 250;
    this.#restartsAutomatically =
      options.restartsAutomatically ?? (() => false);
    this.#beforeStart = options.beforeStart;
    this.#onChange = options.onChange ?? (() => {});
  }

  snapshot(): ServerSnapshot {
    const child = this.#child;
    const state = this.#visibleState();
    const idle = this.#operation === null;
    const external = state.status === "running" && state.owner === "external";
    const pluginRunning =
      state.status === "running" && state.owner === "plugin";
    return {
      state,
      message: this.#messageFor(state),
      canStart:
        idle &&
        child === null &&
        (state.status === "stopped" || state.status === "startFailed"),
      canStop:
        idle &&
        child !== null &&
        (pluginRunning || state.status === "unhealthy"),
      addressLocked: child !== null || !idle,
      runLogLevel: child?.logLevel ?? null,
      logsAvailable: !external,
      logs: external ? [] : this.#logs.entries(),
    };
  }

  /** Checks the address: the running child's, or the given one otherwise. */
  async refresh(address: Address): Promise<ServerSnapshot> {
    if (this.#disposed || this.#operation !== null) return this.snapshot();
    const target = this.#child?.address ?? address;
    const key = addressKey(target);
    if (key !== this.#checkedAddress) {
      this.#checkedAddress = key;
      this.#failure = null;
      this.#notice = null;
      this.#setState({ status: "checking" });
    }
    const generation = this.#generation;
    const result = await this.#probe(target);
    if (
      this.#disposed ||
      this.#operation !== null ||
      generation !== this.#generation ||
      key !== this.#checkedAddress
    ) {
      return this.snapshot();
    }
    this.#apply(result);
    return this.snapshot();
  }

  /** Starts bili at the saved address unless something already answers. */
  async start(
    settings: Settings,
    options: StartOptions = {},
  ): Promise<ServerSnapshot> {
    if (this.#disposed || this.#operation !== null || this.#child !== null) {
      return this.snapshot();
    }
    const address: Address = { host: settings.host, port: settings.port };
    this.#operation = "starting";
    this.#newGeneration();
    this.#checkedAddress = addressKey(address);
    this.#failure = null;
    this.#notice = null;
    this.#changed();

    try {
      await this.#launch(address, settings.logLevel, options);
    } finally {
      this.#operation = null;
      this.#changed();
    }

    // The child exited during startup: find out what holds the port now.
    if (this.#child === null && this.#state.status === "startFailed") {
      return this.refresh(address);
    }
    return this.snapshot();
  }

  /** Stops the plugin-owned process; never touches anything else. */
  async stop(): Promise<ServerSnapshot> {
    const child = this.#child;
    if (this.#disposed || this.#operation !== null || child === null) {
      return this.snapshot();
    }
    this.#operation = "stopping";
    this.#newGeneration();
    this.#notice = null;
    this.#changed();
    try {
      await this.#terminate(child, this.#stopTimeoutMs);
    } finally {
      this.#operation = null;
    }
    this.#setState({ status: "checking" });
    return this.refresh(child.address);
  }

  /** Stops the plugin-owned process for good; used when the plugin unloads. */
  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const child = this.#child;
    if (child !== null) await this.#terminate(child, DISPOSE_STOP_TIMEOUT_MS);
    this.#logs.clear();
  }

  async #launch(
    address: Address,
    logLevel: LogLevel,
    options: StartOptions,
  ): Promise<void> {
    const before = await this.#probe(address);
    if (this.#disposed) return;
    if (before.kind !== "free") {
      this.#apply(before);
      return;
    }

    this.#beforeStart?.();
    const child = this.#spawn(address, logLevel, options);
    if (child === null) return;
    const outcome = await this.#waitUntilHealthy(child);
    if (outcome === "timeout") {
      this.#notice = `bili did not pass the health check within ${formatSeconds(this.#startupTimeoutMs)}. Stop it and check the logs.`;
      this.#setState({ status: "unhealthy" });
    } else if (outcome !== "exited") {
      this.#setState({
        status: "running",
        owner: "plugin",
        instanceId: outcome.instanceId,
      });
    }
  }

  #visibleState(): ServerState {
    if (this.#operation === "starting") return { status: "starting" };
    if (this.#operation === "stopping") return { status: "stopping" };
    return this.#state;
  }

  #messageFor(state: ServerState): string | null {
    switch (state.status) {
      case "startFailed":
        return this.#failure;
      case "portInUse":
        return this.#probeReason;
      case "unhealthy":
        return (
          this.#notice ??
          this.#probeReason ??
          "bili is running but does not pass the health check."
        );
      default:
        return this.#notice;
    }
  }

  #apply(result: ProbeResult): void {
    const child = this.#child;
    if (child !== null) {
      // A child that missed the startup deadline may still come up healthy;
      // the port was free when it started, so its first instanceId is its own.
      if (result.kind === "healthy" && child.instanceId === null) {
        child.instanceId = result.instanceId;
        this.#notice = null;
      }
      const owned =
        result.kind === "healthy" && result.instanceId === child.instanceId;
      this.#probeReason =
        result.kind === "healthy" && !owned
          ? "A different bili instance answers on this address."
          : null;
      this.#setState(
        owned
          ? {
              status: "running",
              owner: "plugin",
              instanceId: result.instanceId,
            }
          : { status: "unhealthy" },
      );
      return;
    }

    this.#probeReason = result.kind === "occupied" ? result.reason : null;
    if (result.kind === "healthy") {
      this.#failure = null;
      this.#notice = null;
      this.#setState({
        status: "running",
        owner: "external",
        instanceId: result.instanceId,
      });
    } else if (result.kind === "occupied") {
      this.#failure = null;
      this.#setState({ status: "portInUse" });
    } else {
      this.#setState({
        status: this.#failure === null ? "stopped" : "startFailed",
      });
    }
  }

  #spawn(
    address: Address,
    logLevel: LogLevel,
    { reason, quiet = false }: StartOptions,
  ): OwnedChild | null {
    if (reason === undefined) this.#logs.clear();
    const event = (text: string) => {
      if (!quiet) this.#event(text);
    };
    if (reason !== undefined) event(`Starting automatically: ${reason}`);
    const biliArgs = [
      "start",
      "--host",
      address.host,
      "--port",
      String(address.port),
    ];
    if (logLevel === "debug") biliArgs.push("--debug");
    const env = { ...this.#env };
    if (logLevel === "info") env.ACP_DEBUG = "0";
    event(`Starting: ${[this.#command, ...biliArgs].join(" ")}`);

    let proc: ChildProcess;
    try {
      proc = spawn(this.#command, [...this.#commandArgs, ...biliArgs], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      event(`Could not run ${this.#command}: ${message}`);
      this.#failure = `Could not run ${this.#command}: ${message}`;
      this.#state = { status: "startFailed" };
      return null;
    }

    let markExited = () => {};
    const exited = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    const child: OwnedChild = {
      process: proc,
      address,
      logLevel,
      quiet,
      instanceId: null,
      closed: false,
      exited,
      markExited,
    };
    this.#child = child;
    this.#logSource = child;

    const pipe = (stream: Readable | null) => {
      if (stream === null) return;
      const splitter = new LineSplitter();
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) =>
        this.#output(child, splitter.push(chunk)),
      );
      stream.on("end", () => this.#output(child, splitter.flush()));
    };
    pipe(proc.stdout);
    pipe(proc.stderr);

    proc.once("spawn", () => event(`Process started (pid ${proc.pid}).`));
    proc.on("error", (error: NodeJS.ErrnoException) => {
      if (proc.pid === undefined) this.#onExit(child, null, null, error);
      else this.#event(`Process error: ${error.message}`);
    });
    proc.once("exit", (code, signal) => this.#onExit(child, code, signal));
    return child;
  }

  async #waitUntilHealthy(
    child: OwnedChild,
  ): Promise<{ instanceId: string } | "exited" | "timeout"> {
    const deadline = Date.now() + this.#startupTimeoutMs;
    while (!child.closed && !this.#disposed) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return "timeout";
      const result = await this.#probeAddress(
        child.address.host,
        child.address.port,
        Math.min(this.#probeTimeoutMs, remaining),
      );
      if (child.closed || this.#disposed) break;
      if (result.kind === "healthy") {
        child.instanceId = result.instanceId;
        return { instanceId: result.instanceId };
      }
      await exitsWithin(child, Math.min(this.#pollIntervalMs, remaining));
    }
    return "exited";
  }

  async #terminate(child: OwnedChild, timeoutMs: number): Promise<void> {
    if (child.closed) return;
    this.#event("Stopping bili (SIGTERM).");
    child.process.kill("SIGTERM");
    if (await exitsWithin(child, timeoutMs)) return;
    this.#event(
      `bili did not exit within ${formatSeconds(timeoutMs)}; sending SIGKILL.`,
    );
    child.process.kill("SIGKILL");
    await exitsWithin(child, KILL_WAIT_MS);
  }

  #onExit(
    child: OwnedChild,
    code: number | null,
    signal: NodeJS.Signals | null,
    error?: NodeJS.ErrnoException,
  ): void {
    if (child.closed) return;
    child.closed = true;
    if (this.#child === child) this.#child = null;
    this.#newGeneration();

    const how =
      error !== undefined
        ? `could not start (${error.message})`
        : signal !== null
          ? `exited on signal ${signal}`
          : `exited with code ${code}`;
    void closesWithin(child.process, OUTPUT_GRACE_MS).then(() => {
      if (this.#logSource === child) {
        if (!child.quiet) this.#event(`Process ${how}.`);
        this.#logSource = null;
      }
      child.markExited();
    });
    if (this.#disposed) return;

    if (this.#operation === "starting") {
      this.#failure =
        error?.code === "ENOENT"
          ? `Could not find ${this.#command}. Install bili and make sure it is on PATH.`
          : `bili ${how} during startup. See the logs below.`;
      this.#state = { status: "startFailed" };
    } else if (this.#operation === null) {
      this.#notice = this.#restartsAutomatically()
        ? `bili ${how} unexpectedly; the plugin will start it again. See the logs below.`
        : `bili ${how} unexpectedly and was not restarted. See the logs below.`;
      this.#setState({ status: "checking" });
      void this.refresh(child.address);
    }
    this.#changed();
  }

  #output(child: OwnedChild, lines: string[]): void {
    if (this.#logSource !== child) return;
    let appended = false;
    for (const line of lines) {
      if (child.logLevel === "info" && isDebugLine(line)) continue;
      this.#logs.append(line);
      appended = true;
    }
    if (appended) this.#changed();
  }

  #event(text: string): void {
    this.#logs.append(`${timestamp()} [plugin] ${text}`);
    this.#changed();
  }

  #probe(address: Address): Promise<ProbeResult> {
    const key = addressKey(address);
    let pending = this.#probes.get(key);
    if (pending === undefined) {
      const probe = this.#probeAddress(
        address.host,
        address.port,
        this.#probeTimeoutMs,
      ).finally(() => {
        if (this.#probes.get(key) === probe) this.#probes.delete(key);
      });
      pending = probe;
      this.#probes.set(key, probe);
    }
    return pending;
  }

  #newGeneration(): void {
    this.#generation += 1;
    this.#probes.clear();
  }

  #setState(state: ServerState): void {
    if (JSON.stringify(state) === JSON.stringify(this.#state)) return;
    this.#state = state;
    this.#changed();
  }

  #changed(): void {
    if (!this.#disposed) this.#onChange();
  }
}

function addressKey(address: Address): string {
  return `${address.host}:${address.port}`;
}

/** Resolves when the process has closed its output, or after `ms`. */
function closesWithin(proc: ChildProcess, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    proc.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Resolves true when the child exits within `ms`, false otherwise. */
function exitsWithin(child: OwnedChild, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void child.exited.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function timestamp(date = new Date()): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}`
  );
}
