// bb-plugin-billion-context — settings page.
//
// One settings section on the plugin's page in Settings → Installed plugins:
// server status with Start and Stop, the address and logging level, and the
// live output of the bili process the plugin started, the automatic start and
// meter switches, default context sizes for new models, and an editor for
// bili's config file. All decisions live in
// server.ts; this page renders the view it returns and refetches it on every
// realtime signal and periodically while the page is visible.
//
// A sidebar-footer disclosure shows the bili dashboard's overview cards,
// already formatted by the server, and refreshes them while it is open.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  UrlLink,
  definePluginApp,
  useBbNavigate,
  useComposer,
  useRealtime,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import type { ExperimentalSidebarFooterDisclosureProps } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SETTINGS_INLINE_SELECT_CLASS,
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import { cn } from "@/lib/utils";
import {
  ANTHROPIC_URL,
  checkConfigText,
  insertExample,
  isEmptyConfig,
  visibilityMarkers,
} from "./bili/biliConfig.ts";
import { extendMeter, formatLimit, missedRequests } from "./bili/meter.ts";
import { OVERVIEW_CARDS } from "./bili/overview-cards.ts";
import type { SettingsEdit } from "./bili/settings.ts";
import type { BiliConfig, Meter, Overview, View, rpcContract } from "./server";

/** Matches CHANGED_CHANNEL in server.ts. */
const CHANGED_CHANNEL = "billion-context-changed";
/** Matches METER_CHANNEL in server.ts. */
const METER_CHANNEL = "billion-context-meter";
/** Same name as CONFIG_CHANNEL in server.ts: the config changed. */
const CONFIG_CHANNEL = "billion-context-config";
/** Thread events after which bili may have a new context reading. */
const METER_EVENTS: readonly string[] = [
  "thread/contextWindowUsage/updated",
  "thread/context/cleared",
  "thread/compacted",
];
const POLL_INTERVAL_MS = 3000;
const OVERVIEW_POLL_INTERVAL_MS = 30_000;
const PLUGIN_NAME = "Billion Context";

type ServerState = View["server"]["state"];
type LogLevel = View["settings"]["logLevel"];
type FieldErrors = {
  host?: string;
  port?: string;
  logLevel?: string;
  claudeEndpoint?: string;
  codexContextSize?: string;
  claudeContextSize?: string;
  kimiContextSize?: string;
};

type ContextProvider = "codex" | "claude-code" | "acp-kimi-code";

const PROVIDER_ROWS: {
  provider: ContextProvider;
  enabled: "codexEnabled" | "claudeEnabled" | "kimiEnabled";
  title: string;
  field: "codexContextSize" | "claudeContextSize" | "kimiContextSize";
}[] = [
  {
    provider: "codex",
    enabled: "codexEnabled",
    title: "Codex",
    field: "codexContextSize",
  },
  {
    provider: "claude-code",
    enabled: "claudeEnabled",
    title: "Claude Code",
    field: "claudeContextSize",
  },
  {
    provider: "acp-kimi-code",
    enabled: "kimiEnabled",
    title: "Kimi Code",
    field: "kimiContextSize",
  },
];

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "billion-context-server",
    title: `${PLUGIN_NAME} server`,
    description:
      "Run a local billion-context proxy and see whether it is healthy.",
    component: BiliSettings,
  });
  app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "overview",
    label: PLUGIN_NAME,
    icon: "billion-context/infinity",
    component: OverviewPanel,
  });
  app.composer.customize({
    id: "context-meter",
    scopes: ["thread"],
    banners: [{ id: "context-meter", chrome: "bare", component: ContextMeter }],
  });
});

function BiliSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const [view, setView] = useState<View | null>(null);
  const { markers, editor } = useBiliConfig(view);
  const [callError, setCallError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [contextProviders, setContextProviders] = useState<ContextProvider[]>(
    [],
  );
  const latestRequest = useRef(0);

  useEffect(() => {
    let latest = 0;
    const loadProviders = () => {
      const id = ++latest;
      rpc.call("getContextProviders", null).then(
        (providers) => {
          if (id === latest) setContextProviders(providers);
        },
        () => {},
      );
    };
    loadProviders();
    window.addEventListener("focus", loadProviders);
    return () => {
      latest++;
      window.removeEventListener("focus", loadProviders);
    };
  }, [rpc]);
  const appliedRequest = useRef(0);

  // Responses can arrive out of order; only the newest request may win.
  const apply = useCallback(async (request: () => Promise<View>) => {
    const id = ++latestRequest.current;
    try {
      const next = await request();
      if (id > appliedRequest.current) {
        appliedRequest.current = id;
        setView(next);
      }
      setCallError(null);
    } catch (error) {
      setCallError(errorMessage(error));
    }
  }, []);

  const getState = useCallback(
    () => apply(() => rpc.call("getState", null)),
    [apply, rpc],
  );
  const refresh = useCallback(
    () => apply(() => rpc.call("refresh", null)),
    [apply, rpc],
  );

  useRealtime(CHANGED_CHANNEL, () => void getState());

  useEffect(() => {
    // refresh() sets state only after the RPC resolves, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = setInterval(refreshIfVisible, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [refresh]);

  const act = async (method: "start" | "stop") => {
    // Starting locks the address, so rejected address drafts are dropped.
    if (method === "start")
      setErrors((previous) => ({
        ...previous,
        host: undefined,
        port: undefined,
      }));
    setBusy(true);
    try {
      await apply(() => rpc.call(method, null));
    } finally {
      setBusy(false);
    }
  };

  const save = async (edit: SettingsEdit): Promise<boolean> => {
    // Only text and select fields can have validation errors.
    const fields = Object.keys(edit).filter(
      (field): field is keyof FieldErrors =>
        typeof edit[field as keyof SettingsEdit] === "string",
    );
    let saved = false;
    await apply(async () => {
      const result = await rpc.call("saveSettings", edit);
      saved = result.ok;
      setErrors((current) => {
        const next = { ...current };
        if (result.ok) {
          for (const row of PROVIDER_ROWS) {
            if (edit[row.enabled] === false) delete next[row.field];
          }
          if (edit.claudeEnabled === false) delete next.claudeEndpoint;
        }
        for (const field of fields) {
          if (result.ok) delete next[field];
          else next[field] = result.errors[field];
        }
        return next;
      });
      return result.view;
    });
    return saved;
  };

  if (view === null) {
    return callError === null ? (
      <SettingsListMessage>Loading…</SettingsListMessage>
    ) : (
      <SettingsListMessage tone="error">{callError}</SettingsListMessage>
    );
  }

  const { settings, server, codex } = view;
  const status = describeState(server.state);
  const levelPending =
    server.runLogLevel !== null && server.runLogLevel !== settings.logLevel;

  return (
    <div className="space-y-6">
      <SettingsList title="Status">
        <SettingsListItem
          leading={<StatusLight tone={status.tone} />}
          title={<span aria-live="polite">{status.label}</span>}
          description={server.message ?? formatAddress(settings)}
          control={
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={busy || !server.canStart}
                onClick={() => void act("start")}
              >
                Start
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !server.canStop}
                onClick={() => void act("stop")}
              >
                Stop
              </Button>
            </div>
          }
        />
        {callError === null ? null : (
          <SettingsListMessage tone="error">{callError}</SettingsListMessage>
        )}
      </SettingsList>

      <SettingsList
        title="Settings"
        description={
          server.addressLocked
            ? "Stop the server to change the address."
            : undefined
        }
      >
        <SettingsListItem
          title="Host"
          description="Local address bili listens on, without a scheme, port, or path."
          error={errors.host}
          control={
            <TextField
              key={String(server.addressLocked)}
              label="Host"
              saved={settings.host}
              disabled={server.addressLocked}
              invalid={errors.host !== undefined}
              onCommit={(host) => save({ host })}
              className="w-40"
            />
          }
        />
        <SettingsListItem
          title="Port"
          description="Whole number from 1 to 65535."
          error={errors.port}
          control={
            <TextField
              key={String(server.addressLocked)}
              label="Port"
              saved={String(settings.port)}
              disabled={server.addressLocked}
              invalid={errors.port !== undefined}
              inputMode="numeric"
              onCommit={(port) => save({ port })}
              className="w-24"
            />
          }
        />
        <SettingsListItem
          title="Logging level"
          description={
            levelPending
              ? "Applies on next start."
              : "Debug adds bili's debug lines to the logs."
          }
          error={errors.logLevel}
          control={
            <Select
              value={settings.logLevel}
              onValueChange={(value) =>
                void save({ logLevel: value as LogLevel })
              }
            >
              <SelectTrigger
                aria-label="Logging level"
                className={SETTINGS_INLINE_SELECT_CLASS}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="info">Info</SelectItem>
                <SelectItem value="debug">Debug</SelectItem>
              </SelectContent>
            </Select>
          }
        />
        <SettingsListItem
          title="Start automatically"
          description="Starts bili when the plugin loads and again whenever nothing runs at the address. Stop pauses this until Start."
          control={
            <Switch
              aria-label="Start automatically"
              checked={settings.autoStart}
              onCheckedChange={(autoStart: boolean) => void save({ autoStart })}
            />
          }
        />
        <SettingsListItem
          title="Show context meter"
          description="Shows the context size of each request above the composer of threads that go through bili, against bili's context limit."
          control={
            <Switch
              aria-label="Show context meter"
              checked={settings.showMeter}
              onCheckedChange={(showMeter: boolean) => void save({ showMeter })}
            />
          }
        />
        {markers}
      </SettingsList>

      {PROVIDER_ROWS.filter((row) =>
        contextProviders.includes(row.provider),
      ).map((row) => {
        const enabled = settings[row.enabled];
        const route =
          row.provider === "codex"
            ? codex
            : row.provider === "acp-kimi-code"
              ? view.kimi
              : view.claude;
        return (
          <SettingsList key={row.provider} title={row.title}>
            <SettingsListItem
              title="Use for this provider"
              control={
                <Switch
                  aria-label={`Use for this provider (${row.title})`}
                  checked={enabled}
                  onCheckedChange={(value) =>
                    void save({ [row.enabled]: value })
                  }
                />
              }
            />
            {enabled && (
              <>
                <SettingsListItem
                  title="Default context size"
                  description={
                    row.provider === "acp-kimi-code"
                      ? "Use auto for the model’s reported window, enter thousands of tokens, or leave empty to skip automatic additions."
                      : "Thousands of tokens for new models. Leave empty to skip automatic additions."
                  }
                  error={errors[row.field]}
                  control={
                    <div className="flex items-center gap-1.5">
                      <TextField
                        label={`${row.title} default context size`}
                        saved={String(settings[row.field] ?? "")}
                        disabled={false}
                        invalid={errors[row.field] !== undefined}
                        inputMode={
                          row.provider === "acp-kimi-code"
                            ? undefined
                            : "numeric"
                        }
                        onCommit={(value) => save({ [row.field]: value })}
                        className="w-16 text-right tabular-nums"
                      />
                      {settings[row.field] !== "auto" && (
                        <span className="text-xs text-subtle-foreground">
                          k
                        </span>
                      )}
                    </div>
                  }
                />
                {row.provider === "claude-code" && (
                  <SettingsListItem
                    title="Endpoint"
                    description="Leave empty for Anthropic. Use only a trusted gateway. It receives your credentials and prompts."
                    error={errors.claudeEndpoint}
                    control={
                      <TextField
                        label="Claude Code endpoint"
                        saved={settings.claudeEndpoint}
                        placeholder={ANTHROPIC_URL}
                        disabled={false}
                        invalid={errors.claudeEndpoint !== undefined}
                        onCommit={(claudeEndpoint) => save({ claudeEndpoint })}
                        className="w-full @min-[30rem]/settings-list:w-64"
                      />
                    }
                  />
                )}
                <SettingsListItem
                  leading={
                    <StatusLight tone={route.routed ? "green" : "red"} />
                  }
                  title={route.message}
                  description={
                    row.provider !== "claude-code" && codex.certPath
                      ? `Certificate: ${codex.certPath}`
                      : undefined
                  }
                />
              </>
            )}
          </SettingsList>
        );
      })}

      {editor}

      {/* Only output of a bili this plugin started; an external one has none. */}
      {server.logsAvailable && server.logs.length > 0 && (
        <SettingsList title="Logs">
          <LogPane lines={server.logs} />
        </SettingsList>
      )}
    </div>
  );
}

type SaveNote = { tone: "muted" | "error"; text: string } | null;

/** The switch and the editor share the same file and pending save. */
function useBiliConfig(view: View | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [config, setConfig] = useState<BiliConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ base: BiliConfig; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<SaveNote>(null);
  const latest = useRef<symbol | null>(null);
  const state = view?.server.state;
  const running = state?.status === "running";
  const instance = running ? state.instanceId : null;
  const host = view?.settings.host;
  const port = view?.settings.port;

  const load = useCallback(() => {
    const id = Symbol();
    latest.current = id;
    return rpc.call("getBiliConfig", null).then(
      (next) => {
        if (id !== latest.current) return;
        setConfig(next);
        setLoadError(next.error);
      },
      (error: unknown) => {
        if (id === latest.current) setLoadError(errorMessage(error));
      },
    );
  }, [rpc]);
  useRealtime(CONFIG_CHANNEL, () => void load());
  useEffect(() => {
    if (host !== undefined) void load();
    return () => {
      latest.current = null;
    };
  }, [load, host, port, instance]);

  const text = draft?.text ?? config?.text ?? "";
  const edit = (value: string) => {
    if (!config) return;
    setDraft(
      value === config.text
        ? null
        : { base: draft?.base ?? config, text: value },
    );
    setNote(null);
  };
  const save = async (enabled?: boolean) => {
    if (!config || saving) return;
    if (enabled === undefined) {
      const check = checkConfigText(text);
      if (!check.ok) {
        setNote({ tone: "error", text: `Not saved: ${check.message}` });
        return;
      }
    }
    setSaving(true);
    try {
      const base = draft?.base ?? config;
      const result = await rpc.call(
        "saveBiliConfig",
        enabled === undefined
          ? { text, path: base.path, previous: base.text }
          : { visibilityMarkers: enabled, path: config.path },
      );
      await load();
      if (!result.ok) {
        setNote({ tone: "error", text: `Not saved: ${result.message}` });
        return;
      }
      setDraft(null);
      setNote({
        tone: running && !result.reloaded ? "error" : "muted",
        text: result.reloaded
          ? "Saved. bili reloaded its config."
          : running
            ? "Saved, but bili did not confirm the config reload."
            : "Saved. bili reads it when it starts.",
      });
    } catch (error) {
      setNote({ tone: "error", text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  const value = config ? visibilityMarkers(config.text) : null;
  let markerError: string | undefined;
  if (loadError) markerError = "Could not read bili config.";
  else if (value === null && config)
    markerError = "Check compress.visibilityMarkers in bili config.";
  else if (!draft && note?.tone === "error") markerError = note.text;
  const markers = (
    <SettingsListItem
      title="Show compression markers in chat"
      description={
        draft
          ? "Save or cancel your bili config edits first."
          : "Shows ACP status and error messages. Compression still works when hidden."
      }
      error={markerError}
      control={
        <Switch
          aria-label="Show compression markers in chat"
          checked={value === undefined ? running : value === true}
          disabled={saving || !!draft || value === null || loadError !== null}
          onCheckedChange={(enabled) => void save(enabled)}
        />
      }
    />
  );
  if (config === null || loadError !== null) {
    return {
      markers,
      editor:
        loadError === null ? null : (
          <SettingsListMessage tone="error">{loadError}</SettingsListMessage>
        ),
    };
  }
  const editor = (
    <SettingsList
      title="bili config"
      description={
        <>
          Adjust a model&apos;s <code>context</code> under{" "}
          <code>providers.&lt;route&gt;.models</code>. Codex and Kimi Code use{" "}
          <code>mitm://&lt;host&gt;</code> and Claude Code uses its full
          endpoint. After an endpoint change, update existing entries here.{" "}
          <code>{config.path}</code>
          {config.exists ? "" : " (not created yet)"}.
          {/* Only for an empty file: on a filled one a click rewrites it. */}
          {isEmptyConfig(text) && (
            <>
              {" "}
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                disabled={saving}
                onClick={() => edit(insertExample(text))}
              >
                Insert example
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-2 py-2">
        <textarea
          aria-label="bili config file"
          spellCheck={false}
          value={text}
          readOnly={saving}
          onChange={(event) => edit(event.target.value)}
          rows={Math.min(24, Math.max(6, text.split("\n").length + 1))}
          className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        />
        <div className="flex items-center justify-between gap-3">
          <span
            role={note?.tone === "error" ? "alert" : "status"}
            className={cn(
              "text-xs",
              note?.tone === "error"
                ? "text-destructive-text"
                : "text-subtle-foreground",
            )}
          >
            {note?.text}
          </span>
          <div className="flex shrink-0 gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={saving || !draft}
              onClick={() => {
                setDraft(null);
                setNote(null);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={saving || !draft}
              onClick={() => void save()}
            >
              Save
            </Button>
          </div>
        </div>
      </div>
    </SettingsList>
  );
  return { markers, editor };
}

type OverviewCards = Extract<Overview["result"], { ok: true }>["cards"];

const HEADER_BUTTON_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50";

/** Placeholder cells shown until the first overview arrives. */
const LOADING_CARDS: OverviewCards = OVERVIEW_CARDS.map(({ id, title }) => ({
  id,
  title,
  value: "—",
  tone: null,
}));

/** The sidebar-footer panel with bili's overview cards. */
/** Height of the bar area; the dashed limit line is its top edge. */
const METER_HEIGHT_PX = 26;

/**
 * Context size of each request in this thread against bili's limit, like the
 * bili dashboard's Context trajectory. Loads the history once, then adds a bar
 * after each context usage event of the thread. Renders nothing when the
 * thread has no bili session or the meter is switched off.
 */
function ContextMeter() {
  const { scope } = useComposer();
  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [meter, setMeter] = useState<Meter | null>(null);
  const reloadMeter = useRef<(providers: unknown) => void>(() => {});

  useEffect(() => {
    if (threadId === null) return;
    let providerId: string | undefined;
    let shown: Meter | null = null;
    let generation = 0;
    let queue = Promise.resolve();
    // Discard pending work on a switch change, even during a history load.
    const enqueue = (history: boolean) => {
      const current = generation;
      queue = queue
        .then(async () => {
          if (current !== generation) return;
          if (!history && shown) {
            const update = await rpc.call("getMeterUpdate", {
              threadId,
              since: shown.bars.at(-1)?.at ?? null,
            });
            if (current !== generation || !update) return;
            if (!missedRequests(shown, update)) {
              shown = extendMeter(shown, update);
              setMeter(shown);
              return;
            }
          }
          const result = await rpc.call("getMeter", { threadId });
          if (current !== generation) return;
          if (result) providerId = result.providerId;
          shown = result;
          setMeter(result);
        })
        .catch(() => {});
    };
    const reload = () => {
      generation++;
      queue = Promise.resolve();
      shown = null;
      setMeter(null);
      enqueue(true);
    };
    reload();
    reloadMeter.current = (providers) => {
      if (
        providerId &&
        Array.isArray(providers) &&
        !providers.includes(providerId)
      )
        return;
      reload();
    };
    const unsubscribe = sdk.subscribe({
      event: "thread:changed",
      threadId,
      callback: (event) => {
        const types = event.metadata?.eventTypes ?? [];
        if (types.some((type) => METER_EVENTS.includes(type))) enqueue(false);
      },
    });
    return () => {
      generation++;
      reloadMeter.current = () => {};
      unsubscribe();
    };
  }, [rpc, sdk, threadId]);

  useRealtime(METER_CHANNEL, (providers) => reloadMeter.current(providers));

  if (meter === null) return null;
  const limit = formatLimit(meter.limit);
  const latest = meter.bars.at(-1);
  const label = `${latest ? formatLimit(latest.tokens) : "0"} / ${limit}`;
  const count = meter.bars.length;
  return (
    <div className="flex justify-end px-3 pt-1.5 pb-1">
      <div
        role="img"
        aria-label={`Context ${label}`}
        title={label}
        className="flex w-1/4 min-w-28 items-start gap-1.5"
      >
        <span className="text-2xs -translate-y-1/2 leading-none text-muted-foreground tabular-nums">
          {limit}
        </span>
        <div
          className="relative flex-1 overflow-hidden border-t border-dashed border-muted-foreground/60"
          style={{ height: METER_HEIGHT_PX }}
        >
          <div className="absolute inset-0 flex items-end justify-end gap-px">
            {meter.bars.map((bar, index) => (
              <div
                key={bar.at}
                className={cn(
                  "w-[3px] shrink-0 rounded-t-[1px]",
                  bar.fold ? "bg-destructive" : "bg-foreground",
                )}
                style={{
                  height: `${Math.max(2, Math.min(100, (bar.tokens / meter.limit) * 100))}%`,
                  // Newest in front, older ones fade; folds stay bright.
                  opacity: bar.fold
                    ? 0.9
                    : Math.max(0.25, 0.85 - (count - 1 - index) * 0.015),
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** True when bili counted other requests than the meter knows about. */
function OverviewPanel({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [cards, setCards] = useState<OverviewCards | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const latestRequest = useRef(0);

  // Only the newest request may update the panel.
  const load = useCallback(async () => {
    const id = ++latestRequest.current;
    setRefreshing(true);
    try {
      const next = await rpc.call("getOverview", null);
      if (id !== latestRequest.current) return;
      setOverview(next);
      setCards(next.result.ok ? next.result.cards : null);
      setRefreshFailed(false);
    } catch {
      if (id === latestRequest.current) setRefreshFailed(true);
    } finally {
      if (id === latestRequest.current) setRefreshing(false);
    }
  }, [rpc]);

  // bb mounts the panel only while it is open, so the timer stops on close.
  useEffect(() => {
    // load() sets state only after the RPC resolves, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, OVERVIEW_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const unavailable =
    overview !== null && !overview.result.ok ? overview.result.message : null;

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-sidebar-border px-1.5">
        <span className="flex-1 truncate px-1.5 text-2xs font-medium text-sidebar-foreground">
          {PLUGIN_NAME}
        </span>
        <button
          type="button"
          aria-label="Reload Billion Context overview"
          disabled={refreshing}
          className={HEADER_BUTTON_CLASS}
          onClick={() => void load()}
        >
          <Icon
            name="RotateCcw"
            aria-hidden
            className={cn("size-3.5", refreshing && "animate-spin")}
          />
        </button>
        <button
          type="button"
          aria-label="Collapse Billion Context overview"
          className={HEADER_BUTTON_CLASS}
          onClick={dismiss}
        >
          <Icon name="ChevronDown" aria-hidden className="size-4" />
        </button>
      </div>

      {unavailable !== null ? (
        <div className="space-y-1 px-3 py-3 text-2xs text-muted-foreground">
          <p>{unavailable}</p>
          <button
            type="button"
            className="font-medium text-sidebar-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            onClick={() => navigate.experimental_toSettings()}
          >
            Open settings
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1 p-1.5" aria-busy={refreshing}>
          {(cards ?? LOADING_CARDS).map((card) => (
            <div
              key={card.id}
              className="min-w-0 rounded-md border border-sidebar-border px-2 py-1"
            >
              <div className="truncate text-2xs text-muted-foreground">
                {card.title}
              </div>
              <div
                className={cn(
                  "truncate text-sm font-semibold tabular-nums text-sidebar-foreground",
                  card.tone === "good" &&
                    "text-[#1a7f37] [.dark_&]:text-[#3fb950]",
                  card.tone === "bad" &&
                    "text-[#cf222e] [.dark_&]:text-[#f85149]",
                )}
              >
                {card.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {refreshFailed && (
        <p role="status" className="px-3 pb-1 text-2xs text-destructive">
          Couldn’t refresh overview.
        </p>
      )}

      {overview !== null && (
        <div className="border-t border-sidebar-border px-3 py-1.5">
          <UrlLink
            href={overview.dashboardUrl}
            target="_blank"
            className="inline-flex items-center gap-1 text-2xs text-muted-foreground hover:text-sidebar-foreground"
          >
            Open dashboard
            <Icon name="ExternalLink" aria-hidden className="size-3" />
          </UrlLink>
        </div>
      )}
    </div>
  );
}

/** A text input that saves on blur or Enter and keeps a rejected draft. */
function TextField({
  label,
  placeholder,
  saved,
  disabled,
  invalid,
  inputMode,
  className,
  onCommit,
}: {
  label: string;
  placeholder?: string;
  saved: string;
  disabled: boolean;
  invalid: boolean;
  inputMode?: "numeric";
  className?: string;
  onCommit: (value: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = async () => {
    if (draft === null) return;
    if (draft === saved && !invalid) {
      setDraft(null);
      return;
    }
    if (await onCommit(draft)) setDraft(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") void commit();
    if (event.key === "Escape") setDraft(null);
  };

  return (
    <Input
      aria-label={label}
      placeholder={placeholder}
      aria-invalid={invalid}
      value={disabled ? saved : (draft ?? saved)}
      disabled={disabled}
      inputMode={inputMode}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={onKeyDown}
      className={cn("h-8 text-sm", className)}
    />
  );
}

function LogPane({ lines }: { lines: View["server"]["logs"] }) {
  const paneRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);

  // Keep the newest line in view unless the user scrolled up to read.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane !== null && followRef.current) pane.scrollTop = pane.scrollHeight;
  }, [lines]);

  return (
    <pre
      ref={paneRef}
      role="log"
      aria-live="off"
      aria-label="bili output"
      tabIndex={0}
      onScroll={(event) => {
        const pane = event.currentTarget;
        followRef.current =
          pane.scrollHeight - pane.scrollTop - pane.clientHeight < 8;
      }}
      className="max-h-80 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground select-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {lines.map((line) => line.text).join("\n")}
    </pre>
  );
}

type Tone = "green" | "red" | "pending";

function StatusLight({ tone }: { tone: Tone }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2.5 rounded-full",
        tone === "green" && "bg-emerald-500",
        tone === "red" && "bg-red-500",
        tone === "pending" && "animate-pulse bg-muted-foreground",
      )}
    />
  );
}

function describeState(state: ServerState): { label: string; tone: Tone } {
  switch (state.status) {
    case "checking":
      return { label: "Checking…", tone: "pending" };
    case "starting":
      return { label: "Starting…", tone: "pending" };
    case "stopping":
      return { label: "Stopping…", tone: "pending" };
    case "stopped":
      return { label: "Stopped", tone: "red" };
    case "running":
      return state.owner === "plugin"
        ? { label: "Running", tone: "green" }
        : { label: "Running (external)", tone: "green" };
    case "portInUse":
      return { label: "Port in use", tone: "red" };
    case "unhealthy":
      return { label: "Unhealthy", tone: "red" };
    case "startFailed":
      return { label: "Start failed", tone: "red" };
  }
}

function formatAddress({ host, port }: View["settings"]): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
