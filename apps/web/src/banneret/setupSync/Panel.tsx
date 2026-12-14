import type { SetupSyncInput, SetupSyncView } from "@t3tools/contracts";
import { CheckIcon, ClockIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogViewport,
  DialogPortal,
  DialogBackdrop,
} from "../../components/ui/dialog";
import { useNowSecond } from "../../hooks/useNowSecond";
import { Switch } from "../../components/ui/switch";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";

import { providerName, providers } from "./labels.logic";
import { openSettingsProjectPicker } from "./projectPicker";

type Action = SetupSyncInput["action"];
type Change = SetupSyncView["outcomes"][number];
type Conflict = SetupSyncView["conflicts"][number];
type Skip = SetupSyncView["skips"][number];
type Choice = Extract<Action, { kind: "resolve" }>["choice"];
type DialogMode =
  | { kind: "details" | "preview" }
  | { kind: "conflict"; conflict: Conflict }
  | { kind: "hook"; hook: Change; token: string }
  | { kind: "proposal"; skip: Skip }
  | { kind: "instructions"; notice: SetupSyncView["instructions"][number] };

const statuses = {
  pending: { icon: ClockIcon, label: "Pending", color: "text-info" },
  syncing: { icon: RefreshCwIcon, label: "Syncing", color: "text-info" },
  synced: { icon: CheckIcon, label: "Synced", color: "text-success" },
  attention: { icon: TriangleAlertIcon, label: "Needs attention", color: "text-warning" },
};
const reasons = {
  unsafe: "This setup contains values that cannot be copied safely.",
  unsupported: "The target has no supported mapping.",
  protected: "This path is linked, tracked, or managed.",
  unreadable: "This setup could not be read.",
  unguarded: "This machine cannot safely replace this file while other apps can edit it.",
  changed: "Changed since preview",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- Required secret refusal wording for setup sync.
  secret: "Contains something that looks like a secret — not synced",
  format: "The file’s formatting could not be preserved.",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- Required refusal wording for mixed line endings.
  mixedLineEndings: "Mixed line endings — not changed",
  ownership: "The file’s owner and group could not be preserved.",
};
export { reasons };

export function StatusButton({ view, onClick }: { view: SetupSyncView; onClick: () => void }) {
  const { icon: Icon, label, color } = statuses[view.status];
  const now = useNowSecond();
  const remaining =
    view.deadline === null ? null : Math.max(0, Math.ceil((view.deadline - now) / 1000));
  const when =
    remaining === null ? "" : ` · ${Math.floor(remaining / 60)} min ${remaining % 60} sec`;
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={`Sync details · ${label}`}
      title={label + when}
      onClick={onClick}
    >
      <Icon aria-hidden className={color} />
    </Button>
  );
}

function ItemDiff({ change, items }: { change: Change; items?: readonly string[] }) {
  const action =
    change.after.text === null ? "Remove" : change.before.text === null ? "Add" : "Edit";
  return (
    <section className="min-w-0 space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-medium">
        {providerName(change.provider)} · {action} ·{" "}
        {(items ?? [change.id]).map((id) => id.replace(":", " ")).join(", ")}
      </h3>
      <code className="block break-all text-xs text-muted-foreground">{change.after.path}</code>
      {change.before.text !== null && (
        <pre className="whitespace-pre-wrap break-all rounded bg-destructive/10 p-2 text-xs">
          <span className="font-semibold">Before</span>
          {"\n"}
          {change.before.text}
        </pre>
      )}
      {change.after.text !== null && (
        <pre className="whitespace-pre-wrap break-all rounded bg-success/10 p-2 text-xs">
          <span className="font-semibold">After</span>
          {"\n"}
          {change.after.text}
        </pre>
      )}
    </section>
  );
}

function FileDiffs({ changes }: { changes: readonly Change[] }) {
  const files = new Map<string, Change[]>();
  for (const change of changes) {
    const group = files.get(change.after.path);
    if (group) group.push(change);
    else files.set(change.after.path, [change]);
  }
  return [...files].map(([path, changes]) => (
    <ItemDiff key={path} change={changes[0]!} items={changes.map(({ id }) => id)} />
  ));
}

