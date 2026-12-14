import { PluginDirectory } from "./PluginDirectory";
import { pluginAddressError } from "./pluginAddress";
import { useFeature } from "./featuresStore";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { type SoloPluginPreview, type PluginTarget, type EnvironmentId } from "@t3tools/contracts";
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
  usePluginDay,
} from "./PluginVersionNotice";
import {
  type PluginWriteOutcome,
  pluginScope,
  readPluginWrite,
  takePluginOutcome,
  usePluginWrite,
  writePlugins,
} from "./soloPluginWrites";

const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "List Solo plugins",
  tag: "plugins.list",
});
const preview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Review workspace plugin",
  tag: "plugins.preview",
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

/** What a task provider declared about claims. A machine that does not say gets no line. */
function ClaimNote({
  capabilities,
  atomicClaim,
}: {
  capabilities: readonly string[];
  atomicClaim: boolean | undefined;
}) {
  if (atomicClaim === undefined || !capabilities.includes("tasks")) return null;
  return (
    <p className="text-xs">
      {atomicClaim
        ? "The provider says that if two people claim a task at once, only one gets it."
        : "Two people could both think they claimed the same task."}
    </p>
  );
}

function showNotice(node: HTMLParagraphElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function problem(error: unknown): PluginWriteOutcome {
  const detail =
    typeof error === "object" &&
    error !== null &&
    "detail" in error &&
    typeof error.detail === "string"
      ? error.detail
      : null;
  return typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    error.reason === "plugin_version"
    ? { versionRefused: detail ?? "Unsupported plugin version." }
    : { error: detail ?? "Could not update plugins." };
}

interface ListedPlugin {
  readonly source: string;
  readonly endpoint: string;
  readonly description: string;
  readonly auth: string;
  readonly capabilities: readonly string[];
  readonly warning?: string;
  readonly versionStatus?: "retiring" | "refused";
  readonly worksUntil?: string;
  readonly atomicClaim?: boolean;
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
  const scope = pluginScope(environmentId, workspaceId);
  const { revision, writing } = usePluginWrite(scope);
  // The list as last read. An older `revision` means a write has ended since.
  const [listed, setListed] = useState<{
    revision: number;
    failed: boolean;
    plugins: ReadonlyArray<ListedPlugin>;
  } | null>(null);
  const plugins = listed?.plugins ?? [];
  const today = usePluginDay(plugins.some((p) => !!p.worksUntil));
  const displayedPlugins = plugins.map((p) =>
    p.versionStatus === "retiring" && p.worksUntil && today > p.worksUntil
      ? {
          ...p,
          versionStatus: "refused" as const,
          warning: `Last supported day: ${pluginDate(p.worksUntil)} UTC.`,
        }
      : p,
  );
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [review, setReview] = useState<SoloPluginPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const loading = listed === null;
  const rereading = listed !== null && listed.revision !== revision;
  const busy = loading || rereading || previewing || writing !== null;
  const removing = typeof writing === "object" ? writing?.remove : undefined;
  const confirming = removing ?? confirmRemove;
  const id = useId();
  const advanced = useRef<HTMLDetailsElement>(null);
  const [invalid, setInvalid] = useState<"plugin" | "manifest" | null>(null);
  function clearFeedback() {
    setInvalid(null);
    setError("");
    setVersionRefused("");
    setNotice("");
  }
  const [error, setError] = useState("");
  const [versionRefused, setVersionRefused] = useState("");
  const endpoint = useRef<HTMLInputElement>(null);
  const manifest = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load this workspace's registrations from the selected environment
  useEffect(() => {
    let active = true;
    function apply(next: ReadonlyArray<ListedPlugin> | null) {
      // A write that ended while this read was out makes the reply stale.
      if (!active || readPluginWrite(scope).revision !== revision) return;
      setListed((last) => ({
        revision,
        failed: next === null,
        plugins: next ?? last?.plugins ?? [],
      }));
      const outcome = next && takePluginOutcome(scope);
      if (!outcome) return;
      setNotice(outcome.notice ?? "");
      setError(outcome.error ?? "");
      setVersionRefused(outcome.versionRefused ?? "");
      if (outcome.notice) setConfirmRemove(null);
    }
    void runAtomCommand(appAtomRegistry, list, { environmentId, input: { workspaceId } }).then(
      (result) => apply(result._tag === "Success" ? result.value : null),
      () => apply(null),
    );
    return () => {
      active = false;
    };
  }, [environmentId, workspaceId, scope, revision]);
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
    const link = {
      workspaceId,
      endpoint: endpoint.current?.value.trim() ?? "",
      manifestUrl: manifest.current?.value.trim(),
    };
    if (!source && review?.auth === "per-user-token" && !token.current?.value.trim()) {
      setError("Enter the access token from your plugin provider.");
      token.current?.focus();
      return;
    }
    if (!source && !review) {
      setPreviewing(true);
      try {
        const checked = await runAtomCommand(appAtomRegistry, preview, {
          environmentId,
          input: link,
        });
        if (checked._tag === "Success") {
          setReview(checked.value);
          setConfirmRemove(null);
        } else {
          const failed = problem(Cause.squash(checked.cause));
          setError(failed.error ?? "");
          setVersionRefused(failed.versionRefused ?? "");
        }
      } catch {
        setError("Could not reach this machine.");
      }
      setPreviewing(false);
      return;
    }
    const outcome = await writePlugins(scope, source ? { remove: source } : "add", () =>
      (source
        ? runAtomCommand(appAtomRegistry, remove, {
            environmentId,
            input: { workspaceId, source },
          })
        : runAtomCommand(appAtomRegistry, add, {
            environmentId,
            input: {
              ...link,
              reviewId: review?.reviewId,
              token: Redacted.make(token.current?.value ?? ""),
            },
          })
      ).then(
        (result): PluginWriteOutcome =>
          result._tag === "Success"
            ? {
                notice: source
                  ? "Plugin removed."
                  : "Plugin added. If your agent can’t see it, start a new chat.",
              }
            : problem(Cause.squash(result.cause)),
        (): PluginWriteOutcome => ({ error: "Could not reach this machine." }),
      ),
    );
    // The list and the message come from the next read, in whichever view is open by then.
    if (source || !outcome) return;
    setReview(null);
    if (token.current) token.current.value = "";
    if (outcome.notice) {
      if (advanced.current) advanced.current.open = false;
      if (endpoint.current) endpoint.current.value = "";
      if (manifest.current) manifest.current.value = "";
    }
  }
  if (listed?.failed)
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
          if (event.target === endpoint.current || event.target === manifest.current) void save();
        }
      }}
    >
      <legend className="font-semibold">Workspace plugins</legend>
      <p className="text-muted-foreground">Changes affect only this workspace.</p>
      {!writable && <p role="status">You have read-only access on this machine.</p>}
      {loading && <p role="status">Loading plugins…</p>}

      {notice && (
        <p role="status" className="rounded-md bg-success/10 p-2" ref={showNotice}>
          {notice}
        </p>
      )}
      {displayedPlugins.map((p) => (
        <div key={p.source} className="grid min-w-0 gap-2 rounded-lg border bg-card p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="grid min-w-0 flex-1 gap-0.5">
              <strong>{p.source}</strong>
              {URL.canParse(p.endpoint) && (
                <span className="text-xs text-muted-foreground" dir="ltr">
                  {new URL(p.endpoint).origin}
                </span>
              )}
            </div>
            {writable && !review && confirming !== p.source && (
              <Button
                type="button"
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
            )}
          </div>
          {p.versionStatus ? <PluginVersionBadge status={p.versionStatus} /> : null}
          {p.description.toLowerCase() !== p.source.toLowerCase() && <p>{p.description}</p>}
          <div className="flex flex-wrap gap-1">
            {Array.from(new Set(p.capabilities)).map((c) => (
              <span className="rounded-md bg-muted px-2 py-1 text-xs" key={c}>
                {capabilityNames.get(c) ?? c}
              </span>
            ))}
          </div>
          <ClaimNote capabilities={p.capabilities} atomicClaim={p.atomicClaim} />
          <p className="text-xs text-muted-foreground">
            {p.auth === "per-user-token" ? "Personal access token" : "Service account"}
          </p>
          {p.versionStatus ? (
            <PluginVersionNote
              writable={writable}
              status={p.versionStatus}
              {...(p.worksUntil && { until: pluginDate(p.worksUntil) })}
              serverSentence={p.warning ?? ""}
            />
          ) : null}
          {writable && !review && confirming === p.source && (
            <div className="grid gap-2 border-t pt-2">
              <p>
                Remove <strong>{p.source}</strong> from this workspace? Other workspaces keep their
                plugins.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmRemove(null)}
                >
                  Keep plugin
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void save(p.source)}
                >
                  {removing === p.source || rereading ? "Removing…" : "Confirm removal"}
                </Button>
              </div>
            </div>
          )}
        </div>
      ))}
      {writable && !review && !loading && <PluginDirectory />}
      {writable && !loading && (
        <div className="grid min-w-0 gap-3 rounded-xl border p-3" onInput={clearFeedback}>
          <div className={review ? "hidden" : "grid min-w-0 gap-3"}>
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
              <summary className="cursor-pointer font-medium">Custom manifest</summary>
              <div className="grid min-w-0 gap-3 pt-3">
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
          </div>
          {review && (
            <>
              <div className="grid min-w-0 gap-1">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs font-medium text-muted-foreground" ref={showNotice}>
                    Review plugin
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      clearFeedback();
                      setReview(null);
                    }}
                  >
                    Back to link
                  </Button>
                </div>
                <strong className="text-base">{review.source}</strong>
                <p>{review.description}</p>
              </div>
              <div className="flex flex-wrap gap-1">
                {Array.from(new Set(review.capabilities)).map((c) => (
                  <span key={c} className="rounded-md bg-muted px-2 py-1 text-xs">
                    {capabilityNames.get(c) ?? c}
                  </span>
                ))}
              </div>
              <ClaimNote capabilities={review.capabilities} atomicClaim={review.atomicClaim} />
              <dl className="grid min-w-0 gap-1 text-xs">
                <dt className="text-muted-foreground">Plugin server</dt>
                <dd dir="ltr">{review.endpoint}</dd>
                {new URL(review.manifestUrl).href !==
                  new URL("plugin.json", review.endpoint).href && (
                  <>
                    <dt className="text-muted-foreground">Custom manifest</dt>
                    <dd dir="ltr">{review.manifestUrl}</dd>
                  </>
                )}
              </dl>
              {review.warning && <p role="status">{review.warning}</p>}
              {review.auth === "per-user-token" ? (
                <label className="grid min-w-0 gap-1.5">
                  Access token
                  <Input ref={token} type="password" autoComplete="new-password" />
                </label>
              ) : (
                <details>
                  <summary className="cursor-pointer">Service account · optional token</summary>
                  <label className="grid min-w-0 gap-1.5 pt-2">
                    Access token
                    <Input ref={token} type="password" autoComplete="new-password" />
                  </label>
                </details>
              )}
              <p className="text-xs text-muted-foreground">
                These details come from the provider. Only install plugins you trust.
              </p>
            </>
          )}
          {error && (
            <p id={id} className="text-destructive" role="alert">
              {error}
            </p>
          )}
          {versionRefused ? <PluginVersionRefusedError detail={versionRefused} /> : null}
          <Button type="button" onClick={() => void save()}>
            {previewing
              ? "Checking…"
              : writing === "add"
                ? "Adding plugin…"
                : review
                  ? "Install plugin"
                  : "Review plugin"}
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
