// bb-plugin-billion-context — backend entry.
//
// Wires the bili controller to bb: settings live in bb.storage.kv and are
// validated here, the settings page talks to the RPC methods below, and every
// visible change publishes a realtime signal so open pages refetch the view.
// With automatic start on, the watch keeps a plugin-owned bili running.
// Unloading the plugin stops the bili process it started.
import { existsSync } from "node:fs";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  httpsProxyEntries,
  findExecutable,
  locateBiliCerts,
} from "./bili/httpsProxyEnv.ts";
import {
  EMPTY_CONFIG_TEXT,
  checkConfigText,
  withVisibilityMarkers,
} from "./bili/biliConfig.ts";
import {
  biliConfigPath,
  configPathFrom,
  readConfigText,
  writeConfigText,
} from "./bili/biliConfigFile.ts";
import { ContextSizer } from "./bili/contextSize.ts";
import { BiliController } from "./bili/controller.ts";
import { getJson, postJson } from "./bili/getJson.ts";
import { barFromStatus, meterFromDetail } from "./bili/meter.ts";
import { dashboardUrl, fetchOverview } from "./bili/overview.ts";
import { probeAddress } from "./bili/probe.ts";
import { BiliWatch } from "./bili/watch.ts";
import type { ControllerOptions, ServerSnapshot } from "./bili/controller.ts";
import {
  LOG_LEVELS,
  applySettingsEdit,
  claudeUpstream,
  providerEnabled,
  parseStoredSettings,
} from "./bili/settings.ts";
import type {
  Settings,
  SettingsEdit,
  SettingsErrors,
} from "./bili/settings.ts";

const logLevelSchema = z.enum(LOG_LEVELS);

/** Providers whose new models get a default context size in bili's config. */
const CONTEXT_PROVIDERS = ["codex", "claude-code", "acp-kimi-code"] as const;

const settingsSchema = z.object({
  host: z.string(),
  port: z.number(),
  logLevel: logLevelSchema,
  autoStart: z.boolean(),
  showMeter: z.boolean(),
  codexEnabled: z.boolean(),
  claudeEnabled: z.boolean(),
  kimiEnabled: z.boolean(),
  claudeEndpoint: z.string(),
  codexContextSize: z.number().nullable(),
  claudeContextSize: z.number().nullable(),
  kimiContextSize: z.number().or(z.literal("auto")).nullable(),
});

const serverStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("checking") }),
  z.object({ status: z.literal("starting") }),
  z.object({ status: z.literal("stopping") }),
  z.object({ status: z.literal("stopped") }),
  z.object({
    status: z.literal("running"),
    owner: z.enum(["plugin", "external"]),
    instanceId: z.string(),
  }),
  z.object({ status: z.literal("portInUse") }),
  z.object({ status: z.literal("unhealthy") }),
  z.object({ status: z.literal("startFailed") }),
]);

const viewSchema = z.object({
  settings: settingsSchema,
  server: z.object({
    state: serverStateSchema,
    message: z.string().nullable(),
    canStart: z.boolean(),
    canStop: z.boolean(),
    addressLocked: z.boolean(),
    runLogLevel: logLevelSchema.nullable(),
    logsAvailable: z.boolean(),
    logs: z.array(z.object({ id: z.number(), text: z.string() })),
  }),
  kimi: z.object({ routed: z.boolean(), message: z.string() }),
  claude: z.object({ routed: z.boolean(), message: z.string() }),
  codex: z.object({
    routed: z.boolean(),
    message: z.string(),
    certPath: z.string().nullable(),
  }),
});
export type View = z.infer<typeof viewSchema>;

const settingsErrorsSchema = z.object({
  host: z.string().optional(),
  port: z.string().optional(),
  logLevel: z.string().optional(),
  claudeEndpoint: z.string().optional(),
  codexContextSize: z.string().optional(),
  claudeContextSize: z.string().optional(),
  kimiContextSize: z.string().optional(),
});