function ConflictChoices({
  conflict,
  decide,
}: {
  conflict: Conflict;
  decide: (choice: Choice) => void;
}) {
  const [choice, setChoice] = useState<Choice>("separate");
  return (
    <>
      <DialogPanel>
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-2 text-sm text-muted-foreground">Version to keep</legend>
          {(["claudeCode", "codex", "cursor", "separate"] as const)
            .filter(
              (provider) => provider === "separate" || conflict.versions[provider] !== undefined,
            )
            .map((provider) => (
              <label
                key={provider}
                className="flex items-start gap-3 rounded-lg border p-3 text-sm"
              >
                <input
                  type="radio"
                  name="setup-version"
                  value={provider}
                  checked={choice === provider}
                  onChange={() => setChoice(provider)}
                />
                <span className="min-w-0">
                  <strong>
                    {provider === "separate"
                      ? conflict.versions.cursor === undefined
                        ? "Keep both versions separate"
                        : "Keep versions separate"
                      : providers[provider]}
                  </strong>
                  {provider !== "separate" && conflict.versions[provider]?.length === 0 && (
                    <span className="block">Removed</span>
                  )}
                  {provider !== "separate" &&
                    conflict.versions[provider]?.map((version) => (
                      <span key={version.path} className="mt-1 block">
                        <code className="block break-all text-xs text-muted-foreground">
                          {version.path}
                        </code>
                        <span className="block whitespace-pre-wrap break-all text-xs">
                          {version.text}
                        </span>
                      </span>
                    ))}
                </span>
              </label>
            ))}
        </fieldset>
      </DialogPanel>
      <DialogFooter>
        <Button onClick={() => decide(choice)}>Continue</Button>
      </DialogFooter>
    </>
  );
}

const dialogTitle = {
  first: "Preview agent setup sync",
  automatic: "Preview agent setup changes",
  confirm: "Review agent setup changes",
  resolution: "Preview the chosen version",
  undo: "Undo last sync?",
  proposal: "Review setup proposal",
};
const primaryText = {
  first: "Enable and apply",
  automatic: "Apply now",
  confirm: "Apply changes",
  resolution: "Apply change",
  undo: "Undo sync",
  proposal: "Apply proposal",
};

function approvalItem(id: string) {
  return id.startsWith("skill:") ? "skill" : id.startsWith("prompt:") ? "command" : "hook";
}

