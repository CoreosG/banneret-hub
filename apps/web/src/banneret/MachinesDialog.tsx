import { useServerConfigs } from "../state/entities";
import { MachineResources, usePoolResources } from "./ui/MachineResources";
import { WorktreeDiskLine } from "./WorktreeDiskLine";
import { useEnvironmentFeed } from "./relayFeedStore";
import type {
  BanneretRelayMachine,
  EnvironmentId,
  OrchestratorElsewhere,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { openThreadHandoffDialog } from "../state/threadHandoff";

import { Button } from "../components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../components/ui/dialog";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { CopyDetails } from "./EnterpriseWizard";
import { MachinePolicyMark, MachinePolicyNote } from "./MachinePolicyControls";
import {
  canForget,
  cleanLogin,
  differingRelayLabel,
  forgetNotice,
  machineEnrolment,
  machineListBlock,
  machineStatus,
  peerUpdateMessage,
} from "./enterprise.logic";
import { selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import {
  enrolmentRpc,
  storeEnrolmentView,
  useEnrolmentStore,
  useJoinedElsewhere,
  useEnrolmentView,
  relayKey,
} from "./enrolmentStore";
import {
  openWorkspaceDialog,
  loadEnvironmentWorkspaces,
  useWorkspacesStore,
} from "./workspacesStore";
import { useSwitchWorkspace } from "./useSwitchWorkspace";

export function MachinesPanel(props: { readonly origin: string; readonly onClose: () => void }) {
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  const missing = useEnrolmentStore((state) => state.missingStatusRpc);
  const identities = useEnvironmentIdentities();
  const views = useEnrolmentStore((state) => state.views);
  const machines = useEnrolmentStore((state) => state.machines);
  const rows = connected.map((environmentId) => ({
    environmentId,
    label:
      identities.find((entry) => entry.environmentId === environmentId)?.label ?? environmentId,
    view: views[environmentId]?.find((entry) => entry.relayOrigin === props.origin),
    known: machines[environmentId] !== undefined,
  }));
  const joined = rows.filter((row) => row.view?.state === "configured");
  const roster = joined.find((row) => row.environmentId === primary) ?? joined[0];
  const companyFeed = useEnvironmentFeed(
    roster ? { environmentId: roster.environmentId, relayOrigin: props.origin } : null,
  );
  const preset = companyFeed.team?.value?.office?.preset;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Machines</DialogTitle>
        <DialogDescription>
          Manage your connected machines for {roster?.view?.displayName ?? props.origin}.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <h3 className="mb-2 font-medium text-sm">Your machines</h3>
        <ul aria-label="Your machines" className="flex flex-col rounded-md border">
          {rows.map(({ environmentId, label, view, known }) => {
            const state = view?.state ?? (known ? "none" : "unknown");
            const update = peerUpdateMessage(
              configs.get(environmentId)?.environment.serverVersion,
              !!missing[environmentId],
            );
            const status = update ?? machineEnrolment[state];
            const share =
              view?.sharing?.share ??
              (preset === "community" ? "hidden" : preset ? "agents_only" : undefined);
            const pending = status === "Pending";
            const relayLabel = differingRelayLabel(label, view);
            return (
              <li
                key={environmentId}
                aria-label={label}
                className="flex items-center gap-2 px-2.5 py-2 not-last:border-b"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    {label}
                    {relayLabel && (
                      <span className="text-muted-foreground text-xs">
                        {" "}
                        · Joined as {relayLabel}
                      </span>
                    )}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {status}
                    {update && <span className="block">Update Banneret Hub on {label}.</span>}
                    {pending && view?.confirmCode ? ` · code ${view.confirmCode}` : ""}
                  </p>
                  {state === "configured" && (
                    <p className="text-muted-foreground text-xs">
                      {share === "agents_and_name"
                        ? "Colleagues can see your agents and this machine’s name."
                        : share === "agents_only"
                          ? "Colleagues can see your agents. The machine name is hidden."
                          : share === "hidden"
                            ? "Your agents and machine name are hidden from colleagues."
                            : "Visibility follows the office sharing default."}
                    </p>
                  )}
                  {!update && <WorktreeDiskLine environmentId={environmentId} />}
                </div>
                {pending && view && (
                  <CopyDetails target={{ environmentId, relayOrigin: props.origin }} view={view} />
                )}
                {!update && state !== "unknown" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      openWorkspaceDialog({
                        kind: state === "configured" ? "leave" : "enterprise",
                        origin: props.origin,
                        environmentId,
                      })
                    }
                  >
                    {state === "configured"
                      ? `Leave ${label}…`
                      : pending
                        ? "View join…"
                        : `Join ${label}…`}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {roster && (
          <CompanyMachines
            key={roster.environmentId}
            origin={props.origin}
            environmentId={roster.environmentId}
            primary={primary}
            onClose={props.onClose}
          />
        )}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}

function CompanyMachines(props: {
  readonly origin: string;
  readonly environmentId: EnvironmentId;
  readonly primary: EnvironmentId | null;
  readonly onClose: () => void;
}) {
  const { environmentId } = props;
  const target = { environmentId, relayOrigin: props.origin };
  const roles = useOrchestrators((state) => state.byRelay[relayKey(target)])?.elsewhere ?? [];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads which of the person's orchestrators the relay names on each machine
  useEffect(() => {
    void selectOrchestrator(
      { environmentId, relayOrigin: props.origin },
      { relayOrigin: props.origin, action: "get" },
    );
  }, [environmentId, props.origin]);
  const feed = useEnvironmentFeed(target);
  const view = useEnrolmentView(environmentId, props.origin);
  const me = view?.me;
  const outside = me?.admission === "outside";
  const pool = usePoolResources(
    target,
    feed.sections.includes("pool") && (!outside || me.permissions.includes("hub.pool")),
  );
  const [items, setItems] = useState<ReadonlyArray<BanneretRelayMachine> | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const unreachable = view?.health === "unreachable";
  // True from the moment the relay drops until a list read after it came back has landed.
  const [outdated, setOutdated] = useState(false);
  if (unreachable && !outdated) setOutdated(true);
  const stopped = machineListBlock(view?.health);
  // An unreachable relay has its own words, in the rows and in place of the list.
  const block = unreachable ? null : stopped;
  // Where the relay may still list them, only a list that failed says why.
  const refusal = block?.mayStillList && (items !== null || error === null) ? null : block;

  const showFirstPage = (result: Awaited<ReturnType<typeof enrolmentRpc.machines>>) => {
    if (result.ok) {
      setItems(result.value.items);
      setNextCursor(result.value.nextCursor);
      setError(null);
      setOutdated(false);
    } else setError(result.message);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the relay's machine list through the server when the panel opens, and again when what stops the list changes or clears
  useEffect(() => {
    if (stopped === machineListBlock("unreachable")) return;
    let current = true;
    void enrolmentRpc.machines({ environmentId, relayOrigin: props.origin }).then((result) => {
      if (!current) return;
      if (result.ok) {
        setItems(result.value.items);
        setNextCursor(result.value.nextCursor);
        setError(null);
        setOutdated(false);
      } else setError(result.message);
    });
    return () => {
      current = false;
    };
  }, [environmentId, props.origin, stopped]);

  const loadMore = async () => {
    if (nextCursor === null) return;
    const result = await enrolmentRpc.machines(target, nextCursor);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setItems((previous) => [...(previous ?? []), ...result.value.items]);
    setNextCursor(result.value.nextCursor);
  };

  const revoke = async (machineId: string) => {
    const result = await enrolmentRpc.revokeMachine(target, machineId);
    setConfirming(null);
    if (!result.ok) setError(result.message);
    else showFirstPage(await enrolmentRpc.machines(target));
  };

  return (
    <>
      <h3 className="mt-4 mb-2 font-medium text-sm">Company machines</h3>
      {error !== null ? (
        <p role="alert" className="mb-3 text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {refusal ? (
        <p role="status" className="mb-2 text-muted-foreground text-sm">
          {items === null ? "Company machines can't be listed" : "This list can't be updated"}:{" "}
          {refusal.reason}.
        </p>
      ) : null}
      {items === null ? (
        refusal ? null : (
          <p className="text-muted-foreground text-sm">
            {unreachable
              ? "The relay is unreachable. The list loads when it answers again."
              : "Loading…"}
          </p>
        )
      ) : (
        <ul aria-label="Machines" className="flex flex-col rounded-md border">
          {items
            .filter(
              (machine) =>
                !outside ||
                me.permissions.includes("hub.machinesAll") ||
                machine.ownerLogin === me.login,
            )
            .map((machine) => (
              <li
                key={machine.id}
                className="flex items-center gap-2 px-2.5 py-2 not-last:border-b"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    {machine.label}
                    {machine.thisMachine && environmentId === props.primary ? (
                      <span className="ml-1.5 text-muted-foreground text-xs">This machine</span>
                    ) : null}
                    <MachinePolicyMark machine={machine} own={view?.machinePolicy} />
                  </p>
                  <p
                    className={
                      // The unknown state is long, and cutting it off would hide when it was last seen.
                      outdated
                        ? "text-muted-foreground text-xs"
                        : "truncate text-muted-foreground text-xs"
                    }
                  >
                    {[
                      cleanLogin(machine.ownerLogin),
                      machine.kind,
                      machine.hostname,
                      machineStatus(machine, outdated),
                    ]
                      .filter((part) => part !== "")
                      .join(" \u00b7 ")}
                  </p>
                  <MachinePolicyNote
                    machine={machine}
                    own={view?.machinePolicy}
                    relayOutdated={outdated}
                  />
                  {confirming === machine.id && machine.revokedAt === undefined ? (
                    <HeldOrchestrators
                      roles={roles.filter((role) => role.machineId === machine.id)}
                      onMove={(role) => {
                        setConfirming(null);
                        props.onClose();
                        openThreadHandoffDialog({
                          environmentId: role.environmentId,
                          threadId: role.threadId,
                        });
                      }}
                    />
                  ) : null}
                  {machine.revokedAt === undefined && (
                    <MachineResources
                      target={target}
                      machineId={machine.id}
                      hostId={machine.poolHostId}
                      owner={machine.ownerLogin}
                      pool={pool}
                    />
                  )}
                </div>
                {machine.revocable && !machine.thisMachine ? (
                  <Button
                    size="xs"
                    type="button"
                    variant={confirming === machine.id ? "destructive" : "destructive-outline"}
                    onClick={() =>
                      confirming === machine.id
                        ? void revoke(machine.id)
                        : setConfirming(machine.id)
                    }
                  >
                    {confirming === machine.id ? "Remove for good" : "Remove"}
                  </Button>
                ) : null}
              </li>
            ))}
        </ul>
      )}
      {nextCursor !== null ? (
        <Button
          className="sm:mr-auto"
          type="button"
          variant="ghost"
          onClick={() => void loadMore()}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}

/** Removing a machine strands the orchestrators the relay names on it: say so, and offer to move them. */
function HeldOrchestrators(props: {
  readonly roles: ReadonlyArray<OrchestratorElsewhere>;
  readonly onMove: (role: OrchestratorElsewhere) => void;
}) {
  const [first] = props.roles;
  const connected = useConnectedEnvironmentIds();
  if (first === undefined) return null;
  const count = props.roles.length;
  return (
    <div role="alert" className="mt-1 text-warning text-xs">
      {count === 1
        ? "An orchestrator lives on this machine."
        : `${count} orchestrators live on this machine.`}{" "}
      Removing it leaves {count === 1 ? "it" : "them"} without a home.
      {connected.includes(first.environmentId) ? (
        <Button
          size="xs"
          type="button"
          variant="outline"
          className="mt-1 block"
          onClick={() => props.onMove(first)}
        >
          Move them first
        </Button>
      ) : null}
    </div>
  );
}

export function LeavePanel(props: {
  readonly switchAccount: boolean;
  readonly selectedId: EnvironmentId | undefined;
  readonly origin: string;
  readonly onClose: () => void;
}) {
  const primary = usePrimaryEnvironmentId();
  const environmentId = props.selectedId ?? primary;
  const identities = useEnvironmentIdentities();
  const label =
    identities.find((entry) => entry.environmentId === environmentId)?.label ?? environmentId;
  const keepWorkspace = useJoinedElsewhere(environmentId, props.origin);
  const view = useEnrolmentView(environmentId, props.origin);
  const switchWorkspace = useSwitchWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const company = view?.displayName ?? "the company";
  const notice = forgetNotice(view);

  const leave = async (mode: "revoke" | "forget") => {
    if (environmentId === null) return;
    setBusy(true);
    const result = await enrolmentRpc.leave(
      { environmentId, relayOrigin: props.origin },
      mode,
      keepWorkspace,
    );
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    storeEnrolmentView(environmentId, result.value);
    if (!keepWorkspace && useWorkspacesStore.getState().activeId === view?.workspaceId)
      switchWorkspace(null);
    void loadEnvironmentWorkspaces(environmentId);
    if (props.switchAccount)
      openWorkspaceDialog({ kind: "enterprise", environmentId, origin: props.origin });
    else props.onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Leave {company}</DialogTitle>
        <DialogDescription>
          Leaving revokes access to {company} on {label}.{" "}
          {keepWorkspace
            ? "Your other machines keep the workspace."
            : "Its projects return to Default."}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {error !== null ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
        {notice !== null ? <p className="mt-2 text-muted-foreground text-sm">{notice}</p> : null}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          Cancel
        </Button>
        {canForget(view) ? (
          <Button
            type="button"
            variant="destructive-outline"
            disabled={busy}
            onClick={() => void leave("forget")}
          >
            Forget this machine here
          </Button>
        ) : null}
        <Button
          type="button"
          variant="destructive"
          disabled={busy}
          onClick={() => void leave("revoke")}
        >
          Leave
        </Button>
      </DialogFooter>
    </>
  );
}
