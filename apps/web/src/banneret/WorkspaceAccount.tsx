import { Link } from "@tanstack/react-router";
import { notifyAccountChange } from "./useWorkspaceClaude";
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PluginTarget,
  ServerProvider,
  WorkspaceAccountInput,
  WorkspaceAccountView,
} from "@t3tools/contracts";
import { T } from "gt-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  useEnvironmentProviders,
} from "../state/environments";

export const claudeAccountCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Manage workspace Claude account",
  tag: "banneretWorkspaces.claudeAccount",
});

export function ClaudeChoices({
  view,
  busy,
  change,
}: {
  view: WorkspaceAccountView;
  busy: boolean;
  change: (value: NonNullable<WorkspaceAccountInput["change"]>) => void;
}) {
  const [consent, setConsent] = useState<{
    view: WorkspaceAccountView;
    confirmation: string;
  } | null>(null);
  const share = consent?.view === view ? consent.confirmation : null;
  const clear = view.selected && (
    <Button
      className="self-start"
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => {
        setConsent(null);
        change({ kind: "clear" });
      }}
    >
      <T>Clear selection</T>
    </Button>
  );
  const current = view.choices.find((row) => row.instanceId === view.selected);
  const choices = current
    ? [current, ...view.choices.filter((row) => row !== current)]
    : view.choices;
  return (
    <div className="flex flex-col gap-2">
      {view.reason && (view.selected || view.choices.some((row) => row.confirmation)) && (
        <p
          role="status"
          className="rounded-md border border-warning/30 bg-warning-surface px-3 py-2"
        >
          {view.reason}
        </p>
      )}
      {!view.choices.some((row) => row.confirmation || row.instanceId === view.selected) && (
        <p>
          <T>Sign in to Claude under Manage providers on this machine, then refresh this list.</T>
        </p>
      )}
      {!current && clear}
      {choices.map((row) => {
        const selected = view.selected === row.instanceId;
        const confirmation = row.confirmation;
        return (
          <div
            key={row.instanceId}
            role="group"
            aria-label={row.label}
            className="flex flex-wrap items-center gap-2 border-t pt-2"
          >
            <span className="min-w-0 basis-40 grow wrap-anywhere">
              {row.label} · {row.login ?? <T>Sign-in unavailable</T>}
            </span>
            {selected && !view.reason && (
              <strong>
                <T>Selected</T>
              </strong>
            )}
            {row.shared && confirmation && (!selected || view.reason) && (
              <label className="flex min-w-0 items-center gap-1">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={share === confirmation}
                  onChange={(event) =>
                    setConsent(event.currentTarget.checked ? { view, confirmation } : null)
                  }
                />
                <T>Share this login with another workspace</T>
              </label>
            )}
            {confirmation && (!selected || view.reason) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || (row.shared && share !== confirmation)}
                onClick={() => {
                  setConsent(null);
                  change({
                    kind: "choose",
                    instanceId: row.instanceId,
                    confirmation,
                    share: row.shared && share === confirmation,
                  });
                }}
              >
                {selected ? <T>Confirm this account</T> : <T>Use this account</T>}
              </Button>
            )}
            {selected && clear}
          </div>
        );
      })}
    </div>
  );
}

export function ManageClaudeProviders({
  environmentId,
  providers,
  selected,
}: {
  environmentId: EnvironmentId;
  providers: readonly Pick<ServerProvider, "driver" | "instanceId" | "displayName">[];
  selected: string | null | undefined;
}) {
  const claude = providers.filter((provider) => provider.driver === "claudeAgent");
  // Without an instance Providers opens its first row, which is not a Claude one. Never guess
  // between several logins.
  const manage =
    claude.find((provider) => provider.instanceId === selected) ??
    (claude.length === 1 ? claude[0] : undefined);
  const choices = !manage && claude.length > 1;
  return (
    <>
      {(choices ? claude : [manage]).map((profile) => (
        <Link
          key={profile?.instanceId ?? "providers"}
          className="self-start max-w-full wrap-anywhere text-sm underline underline-offset-2"
          to="/settings/providers"
          search={{ environmentId, instanceId: profile?.instanceId }}
        >
          <T>Manage providers</T>
          {choices && profile && (
            <>
              {" "}
              ·{" "}
              {profile.displayName && profile.displayName !== profile.instanceId
                ? profile.displayName + " · "
                : ""}
              {profile.instanceId}
            </>
          )}
        </Link>
      ))}
    </>
  );
}

function MachineAccount({
  workspaceId,
  environmentId,
  label,
}: {
  workspaceId: PluginTarget;
  environmentId: EnvironmentId;
  label: string;
}) {
  const allowed = useAtomValue(claudeAccountCommand.permissionAtom(environmentId));
  const [view, setView] = useState<WorkspaceAccountView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const providers = useEnvironmentProviders().get(environmentId);
  if (!allowed) return null;
  async function update(change?: WorkspaceAccountInput["change"]) {
    setBusy(true);
    setFailed(false);
    try {
      const result = await runAtomCommand(appAtomRegistry, claudeAccountCommand, {
        environmentId,
        input: { workspaceId, ...(change && { change }) },
      });
      if (result._tag === "Success") {
        setView(result.value);
        if (change) notifyAccountChange();
      } else {
        setView(null);
        setFailed(true);
      }
    } catch {
      setView(null);
      setFailed(true);
    }
    setBusy(false);
  }
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="min-w-0 wrap-anywhere">{label}</strong>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void update()}
        >
          {busy ? <T>Checking…</T> : view ? <T>Refresh</T> : <T>Choose Claude account</T>}
        </Button>
      </div>
      {failed && (
        <p role="alert">
          <T>Check the workspace and sign-in on this machine, then try again.</T>
        </p>
      )}
      <ManageClaudeProviders
        environmentId={environmentId}
        providers={providers ?? []}
        selected={view?.selected}
      />
      {view && <ClaudeChoices view={view} busy={busy} change={(change) => void update(change)} />}
    </div>
  );
}

export function WorkspaceAccount({
  workspaceId,
  heldOn,
}: {
  workspaceId: PluginTarget;
  /** The machine of the held thread, listed first. */
  heldOn?: EnvironmentId | undefined;
}) {
  const connected = useConnectedEnvironmentIds().toSorted(
    (left, right) => Number(right === heldOn) - Number(left === heldOn),
  );
  const identities = useEnvironmentIdentities();
  if (!connected.length) return <p>Connect a machine to choose a Claude account.</p>;
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h3 className="font-medium">
        <T>Claude account</T>
      </h3>
      <p className="text-muted-foreground">
        <T>
          Choose which Claude login this workspace uses on each machine. Changes apply immediately.
          You can continue in the same thread after your first choice. Start a new thread if this
          one already used a different Claude login or profile.
        </T>
      </p>
      {connected.map((environmentId) => (
        <MachineAccount
          key={JSON.stringify([workspaceId, environmentId])}
          environmentId={environmentId}
          workspaceId={workspaceId}
          label={
            (identities.find((i) => i.environmentId === environmentId)?.label ?? environmentId) +
            (environmentId === heldOn ? " · this thread’s machine" : "")
          }
        />
      ))}
    </section>
  );
}