const overviewSchema = z.object({
  dashboardUrl: z.string(),
  result: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      cards: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          value: z.string(),
          tone: z.enum(["good", "bad"]).nullable(),
        }),
      ),
    }),
    z.object({ ok: z.literal(false), message: z.string() }),
  ]),
});
export type Overview = z.infer<typeof overviewSchema>;

const meterBarSchema = z.object({
  at: z.number(),
  tokens: z.number(),
  fold: z.boolean(),
});
const meterSchema = z.object({
  limit: z.number(),
  requests: z.number(),
  bars: z.array(meterBarSchema),
});
const meterUpdateSchema = z.object({
  limit: z.number(),
  requests: z.number().nullable(),
  bar: meterBarSchema.nullable(),
});
const biliConfigSchema = z.object({
  path: z.string(),
  /** The file's text, or a starting text when there is no file yet. */
  text: z.string(),
  exists: z.boolean(),
  /** Why the file could not be read; `text` is then the starting text. */
  error: z.string().nullable(),
});
export type BiliConfig = z.infer<typeof biliConfigSchema>;

export type Meter = z.infer<typeof meterSchema>;
export type MeterUpdate = z.infer<typeof meterUpdateSchema>;

export const rpcContract = defineRpcContract({
  /** Current view without touching the network. */
  getState: { input: z.null(), output: viewSchema },
  /** Checks the address first; the page calls it on open and periodically. */
  refresh: { input: z.null(), output: viewSchema },
  /** Begins starting bili; progress arrives through realtime signals. */
  start: { input: z.null(), output: viewSchema },
  /** Begins stopping the plugin-owned bili; never stops anything else. */
  stop: { input: z.null(), output: viewSchema },
  /** Saves the given fields; port arrives as typed so it can be validated. */
  saveSettings: {
    input: z.object({
      host: z.string().optional(),
      port: z.string().optional(),
      logLevel: logLevelSchema.optional(),
      autoStart: z.boolean().optional(),
      showMeter: z.boolean().optional(),
      codexEnabled: z.boolean().optional(),
      claudeEnabled: z.boolean().optional(),
      kimiEnabled: z.boolean().optional(),
      claudeEndpoint: z.string().optional(),
      codexContextSize: z.string().optional(),
      claudeContextSize: z.string().optional(),
      kimiContextSize: z.string().optional(),
    }),
    output: z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), view: viewSchema }),
      z.object({
        ok: z.literal(false),
        errors: settingsErrorsSchema,
        view: viewSchema,
      }),
    ]),
  },
  /** Reads bili's overview statistics at the saved address; read-only. */
  getOverview: { input: z.null(), output: overviewSchema },
  /**
   * The thread's context meter from bili's session history; null when the
   * meter is off, the thread has no bili session, or bili does not answer.
   */
  getMeter: {
    input: z.object({ threadId: z.string() }),
    output: meterSchema.extend({ providerId: z.string() }).nullable(),
  },
  /** The limit and a new bar when bili has a reading newer than `since`. */
  getMeterUpdate: {
    input: z.object({ threadId: z.string(), since: z.number().nullable() }),
    output: meterUpdateSchema.nullable(),
  },
  /** Providers with a default context size that are connected in bb. */
  getContextProviders: {
    input: z.null(),
    output: z.array(z.enum(CONTEXT_PROVIDERS)),
  },
  /** bili's config file as text, for the editor. */
  getBiliConfig: { input: z.null(), output: biliConfigSchema },
  /** The editor replaces the file. The switch edits the latest file in place. */
  saveBiliConfig: {
    input: z.union([
      z.object({
        text: z.string(),
        path: z.string().optional(),
        previous: z.string().optional(),
      }),
      z.object({ visibilityMarkers: z.boolean(), path: z.string() }),
    ]),
    output: z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), reloaded: z.boolean() }),
      z.object({ ok: z.literal(false), message: z.string() }),
    ]),
  },
});

/** Realtime channel the settings page listens on; carries no payload. */
export const CHANGED_CHANNEL = "billion-context-changed";
/** Meters reload when their provider ID appears in this channel’s payload. */
export const METER_CHANNEL = "billion-context-meter";
/** Realtime channel the config editor listens on after the config changes. */
export const CONFIG_CHANNEL = "billion-context-config";