export function SetupSyncPanel({
  view,
  machine,
  project,
  disabled,
  readState,
  onRetry,
  initialDetails = false,
  showProjectPicker = false,
  send,
  fix,
}: {
  view: SetupSyncView;
  machine: string;
  project: string | null;
  disabled: boolean;
  readState?: "denied" | "failed" | "loading" | undefined;
  onRetry?: () => void;
  initialDetails?: boolean;
  showProjectPicker?: boolean;
  send: (action: Action) => Promise<SetupSyncView | "stale" | null>;
  fix: (skip: Skip) => Promise<boolean | "unavailable">;
}) {
  const [mode, setMode] = useState<DialogMode | null>(initialDetails ? { kind: "details" } : null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<boolean | string>(false);
  const [proposal, setProposal] = useState("");
  const preview = view.preview;
  const canSync = view.enabled && !preview && !view.referenceOnly;
  const stale = failed === "stale";
  const recovery = preview?.changes.length
    ? "Setup changed. Choose Review changes to check the latest preview."
    : canSync
      ? "Setup changed. Choose Sync now to check the latest files."
      : "Setup changed. Check the current settings before trying again.";
  const failure = stale
    ? recovery
    : failed === true
      ? "Could not update agent setup. Refresh the preview and try again."
      : failed;
  const reviewingHook = mode?.kind === "hook" && mode.token === preview?.token;
  const place = `${project ?? "Global setup"} · ${machine}`;
  const manual = view.skips.filter((skip) => skip.source);
  const details = () => {
    setFailed(false);
    setMode({ kind: "details" });
  };
  const title =
    mode?.kind === "conflict"
      ? "Choose which version to use"
      : reviewingHook
        ? `Approve synced ${approvalItem(mode.hook.id)}?`
        : mode?.kind === "preview" && preview
          ? dialogTitle[preview.kind]
          : mode?.kind === "instructions"
            ? project
              ? "Compare project instructions"
              : "Review personal instructions proposal"
            : mode?.kind === "proposal"
              ? "Use a local adapter or paste a proposal"
              : "Sync details";

  async function openDraft(skip: Skip) {
    setFailed(false);
    setBusy(true);
    const result = await fix(skip).catch(() => false);
    setBusy(false);
    if (result === true) {
      setMode(null);
    } else if (result === "unavailable") {
      const agent = skip.provider === "claudeCode" ? "Claude Code" : "Codex";
      setFailed(
        `To open a draft, enable ${agent} and choose an available model on ${machine} in Settings → Providers.`,
      );
    } else {
      setFailed(`Could not open the draft. Check the connection to ${machine} and try again.`);
    }
  }

  async function act(action: Action, next?: DialogMode | null) {
    setFailed(false);
    setBusy(true);
    const updated = await send(action).catch(() => null);
    if (updated === "stale") {
      const latest = await send({ kind: "status" }).catch(() => null);
      setBusy(false);
      if (mode?.kind === "proposal" && proposal.trim()) {
        setFailed(
          "Setup changed. Copy your proposal before choosing Cancel to review the latest files.",
        );
        return;
      }
      setMode({ kind: "details" });
      if (!latest || latest === "stale") {
        setFailed(
          "Setup changed. Could not load the latest files. Check the connection and reopen setup.",
        );
      } else {
        setFailed("stale");
      }
      return;
    }
    setBusy(false);
    setFailed(updated === null);
    if (updated && (action.kind === "localAdapter" || action.kind === "proposal")) {
      // A refusal can leave a previous preview in place. Only open this reply's changes.
      const batch = updated.preview;
      setMode(
        batch?.kind === "proposal" && batch.token !== preview?.token && batch.changes.length > 0
          ? { kind: "preview" }
          : { kind: "details" },
      );
      return;
    }
    if (updated && next !== undefined) {
      setMode(
        updated.hooks.length > 0 &&
          updated.preview?.kind !== "first" &&
          !updated.preview?.changes.length &&
          next?.kind === "preview"
          ? { kind: "details" }
          : next,
      );
    }
  }

  if (!view.supported && !readState)
    return (
      <p className="text-sm text-muted-foreground">
        Agent setup sync is not supported on this machine.
      </p>
    );

  return (
    <>
      <header className="space-y-1 px-3 sm:px-4">
        <h1 className="text-lg font-semibold">{project ?? "Agent setup sync"}</h1>
        <p className="text-sm text-muted-foreground">
          {project
            ? `Project settings on ${machine}.`
            : "Keep supported agent settings in sync on one machine."}
        </p>
      </header>
      <SettingsSection title={project ? "Agent setup sync" : "Global setup"}>
        <SettingsRow
          title="Sync agent setup"
          description={
            project ? (
              "This switch is independent of global sync."
            ) : (
              <>
                Applies to user-level setup.
                {showProjectPicker && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="text-start underline underline-offset-2"
                      onClick={openSettingsProjectPicker}
                    >
                      Choose a project to sync it separately
                    </button>
                  </>
                )}
              </>
            )
          }
          control={
            <div className="flex items-center gap-2">
              {view.enabled && !readState && <StatusButton view={view} onClick={details} />}
              <Switch
                aria-label={project ? "Sync project agent setup" : "Sync global agent setup"}
                checked={view.enabled}
                disabled={disabled || busy || (view.referenceOnly && !view.enabled)}
                onCheckedChange={(on) =>
                  void act(
                    on ? { kind: "preview" } : { kind: "disable" },
                    on ? { kind: "preview" } : null,
                  )
                }
              />
            </div>
          }
        />
        {readState === "failed" ? (
          <SettingsRow
            title="Couldn’t check setup sync"
            description={`Check your connection to ${machine} and try again.`}
            control={
              <Button variant="outline" onClick={onRetry}>
                Try again
              </Button>
            }
          />
        ) : readState === "loading" ? (
          <SettingsRow title="Checking setup sync…" />
        ) : readState === "denied" ? (
          <SettingsRow
            title="Access required"
            description="This connection can’t manage setup sync."
          />
        ) : (
          view.referenceOnly && (
            <SettingsRow
              title="Reference-only machine"
              description="Sync is unavailable on this machine."
            />
          )
        )}
        <SettingsRow
          title="Check instruction files"
          control={
            <Button
              variant="outline"
              disabled={disabled || busy}
              onClick={() => void act({ kind: "status", includeInstructions: true })}
            >
              Refresh instructions
            </Button>
          }
        />
        {view.skips
          .filter(({ id }) => id === "instructions")
          .map((skip) => (
            <p key={skip.provider} className="px-3 text-sm text-muted-foreground">
              {reasons[skip.reason]}
            </p>
          ))}
        {!disabled &&
          view.instructions.map((notice) => (
            <SettingsRow
              key={notice.source.path}
              title={project ? "Project instructions differ" : "Personal instructions proposal"}
              description={providers[notice.provider]}
              control={
                <Button variant="outline" onClick={() => setMode({ kind: "instructions", notice })}>
                  Compare instructions
                </Button>
              }
            />
          ))}
        <SettingsRow
          title="Wait after an edit"
          description="Each new edit restarts the wait for this scope."
          control={
            <select
              className="max-w-full rounded-md border bg-background p-1.5 text-sm"
              aria-label="Wait after an edit"
              value={view.batchMinutes}
              disabled={disabled || busy}
              onChange={(event) => void act({ kind: "batch", minutes: Number(event.target.value) })}
            >
              {[...new Set([1, 5, 10, 15, view.batchMinutes])]
                .sort((a, b) => a - b)
                .map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} {minutes === 1 ? "minute" : "minutes"}
                  </option>
                ))}
            </select>
          }
        />
      </SettingsSection>
      <SettingsSection title="Provider adapters">
        <SettingsRow
          title="Claude Code"
          description="Skills, commands, MCP servers and supported hook events"
        />
        <SettingsRow
          title="Codex"
          description="Skills, prompts, MCP servers and supported hook events"
        />
        <SettingsRow
          title="Cursor"
          description="Portable text skills, plain commands, portable MCP entries, and a limited sessionStart hook"
          control={<span className="text-sm">Supported</span>}
        />
      </SettingsSection>
      {failure && mode === null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <Dialog
        open={mode !== null && !readState}
        onOpenChange={(open) => {
          if (!open) {
            setFailed(false);
            if (preview?.kind === "first") void act({ kind: "cancel", token: preview.token }, null);
            else setMode(null);
          }
        }}
      >
        <DialogPortal>
          <DialogBackdrop />
          <DialogViewport>
            <DialogPopup className="max-w-[580px]">
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription>{place}</DialogDescription>
              </DialogHeader>
              {failure && (
                <p role="alert" className="px-6 text-sm text-destructive">
                  {failure}
                </p>
              )}
              {mode?.kind === "conflict" ? (
                <ConflictChoices
                  key={mode.conflict.id}
                  conflict={mode.conflict}
                  decide={(choice) =>
                    void act(
                      { kind: "resolve", id: mode.conflict.id, choice },
                      { kind: choice === "separate" ? "details" : "preview" },
                    )
                  }
                />
              ) : mode?.kind === "instructions" ? (
                <>
                  <DialogPanel>
                    <ItemDiff
                      change={{
                        id: "instructions",
                        provider: mode.notice.provider,
                        before: mode.notice.canonical,
                        after: { ...mode.notice.source, path: mode.notice.canonical.path },
                        approval: "confirm",
                      }}
                    />
                    <p className="break-all text-sm">
                      Provider instructions from {mode.notice.source.path}.
                    </p>
                    <p className="text-sm">
                      Review the shared text before editing AGENTS.md yourself.
                    </p>
                  </DialogPanel>
                  <DialogFooter>
                    <Button
                      onClick={() => {
                        setFailed(false);
                        setMode(null);
                      }}
                    >
                      Done
                    </Button>
                  </DialogFooter>
                </>
              ) : mode?.kind === "proposal" ? (
                <>
                  <DialogPanel>
                    <label className="grid gap-2 text-sm">
                      Agent proposal
                      <textarea
                        className="min-h-28 rounded-md border bg-background p-2 font-mono text-sm"
                        value={proposal}
                        onChange={(event) => setProposal(event.target.value)}
                        maxLength={64 * 1024}
                      />
                    </label>
                  </DialogPanel>
                  <DialogFooter>
                    <Button variant="ghost" onClick={details}>
                      Cancel
                    </Button>
                    <Button
                      variant="outline"
                      disabled={busy || disabled}
                      onClick={() => {
                        const { id, provider } = mode.skip;
                        void act({ kind: "localAdapter", id, provider });
                      }}
                    >
                      Try local adapter
                    </Button>
                    <Button
                      disabled={busy || disabled || !proposal.trim()}
                      onClick={() => {
                        const { id, provider } = mode.skip;
                        void act({ kind: "proposal", id, provider, proposal });
                      }}
                    >
                      Review proposal
                    </Button>
                  </DialogFooter>
                </>
              ) : reviewingHook && preview ? (
                <>
                  <DialogPanel>
                    <FileDiffs
                      changes={view.hooks.filter(
                        ({ id, provider }) =>
                          id === mode.hook.id && provider === mode.hook.provider,
                      )}
                    />
                    <p className="text-sm">
                      This change stays inactive until you approve it. A changed definition needs
                      fresh approval.
                    </p>
                  </DialogPanel>
                  <DialogFooter>
                    <Button variant="ghost" onClick={details}>
                      Cancel
                    </Button>
                    <Button
                      disabled={busy || disabled}
                      onClick={() =>
                        void act(
                          {
                            kind: "approveHook",
                            token: preview.token,
                            id: mode.hook.id,
                            provider: mode.hook.provider,
                          },
                          { kind: "details" },
                        )
                      }
                    >
                      {`Approve ${approvalItem(mode.hook.id)}`}
                    </Button>
                  </DialogFooter>
                </>
              ) : mode?.kind === "preview" && preview ? (
                <>
                  <DialogPanel>
                    {preview.kind === "automatic" && (
                      <p className="text-sm font-medium">
                        Applies after a 30-second preview. You can cancel before it applies.
                      </p>
                    )}
                    <h3 className="text-sm font-medium">Files to change</h3>
                    <p className="text-sm text-muted-foreground">
                      Local secrets stay with each provider.
                    </p>
                    <FileDiffs changes={preview.changes} />
                    {preview.changes.length === 0 && (
                      <p className="text-sm">This preview has no file changes.</p>
                    )}
                    {view.conflicts.map((conflict) => (
                      <p key={conflict.id} className="text-sm">
                        {conflict.id.replace(":", " ")} will stay separate until you choose a
                        version.
                      </p>
                    ))}
                    {view.skips
                      .filter(
                        (skip) =>
                          preview.kind !== "proposal" ||
                          skip.reason !== "unsupported" ||
                          !preview.changes.some(
                            (change) => change.provider === skip.provider && change.id === skip.id,
                          ),
                      )
                      .map((skip) => (
                        <p key={skip.id + skip.provider} className="text-sm">
                          {providerName(skip.provider)} · {skip.id.replace(":", " ")} ·{" "}
                          {skip.detail ?? reasons[skip.reason]}
                        </p>
                      ))}
                    <p className="text-sm text-muted-foreground">
                      Backups stay on this machine for 30 days.
                    </p>
                    {preview.kind === "first" && (
                      <p className="text-sm">
                        Later additions and edits can apply after a 30-second preview. Deletions and
                        new or changed server commands and addresses need confirmation. Changes to
                        hooks, commands, and skill companion files need separate approval.
                      </p>
                    )}
                  </DialogPanel>
                  <DialogFooter>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void act(
                          { kind: "cancel", token: preview.token },
                          preview.kind === "first" ? null : { kind: "details" },
                        )
                      }
                    >
                      {preview.kind === "automatic" ? "Cancel sync" : "Cancel"}
                    </Button>
                    <Button
                      disabled={
                        busy ||
                        disabled ||
                        (preview.kind !== "first" && preview.changes.length === 0)
                      }
                      onClick={() =>
                        void act({ kind: "apply", token: preview.token }, { kind: "details" })
                      }
                    >
                      {primaryText[preview.kind]}
                    </Button>
                  </DialogFooter>
                </>
              ) : (
                <>
                  <DialogPanel>
                    <p className="text-sm font-medium">{statuses[view.status].label}</p>
                    {view.status === "pending" && (
                      <p className="text-sm">Another edit restarts the wait.</p>
                    )}
                    {preview?.changes.length ? (
                      <Button
                        variant={stale ? "default" : "outline"}
                        onClick={() => {
                          setFailed(false);
                          setMode({ kind: "preview" });
                        }}
                      >
                        Review changes
                      </Button>
                    ) : null}
                    {view.outcomes.length > 0 && (
                      <section className="space-y-2">
                        <h3 className="text-sm font-semibold">Changes by provider</h3>
                        <FileDiffs changes={view.outcomes} />
                      </section>
                    )}
                    {view.conflicts.map((conflict) => (
                      <SettingsRow
                        key={conflict.id}
                        title={conflict.id.replace(":", " ")}
                        description="Providers have different versions."
                        control={
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setMode({ kind: "conflict", conflict })}
                          >
                            Compare
                          </Button>
                        }
                      />
                    ))}
                    {preview &&
                      [
                        ...new Map(
                          view.hooks.map((hook) => [
                            JSON.stringify([hook.id, hook.provider]),
                            hook,
                          ]),
                        ).values(),
                      ].map((hook) => (
                        <SettingsRow
                          key={hook.id + hook.provider}
                          title={providerName(hook.provider)}
                          description={
                            approvalItem(hook.id) === "hook"
                              ? "Hook inactive until you approve it."
                              : `This ${approvalItem(hook.id)} change awaits approval.`
                          }
                          control={
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setMode({ kind: "hook", hook, token: preview.token })}
                            >
                              {`Review ${approvalItem(hook.id)}`}
                            </Button>
                          }
                        />
                      ))}
                    {manual.length > 0 && (
                      <h3 className="text-sm font-semibold">
                        {manual.length} {manual.length === 1 ? "item needs" : "items need"} manual
                        adaptation
                      </h3>
                    )}
                    {view.skips.map((skip) => (
                      <SettingsRow
                        key={skip.id + skip.provider + skip.reason}
                        title={`${providerName(skip.provider)} · ${skip.id.replace(":", " ")}${skip.server && skip.server !== "*" && skip.id.startsWith("permission:") ? ` · ${skip.server}` : ""}`}
                        description={skip.detail ?? reasons[skip.reason]}
                        control={
                          skip.source && (
                            <div className="flex flex-wrap justify-end gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busy || disabled}
                                onClick={() => void openDraft(skip)}
                              >
                                {skip.provider === "claudeCode" || skip.provider === "codex"
                                  ? "Fix with agent"
                                  : "Fix with Codex"}
                              </Button>
                              {view.enabled && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setFailed(false);
                                    setProposal("");
                                    setMode({ kind: "proposal", skip });
                                  }}
                                >
                                  Adapter or paste
                                </Button>
                              )}
                            </div>
                          )
                        }
                      />
                    ))}
                  </DialogPanel>
                  <DialogFooter>
                    {canSync && (
                      <Button
                        variant={stale ? "default" : "ghost"}
                        disabled={busy || disabled}
                        onClick={() => void act({ kind: "syncNow" })}
                      >
                        Sync now
                      </Button>
                    )}
                    {view.canUndo && (
                      <Button
                        variant="outline"
                        disabled={busy || disabled}
                        onClick={() => void act({ kind: "undo" }, { kind: "preview" })}
                      >
                        Undo last sync
                      </Button>
                    )}
                    <Button
                      variant={
                        stale && (canSync || preview?.changes.length) ? "outline" : "default"
                      }
                      onClick={() => {
                        setFailed(false);
                        setMode(null);
                      }}
                    >
                      Done
                    </Button>
                  </DialogFooter>
                </>
              )}
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </Dialog>
    </>
  );
}
