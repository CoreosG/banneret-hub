import { pluginAddressError } from "./pluginAddress";
import { useFeature } from "./featuresStore";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { type PluginTarget, type EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Redacted from "effect/Redacted";
import { useEffect, useId, useRef, useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  PluginVersionBadge,
  PluginVersionNote,
  PluginVersionRefusedError,
  pluginDate,
} from "./PluginVersionNotice";

const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "List Solo plugins",
  tag: "plugins.list",
});
const add = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Add Solo plugin",
  tag: "plugins.add",
});
const remove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Remove Solo plugin",
  tag: "plugins.remove",
});

const capabilityNames = new Map([
  ["tasks", "Tasks"],
  ["skills", "Skills"],
  ["chat", "Chat"],
  ["search", "Search"],
  ["memory", "Memory"],
  ["health", "Health checks"],
]);

function showNotice(node: HTMLParagraphElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function Plugins({
  reload,
  workspaceId,
  environmentId,
}: {
  reload: () => void;
  workspaceId: PluginTarget;
  environmentId: EnvironmentId;
}) {
  const writable = useAtomValue(add.permissionAtom(environmentId));
  const [plugins, setPlugins] = useState<
    ReadonlyArray<{
      source: string;
      description: string;
      auth: string;
      capabilities: readonly string[];
      warning?: string;
      versionStatus?: "retiring" | "refused";
      worksUntil?: string;
    }>
  >([]);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<"load" | "add" | "remove" | null>("load");
  const busy = pending !== null;
  const [loadFailed, setLoadFailed] = useState(false);
  const id = useId();
  const advanced = useRef<HTMLDetailsElement>(null);
  const [invalid, setInvalid] = useState<"plugin" | "manifest" | null>(null);
  function clearFeedback() {
    setInvalid(null);
    setError("");
    setVersionRefused(false);
    setNotice("");
  }
  const [error, setError] = useState("");
  const [versionRefused, setVersionRefused] = useState(false);
  const endpoint = useRef<HTMLInputElement>(null);
  const manifest = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load this workspace's registrations from the selected environment
  useEffect(() => {
    let active = true;
    void runAtomCommand(appAtomRegistry, list, { environmentId, input: { workspaceId } }).then(
      (result) => {
        if (!active) return;
        if (result._tag === "Success") setPlugins(result.value);
        else setLoadFailed(true);
        setPending(null);
      },
      () => {
        if (active) {
          setLoadFailed(true);
          setPending(null);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [environmentId, workspaceId]);
  async function save(source?: string) {
    if (busy || !writable) return;
    clearFeedback();
    if (!source) {
      for (const field of ["plugin", "manifest"] as const) {
        const input = field === "plugin" ? endpoint.current : manifest.current;
        const message = pluginAddressError(input?.value ?? "", field);
        if (message) {
          if (field === "manifest" && advanced.current) advanced.current.open = true;
          setError(message);
          setInvalid(field);
          input?.focus();
          return;
        }
      }
    }
    setPending(source ? "remove" : "add");
    try {
      const result = source
        ? await runAtomCommand(appAtomRegistry, remove, {
            environmentId,
            input: { workspaceId, source },
          })
        : await runAtomCommand(appAtomRegistry, add, {
            environmentId,
            input: {
              workspaceId,
              endpoint: endpoint.current?.value.trim() ?? "",
              manifestUrl: manifest.current?.value.trim(),
              token: Redacted.make(token.current?.value ?? ""),
            },
          });
      if (result._tag === "Success") {
        setPlugins(result.value);
        setNotice(source ? "Plugin removed." : "Plugin added to this workspace.");
        setConfirmRemove(null);
        if (!source) {
          if (advanced.current) advanced.current.open = false;
          if (endpoint.current) endpoint.current.value = "";
          if (manifest.current) manifest.current.value = "";
        }
      } else {
        const error = Cause.squash(result.cause);
        if (
          typeof error === "object" &&
          error !== null &&
          "reason" in error &&
          error.reason === "plugin_version"
        )
          setVersionRefused(true);
        else
          setError(
            typeof error === "object" &&
              error !== null &&
              "detail" in error &&
              typeof error.detail === "string"
              ? error.detail
              : "Could not update plugins.",
          );
      }
    } catch {
      setError("Could not reach this machine.");
    }
    if (!source && token.current) token.current.value = "";
    setPending(null);
  }
  if (loadFailed)
    return (
      <div className="grid gap-2 text-sm">
        <p role="alert">
          Could not load plugins on this machine. Check the connection and try again.
        </p>
        <Button type="button" variant="outline" onClick={reload}>
          Retry
        </Button>
      </div>
    );
  return (
    <fieldset
      disabled={!writable || busy}
      className="grid min-w-0 gap-3 text-sm wrap-anywhere"
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          event.target instanceof HTMLInputElement &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          void save();
        }
      }}
    >
      <legend className="font-semibold">Workspace plugins</legend>
      <p className="text-muted-foreground">Changes apply immediately to this workspace only.</p>
      {!writable && <p role="status">You have read-only access on this machine.</p>}
      {pending === "load" && <p role="status">Loading plugins…</p>}

      {notice && (
        <p role="status" className="rounded-md bg-success/10 p-2" ref={showNotice}>
          {notice}
        </p>
      )}
      {plugins.map((p) => (
        <div key={p.source} className="grid min-w-0 gap-1 rounded-lg border p-3">
          <strong>{p.source}</strong>
          {p.versionStatus ? <PluginVersionBadge status={p.versionStatus} /> : null}
          {p.description.toLowerCase() !== p.source.toLowerCase() && <p>{p.description}</p>}
          <div className="flex flex-wrap gap-1">
            {Array.from(new Set(p.capabilities)).map((c) => (
              <span className="rounded-md bg-muted px-2 py-1 text-xs" key={c}>
                {capabilityNames.get(c) ?? c}
              </span>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {p.auth === "per-user-token" ? "Personal access token" : "Service account"}
          </p>
          {p.versionStatus ? (
            <PluginVersionNote
              status={p.versionStatus}
              {...(p.worksUntil && { until: pluginDate(p.worksUntil) })}
              serverSentence={p.warning ?? ""}
            />
          ) : null}
          {writable &&
            (confirmRemove === p.source ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void save(p.source)}
                >
                  {pending === "remove" ? "Removing…" : "Confirm removal"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmRemove(null)}
                >
                  Keep plugin
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                className="w-fit"
                size="sm"
                variant="outline"
                aria-label={`Remove ${p.source}`}
                onClick={() => {
                  clearFeedback();
                  setConfirmRemove(p.source);
                }}
              >
                Remove
              </Button>
            ))}
        </div>
      ))}
      {writable && pending !== "load" && (
        <div className="grid min-w-0 gap-3 rounded-xl border p-3" onInput={clearFeedback}>
          <label className="grid min-w-0 gap-1.5 font-medium">
            Plugin link
            <Input
              ref={endpoint}
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid === "plugin"}
              aria-describedby={invalid === "plugin" ? id : undefined}
              placeholder="https://example.com/mcp"
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Paste the MCP endpoint from your plugin provider. Use HTTPS or a local server.
          </p>
          <details ref={advanced} className="min-w-0">
            <summary className="cursor-pointer font-medium">Token and options</summary>
            <div className="grid min-w-0 gap-3 pt-3">
              <label className="grid min-w-0 gap-1.5">
                Access token (if required)
                <Input ref={token} type="password" autoComplete="new-password" />
              </label>
              <label className="grid min-w-0 gap-1.5">
                Manifest URL (optional)
                <Input
                  ref={manifest}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={invalid === "manifest"}
                  aria-describedby={invalid === "manifest" ? id : undefined}
                  placeholder="https://example.com/plugin.json"
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Leave blank to look for plugin.json beside the endpoint.
              </p>
            </div>
          </details>
          {error && (
            <p id={id} className="text-destructive" role="alert">
              {error}
            </p>
          )}
          {versionRefused ? <PluginVersionRefusedError /> : null}
          <Button type="button" onClick={() => void save()}>
            {pending === "add" ? "Adding plugin…" : "Add plugin"}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

export function SoloPlugins({ workspaceId }: { workspaceId: PluginTarget }) {
  const id = usePrimaryEnvironmentId();
  return useFeature(id, typeof workspaceId === "string" ? workspaceId : null, "plugins") ? (
    <SoloPluginSettings workspaceId={workspaceId} />
  ) : (
    <p>Plugins are off for this workspace.</p>
  );
}

function SoloPluginSettings({ workspaceId }: { workspaceId: PluginTarget }) {
  const environmentId = usePrimaryEnvironmentId();
  const [retry, setRetry] = useState(0);
  return environmentId ? (
    <Plugins
      key={JSON.stringify([environmentId, workspaceId, retry])}
      reload={() => setRetry((n) => n + 1)}
      environmentId={environmentId}
      workspaceId={workspaceId}
    />
  ) : (
    <p>Connect a machine to manage plugins.</p>
  );
}