const SETTINGS_KEY = "settings";
const PUBLISH_INTERVAL_MS = 100;
const ADDRESS_LOCKED = "Stop the server before changing the address.";
const OVERVIEW_TIMEOUT_MS = 5000;
const METER_HISTORY_TIMEOUT_MS = 5000;
const METER_UPDATE_TIMEOUT_MS = 2000;
const BILI_CONFIG_TIMEOUT_MS = 5000;
const BILI_CONFIG_PATH_TIMEOUT_MS = 2000;

const CONTEXT_USAGE_EVENT = "thread/contextWindowUsage/updated";

type Provider = (typeof CONTEXT_PROVIDERS)[number];
const PROVIDER_NAMES = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "acp-kimi-code": "Kimi Code",
};
const PROVIDER_PROBE_TIMEOUT_MS = 1000;

export type PluginOptions = Pick<ControllerOptions, "command" | "commandArgs"> &
  Partial<
    Omit<
      ControllerOptions,
      "command" | "commandArgs" | "onChange" | "beforeStart"
    >
  > & {
    /** bili whose certificates Codex and Kimi get; defaults to `command` on PATH. */
    biliExecutable?: string;
    /** How often automatic start checks the address; 10 s by default. */
    watchIntervalMs?: number;
  };

/** Builds the plugin factory; tests pass a fake bili executable. */
export function createPlugin(options: PluginOptions) {
  return async function plugin(bb: BbPluginApi) {
    let settings = parseStoredSettings(await bb.storage.kv.get(SETTINGS_KEY));
    const publish = throttle(
      () => bb.realtime.publish(CHANGED_CHANNEL, null),
      PUBLISH_INTERVAL_MS,
    );
    const env = options.env ?? process.env;
    const computedConfigPath = biliConfigPath(env);
    const configChanged = () => void bb.realtime.publish(CONFIG_CHANNEL, null);
    const probe = options.probe ?? probeAddress;

    // bili is looked up once, at load: the server starts from this path and
    // the certificates come from the same install. A reinstall takes effect
    // when the plugin reloads.
    const resolvedCommand = findExecutable(options.command, env);
    const biliExecutable = options.biliExecutable ?? resolvedCommand;
    const certs =
      biliExecutable === null ? null : locateBiliCerts(biliExecutable, env);

    const controller: BiliController = new BiliController({
      ...options,
      // Plain `bili start` does not discover Kimi’s managed OAuth endpoints.
      // Set these only on our child, retaining any extra domains from the user.
      env: {
        ...env,
        BILI_MITM_DOMAINS: [
          env.BILI_MITM_DOMAINS,
          "api.kimi.com",
          "api.kimi.ai",
        ]
          .filter(Boolean)
          .join(","),
      },
      command: resolvedCommand ?? options.command,
      restartsAutomatically: (): boolean => watch.active,
      onChange: publish.run,
      beforeStart: () => {
        if (resolvedCommand === null) return;
        try {
          const edit = withVisibilityMarkers(
            readConfigText(computedConfigPath) ?? EMPTY_CONFIG_TEXT,
          );
          if (!edit.ok) {
            bb.log.warn(`Not updating ${computedConfigPath}: ${edit.message}`);
          } else if (edit.changed) {
            writeConfigText(computedConfigPath, edit.text);
            configChanged();
          }
        } catch (error) {
          bb.log.warn(
            `Could not update ${computedConfigPath}: ${String(error)}`,
          );
        }
      },
    });
    const watch = new BiliWatch({
      controller,
      settings: () => settings,
      intervalMs: options.watchIntervalMs,
    });

    function routeFor(
      provider: Provider,
      healthy: boolean,
      snapshot: Settings,
    ) {
      if (!providerEnabled(snapshot, provider))
        return { routed: false as const, reason: "disabled in settings" };
      const upstream =
        provider === "claude-code" ? claudeUpstream(snapshot) : null;
      if (provider === "claude-code" && !upstream)
        return {
          routed: false as const,
          reason: "correct or clear the Claude Code endpoint",
        };
      if (!healthy)
        return { routed: false as const, reason: "bili is not running" };
      const origin = proxyOrigin(snapshot.host, snapshot.port);
      if (provider === "claude-code") {
        const reason = `billion-context proxy at ${origin}`;
        return {
          routed: true as const,
          origin,
          entries: [
            {
              name: "ANTHROPIC_BASE_URL",
              value: `${origin}/bili/${upstream}`,
              reason,
              recordValue: false,
            },
            {
              name: "DISABLE_AUTO_COMPACT",
              value: "1",
              reason,
              recordValue: true,
            },
          ],
        };
      }
      // bili can create the certificate after plugin load.
      if (certs === null)
        return { routed: false as const, reason: "bili is not on PATH" };
      if (!existsSync(certs.combinedCa))
        return {
          routed: false as const,
          reason: `no certificate at ${certs.combinedCa}`,
        };
      return {
        routed: true as const,
        origin,
        entries: httpsProxyEntries(provider, origin, certs),
      };
    }

    const localHostId = memoizeUntilSuccess(async () => {
      const config = await bb.sdk.system.config();
      return config.primaryHostId;
    });

    /**
     * Asks the address itself, so an externally started bili counts too.
     * Null for another machine: bili runs only on the bb server's own one.
     */
    const localRoute = async (provider: Provider, hostId: string) => {
      const snapshot = settings;
      if (!providerEnabled(snapshot, provider)) return null;
      const local = await localHostId().catch(() => null);
      if (local === null || local !== hostId) return null;
      const result = await probe(
        snapshot.host,
        snapshot.port,
        options.probeTimeoutMs ?? PROVIDER_PROBE_TIMEOUT_MS,
      );
      return routeFor(provider, result.kind === "healthy", snapshot);
    };

    const view = (server: ServerSnapshot = controller.snapshot()): View => {
      const status = (provider: Provider) => {
        const route = routeFor(
          provider,
          server.state.status === "running",
          settings,
        );
        const name = PROVIDER_NAMES[provider];
        return {
          routed: route.routed,
          message: route.routed
            ? `New local ${name} processes use bili at ${route.origin}.`
            : `${name} uses its own settings and endpoint because bili routing is unavailable (${route.reason}).`,
        };
      };
      return {
        settings,
        server,
        codex: { ...status("codex"), certPath: certs?.combinedCa ?? null },
        claude: status("claude-code"),
        kimi: status("acp-kimi-code"),
      };
    };

    // Saves run one at a time against the latest settings. The new value is
    // in effect before it is written, so a Start in between uses it.
    let saving: Promise<void> = Promise.resolve();
    /** The bili session of a bb thread, from its latest context usage event. */
    async function biliSession(threadId: string) {
      try {
        const [row] = await bb.sdk.threads.events.list({
          threadId,
          types: [CONTEXT_USAGE_EVENT],
          order: "desc",
          limit: 1,
        });
        if (row?.type !== CONTEXT_USAGE_EVENT || !row.data.providerThreadId)
          return null;
        const window = row.data.contextWindowUsage?.modelContextWindow;
        return {
          id: row.data.providerThreadId,
          modelWindow:
            typeof window === "number" &&
            Number.isSafeInteger(window) &&
            window > 0
              ? window
              : null,
        };
      } catch {
        return null;
      }
    }

    function meterEnabled(config: Settings, provider: string) {
      return config.showMeter && providerEnabled(config, provider);
    }

    async function meterSession(threadId: string) {
      if (!settings.showMeter) return null;
      const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
      if (!thread || !meterEnabled(settings, thread.providerId)) return null;
      const session = await biliSession(threadId);
      return session
        ? { session: session.id, providerId: thread.providerId }
        : null;
    }

    /**
     * The file bili reads: what a running bili reports, so a bili started
     * with --config or another environment is followed; else bili's own
     * rules applied to this environment.
     */
    const configPath = async (): Promise<string> =>
      configPathFrom(
        await getJson(
          settings.host,
          settings.port,
          "/__bili/config",
          BILI_CONFIG_PATH_TIMEOUT_MS,
        ),
      ) ?? computedConfigPath;
    const reloadBiliConfig = () =>
      postJson(
        settings.host,
        settings.port,
        "/__bili/config/reload",
        BILI_CONFIG_TIMEOUT_MS,
      );
    const sizer = new ContextSizer({
      claudeEndpoint: () => claudeUpstream(settings),
      defaultSize: (providerId) => {
        if (!providerEnabled(settings, providerId)) return null;
        const thousands =
          providerId === "codex"
            ? settings.codexContextSize
            : providerId === "acp-kimi-code"
              ? settings.kimiContextSize
              : settings.claudeContextSize;
        return typeof thousands === "number" ? thousands * 1000 : thousands;
      },
      session: biliSession,
      changed: configChanged,
      sessions: () =>
        getJson(
          settings.host,
          settings.port,
          "/__bili/sessions",
          BILI_CONFIG_TIMEOUT_MS,
        ),
      reload: reloadBiliConfig,
      configPath,
      log: (level, message) => bb.log[level](message),
    });

    async function save(edit: SettingsEdit) {
      const result = applySettingsEdit(settings, edit);
      if (!result.ok)
        return { ok: false as const, errors: result.errors, view: view() };

      const previous = settings;
      const next = result.settings;
      const addressChanged =
        next.host !== previous.host || next.port !== previous.port;
      if (addressChanged && controller.snapshot().addressLocked) {
        const errors: SettingsErrors = {};
        if (next.host !== previous.host) errors.host = ADDRESS_LOCKED;
        if (next.port !== previous.port) errors.port = ADDRESS_LOCKED;
        return { ok: false as const, errors, view: view() };
      }

      settings = next;
      try {
        await bb.storage.kv.set(SETTINGS_KEY, next);
      } catch (error) {
        settings = previous;
        throw error;
      }
      publish.run();
      const changed = CONTEXT_PROVIDERS.filter(
        (id) => meterEnabled(previous, id) !== meterEnabled(next, id),
      );
      if (changed.length) bb.realtime.publish(METER_CHANNEL, changed);
      const turnedOn = next.autoStart && !previous.autoStart;
      if (turnedOn || addressChanged) {
        // The watch starts bili at a free address; otherwise just check it.
        void (watch.active ? watch.check() : controller.refresh(settings));
      }
      return { ok: true as const, view: view() };
    }

    bb.rpc.register(rpcContract, {
      getState: () => view(),
      refresh: async () => view(await controller.refresh(settings)),
      start: () => {
        watch.resume();
        void controller.start(settings);
        return view();
      },
      stop: () => {
        // A stopped server stays stopped until Start or a plugin reload.
        watch.pause();
        void controller.stop();
        return view();
      },
      getOverview: async () => {
        const { host, port } = settings;
        return {
          dashboardUrl: dashboardUrl(host, port),
          result: await fetchOverview(host, port, OVERVIEW_TIMEOUT_MS),
        };
      },
      getMeter: async ({ threadId }) => {
        const target = await meterSession(threadId);
        if (!target) return null;
        const { session, providerId } = target;
        const { host, port } = settings;
        const meter = meterFromDetail(
          await getJson(
            host,
            port,
            `/__bili/sessions/${encodeURIComponent(session)}/detail`,
            METER_HISTORY_TIMEOUT_MS,
          ),
        );
        return meter && meterEnabled(settings, providerId)
          ? { ...meter, providerId }
          : null;
      },
      getMeterUpdate: async ({ threadId, since }) => {
        const target = await meterSession(threadId);
        if (!target) return null;
        const { session, providerId } = target;
        const { host, port } = settings;
        const update = barFromStatus(
          await getJson(
            host,
            port,
            `/__bili/plugin/status?conversationId=${encodeURIComponent(session)}`,
            METER_UPDATE_TIMEOUT_MS,
          ),
          since,
        );
        return meterEnabled(settings, providerId) ? update : null;
      },
      getContextProviders: async () => {
        try {
          const providers = await bb.sdk.providers.list();
          return CONTEXT_PROVIDERS.filter((id) =>
            providers.some(
              (provider) => provider.id === id && provider.available,
            ),
          );
        } catch {
          return [];
        }
      },
      getBiliConfig: async () => {
        const file = await configPath();
        try {
          const text = readConfigText(file);
          return {
            path: file,
            text: text ?? EMPTY_CONFIG_TEXT,
            exists: text !== null,
            error: null,
          };
        } catch (error) {
          return {
            path: file,
            text: EMPTY_CONFIG_TEXT,
            exists: false,
            error: String(error),
          };
        }
      },
      saveBiliConfig: async (input) => {
        const file = await configPath();
        const conflict = {
          ok: false as const,
          message:
            "The bili config changed. Review the latest file and try again.",
        };
        if (input.path !== undefined && input.path !== file) return conflict;
        try {
          if ("visibilityMarkers" in input) {
            const edit = withVisibilityMarkers(
              readConfigText(file) ?? EMPTY_CONFIG_TEXT,
              input.visibilityMarkers,
            );
            if (!edit.ok) return edit;
            if (edit.changed) writeConfigText(file, edit.text);
          } else {
            const check = checkConfigText(input.text);
            if (!check.ok)
              return { ok: false as const, message: check.message };
            if (
              input.previous !== undefined &&
              input.previous !== (readConfigText(file) ?? EMPTY_CONFIG_TEXT)
            )
              return conflict;
            writeConfigText(file, input.text);
          }
        } catch (error) {
          return { ok: false as const, message: String(error) };
        }
        configChanged();
        bb.log.info(`Saved ${file}`);
        return {
          ok: true as const,
          reloaded: (await reloadBiliConfig()) !== null,
        };
      },
      saveSettings: (edit) => {
        const result = saving.then(() => save(edit));
        saving = result.then(
          () => {},
          () => {},
        );
        return result;
      },
    });

    for (const provider of CONTEXT_PROVIDERS) {
      bb.providers.experimental_contributeEnv(provider, async ({ hostId }) => {
        const route = await localRoute(provider, hostId);
        return route?.routed ? route.entries : [];
      });
      bb.providers.experimental_contributeEnvHealth(
        provider,
        async ({ hostId }) => {
          const route = await localRoute(provider, hostId);
          if (route === null) return null;
          return {
            label: "billion-context",
            statusMessage: route.routed
              ? `${PROVIDER_NAMES[provider]} → bili at ${route.origin}`
              : `Not routed through bili: ${route.reason}. Using the client's own settings and endpoint.`,
          };
        },
      );
    }

    bb.events.on("thread.idle", ({ thread }) =>
      sizer.onIdle(thread.id, thread.providerId),
    );

    bb.onDispose(async () => {
      watch.dispose();
      publish.cancel();
      await controller.dispose();
    });

    bb.log.info(
      `loaded; address ${describe(settings)}; automatic start ${settings.autoStart ? "on" : "off"}`,
    );
    watch.run();
  };
}

export default createPlugin({ command: "bili" });

/** Calls `fn` once and reuses its result; a failure is retried next call. */
function memoizeUntilSuccess<T>(fn: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return () => {
    cached ??= fn().catch((error: unknown) => {
      cached = null;
      throw error;
    });
    return cached;
  };
}

function proxyOrigin(host: string, port: number): string {
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

function describe(settings: Settings): string {
  return `${settings.host}:${settings.port}`;
}

/** Runs `fn` at most once per `ms`, always ending with a trailing call. */
function throttle(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  const run = () => {
    if (timer !== null) {
      pending = true;
      return;
    }
    fn();
    timer = setTimeout(() => {
      timer = null;
      if (pending) {
        pending = false;
        run();
      }
    }, ms);
  };
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = false;
  };
  return { run, cancel };
}
