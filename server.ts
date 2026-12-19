// bb-plugin-billion-context — backend entry.
//
// Wires the bili controller to bb: settings live in bb.storage.kv and are
// validated here, the settings page talks to the RPC methods below, and every
// visible change publishes a realtime signal so open pages refetch the view.
// Unloading the plugin stops the bili process it started.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { BiliController } from "./bili/controller.ts";
import { dashboardUrl, fetchOverview } from "./bili/overview.ts";
import type { ControllerOptions, ServerSnapshot } from "./bili/controller.ts";
import {
  LOG_LEVELS,
  applySettingsEdit,
  parseStoredSettings,
} from "./bili/settings.ts";
import type {
  Settings,
  SettingsEdit,
  SettingsErrors,
} from "./bili/settings.ts";

const logLevelSchema = z.enum(LOG_LEVELS);

const settingsSchema = z.object({
  host: z.string(),
  port: z.number(),
  logLevel: logLevelSchema,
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
});
export type View = z.infer<typeof viewSchema>;

const settingsErrorsSchema = z.object({
  host: z.string().optional(),
  port: z.string().optional(),
  logLevel: z.string().optional(),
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
});

/** Realtime channel the settings page listens on; carries no payload. */
export const CHANGED_CHANNEL = "billion-context-changed";

const SETTINGS_KEY = "settings";
const PUBLISH_INTERVAL_MS = 100;
const ADDRESS_LOCKED = "Stop the server before changing the address.";
const OVERVIEW_TIMEOUT_MS = 5000;

export type PluginOptions = Pick<ControllerOptions, "command" | "commandArgs"> &
  Partial<Omit<ControllerOptions, "command" | "commandArgs" | "onChange">>;

/** Builds the plugin factory; tests pass a fake bili executable. */
export function createPlugin(options: PluginOptions) {
  return async function plugin(bb: BbPluginApi) {
    let settings = parseStoredSettings(await bb.storage.kv.get(SETTINGS_KEY));
    const publish = throttle(
      () => bb.realtime.publish(CHANGED_CHANNEL, null),
      PUBLISH_INTERVAL_MS,
    );
    const controller = new BiliController({
      ...options,
      onChange: publish.run,
    });

    const view = (server: ServerSnapshot = controller.snapshot()): View => ({
      settings,
      server,
    });

    // Saves run one at a time against the latest settings. The new value is
    // in effect before it is written, so a Start in between uses it.
    let saving: Promise<void> = Promise.resolve();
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
      if (addressChanged) void controller.refresh(settings);
      return { ok: true as const, view: view() };
    }

    bb.rpc.register(rpcContract, {
      getState: () => view(),
      refresh: async () => view(await controller.refresh(settings)),
      start: () => {
        void controller.start(settings);
        return view();
      },
      stop: () => {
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
      saveSettings: (edit) => {
        const result = saving.then(() => save(edit));
        saving = result.then(
          () => {},
          () => {},
        );
        return result;
      },
    });

    bb.onDispose(async () => {
      publish.cancel();
      await controller.dispose();
    });

    bb.log.info(`loaded; address ${describe(settings)}`);
  };
}

export default createPlugin({ command: "bili" });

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
