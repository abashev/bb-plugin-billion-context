// bb-plugin-billion-context — settings page.
//
// One settings section on the plugin's page in Settings → Installed plugins:
// server status with Start and Stop, the address and logging level, and the
// live output of the bili process the plugin started. All decisions live in
// server.ts; this page renders the view it returns and refetches it on every
// realtime signal and periodically while the page is visible.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import type { View, rpcContract } from "./server";

/** Matches CHANGED_CHANNEL in server.ts. */
const CHANGED_CHANNEL = "billion-context-changed";
const POLL_INTERVAL_MS = 3000;

type ServerState = View["server"]["state"];
type LogLevel = View["settings"]["logLevel"];
type FieldErrors = { host?: string; port?: string; logLevel?: string };

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "billion-context-server",
    title: "bili server",
    description:
      "Run a local billion-context proxy and see whether it is healthy.",
    component: BiliSettings,
  });
});

function BiliSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const [view, setView] = useState<View | null>(null);
  const [callError, setCallError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const latestRequest = useRef(0);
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
    if (method === "start") setErrors(({ logLevel }) => ({ logLevel }));
    setBusy(true);
    try {
      await apply(() => rpc.call(method, null));
    } finally {
      setBusy(false);
    }
  };

  const save = async (edit: {
    host?: string;
    port?: string;
    logLevel?: LogLevel;
  }): Promise<boolean> => {
    const fields = Object.keys(edit) as (keyof FieldErrors)[];
    let saved = false;
    await apply(async () => {
      const result = await rpc.call("saveSettings", edit);
      saved = result.ok;
      setErrors((current) => {
        const next = { ...current };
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

  const { settings, server } = view;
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
      </SettingsList>

      <SettingsList title="Logs">
        <LogPane
          available={server.logsAvailable}
          lines={server.logs}
          pluginOwned={server.runLogLevel !== null}
        />
      </SettingsList>
    </div>
  );
}

/** A text input that saves on blur or Enter and keeps a rejected draft. */
function TextField({
  label,
  saved,
  disabled,
  invalid,
  inputMode,
  className,
  onCommit,
}: {
  label: string;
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

function LogPane({
  available,
  lines,
  pluginOwned,
}: {
  available: boolean;
  lines: View["server"]["logs"];
  pluginOwned: boolean;
}) {
  const paneRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);

  // Keep the newest line in view unless the user scrolled up to read.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane !== null && followRef.current) pane.scrollTop = pane.scrollHeight;
  }, [lines]);

  if (!available) {
    return (
      <SettingsListMessage>
        This bili was started outside the plugin, so its output is not available
        here.
      </SettingsListMessage>
    );
  }
  if (lines.length === 0) {
    return (
      <SettingsListMessage>
        {pluginOwned
          ? "Waiting for output…"
          : "Start bili to see its output here."}
      </SettingsListMessage>
    );
  }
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
