import { useFeature } from "./featuresStore";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import type { PluginTarget, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Redacted from "effect/Redacted";
import { useEffect, useRef, useState } from "react";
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

function Plugins({
  workspaceId,
  environmentId,
}: {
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
  const [busy, setBusy] = useState(true);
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
        else setError("Could not load plugins.");
        setBusy(false);
      },
      () => {
        if (active) {
          setError("Could not reach this machine.");
          setBusy(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [environmentId, workspaceId]);
  async function save(source?: string) {
    if (busy || !writable) return;
    setNotice("");
    if (!source && !endpoint.current?.value.trim()) {
      setError("Enter the MCP endpoint for this plugin.");
      endpoint.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    setVersionRefused(false);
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
    if (token.current) token.current.value = "";
    setBusy(false);
  }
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
      <legend className="font-semibold">Solo plugins</legend>
      <p className="text-muted-foreground">Changes apply immediately to this workspace only.</p>
      {!writable && <p role="status">You have read-only access on this machine.</p>}
      {busy && <p role="status">Loading plugins…</p>}
      {!busy && !plugins.length && !error && <p>No plugins installed.</p>}
      {notice && <p role="status">{notice}</p>}
      {plugins.map((p) => (
        <div key={p.source} className="grid min-w-0 gap-1 rounded-lg border p-3">
          <strong>{p.source}</strong>
          {p.versionStatus ? <PluginVersionBadge status={p.versionStatus} /> : null} {p.description}
          <p>
            {p.capabilities.join(", ")} · {p.auth}
          </p>
          {p.versionStatus ? (
            <PluginVersionNote
              status={p.versionStatus}
              {...(p.worksUntil && { until: pluginDate(p.worksUntil) })}
              serverSentence={p.warning ?? ""}
            />
          ) : null}
          {confirmRemove === p.source ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => void save(p.source)}
              >
                Confirm removal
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
              onClick={() => setConfirmRemove(p.source)}
            >
              Remove
            </Button>
          )}
        </div>
      ))}
      <label className="grid min-w-0 gap-1.5">
        MCP endpoint
        <Input ref={endpoint} placeholder="http://127.0.0.1:8787/mcp" />
      </label>
      <p className="text-xs text-muted-foreground">
        Use HTTPS or a local server. Leave the manifest blank to use plugin.json beside the
        endpoint.
      </p>
      <label className="grid min-w-0 gap-1.5">
        Manifest URL (optional)
        <Input ref={manifest} placeholder="Optional" />
      </label>
      <label className="grid min-w-0 gap-1.5">
        Access token (if required)
        <Input ref={token} type="password" autoComplete="new-password" />
      </label>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {versionRefused ? <PluginVersionRefusedError /> : null}
      <Button type="button" onClick={() => void save()}>
        Add a plugin by URL
      </Button>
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
  return environmentId ? (
    <Plugins
      key={JSON.stringify([environmentId, workspaceId])}
      environmentId={environmentId}
      workspaceId={workspaceId}
    />
  ) : (
    <p>Connect a machine to manage plugins.</p>
  );
}
