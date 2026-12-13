import { useFeature, useProjectBoardActions, useRelayFeature } from "./featuresStore";
// Banneret Hub: Take, Release, Finish and Withdraw for one task, the Release dialog, the machine picker,
// and the line that says how the last change went. Every button follows the server's `leases.check`
// answer from the machine the route picked; nothing here decides who may do what.
import type { EnvironmentId, ProjectLeaseSelection, TaskLeaseStatus } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { OfferButton } from "./chat/HandoffCards";
import { Ending } from "./chat/AgentAskCards";
import { handoffProblem } from "./chat/askEnding";
import { chatRpc, useChatRead } from "./chat/client";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { cn, randomUUID } from "../lib/utils";
import {
  chooseReason,
  emptyReleaseForm,
  NOTE_MAX_BYTES,
  noteBytes,
  OTHER_TEXT_MAX,
  otherTextLength,
  releaseFormProblem,
  releaseReasonOptions,
  type ListedReasons,
  releaseForOther,
  retryLeaseLabel,
  withdrawLabel,
  hasLeftoverAssignment,
  releaseInput,
  releaseNote,
  type ReleaseForOther,
  type ReleaseForm,
} from "./lease.logic";
import { MachineResources, usePoolResources } from "./ui/MachineResources";
import { useEnvironmentFeed, useReleaseReasons } from "./relayFeedStore";
import { useEnrolmentView, useEnrolmentStore, type RelayTarget, relayKey } from "./enrolmentStore";
import "./lease.css";
import { chooseLeaseMachine } from "./leaseMachineStore";
import type { LeaseMachine, LeaseRoute } from "./leaseRoute.logic";
import {
  checkLease,
  leaseRpc,
  openLeaseConfirm,
  openReleaseDialog,
  runLease,
  type BoardLeaseContext,
  useLeaseConfirmStore,
  useLeaseEntry,
  useReleaseDialogStore,
  type LeaseEntry,
  type LeaseOperation,
} from "./leaseStore";
import { sandboxHandoff } from "./orchestratorStore";
import { TakeChoiceFields } from "./TakeChoiceFields";
import { draftFrom, TAKE_WORDS, toChoice, type TakeDraft } from "./takeChoice.logic";
import { toneProps } from "./ui/tokens";

const RUNNING_WORDS: Readonly<Record<LeaseOperation, string>> = {
  take: "Taking… confirming who claimed first.",
  takeover: "Posting the takeover notice…",
  release: "Releasing…",
  finish: "Retrying…",
  withdraw: "Withdrawing…",
};

/** The machine a ready route runs on, or null when it cannot run. */
export const routeMachine = (route: LeaseRoute): LeaseMachine | null =>
  route.kind === "ready" ? route.chosen : null;

function useTakeoverEnabled(target: RelayTarget, environmentId: EnvironmentId | null) {
  const feed = useEnvironmentFeed(target);
  const workspaceId = useEnrolmentView(environmentId, target.relayOrigin)?.workspaceId ?? null;
  const enabled = useFeature(environmentId, workspaceId, "leaseTakeover");
  return feed.leaseTakeover === true && enabled;
}

/**
 * Reads the lease when the task is shown, on the route's machine; the tracker may have changed since
 * the last read. Picking another machine reads again there.
 */
export function useLeaseCheck(
  target: RelayTarget,
  taskId: string,
  machine: LeaseMachine | null,
  enabled: boolean,
  boardRevision?: string,
  project?: ProjectLeaseSelection,
): LeaseEntry | undefined {
  const featureOn = useRelayFeature(target.environmentId, target.relayOrigin, "tasksAndLeases");
  const entry = useLeaseEntry(target, taskId);
  const { environmentId, relayOrigin } = target;
  // Compared field by field: a new object for the same machine and issue must not read again.
  const on = machine?.environmentId ?? null;
  const label = machine?.label ?? "";
  const tracker = machine?.ref.tracker ?? null;
  const host = machine?.ref.host ?? null;
  const scope = machine?.ref.scope ?? "";
  const key = machine?.ref.key ?? "";
  const boardTaskId = machine?.ref.taskId;
  const boardId = project?.boardId;
  const itemId = project?.itemId;
  const draftRepository = project?.draftRepository;
  const currentMachine =
    machine && project ? { ...machine, ref: { ...machine.ref, projectBoard: project } } : machine;
  const takeoverEnabled = useTakeoverEnabled(target, on);
  const revision = takeoverEnabled ? boardRevision : undefined;
  const previousRevision = useRef(revision);
  const refreshBoardLease = useEffectEvent(() => {
    if (enabled && currentMachine)
      void checkLease(target, taskId, currentMachine, { keepNotice: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the tracker's lease when the task is shown
  useEffect(() => {
    if (!featureOn || !enabled || on === null || tracker === null || host === null) return;
    void checkLease({ environmentId, relayOrigin }, taskId, {
      environmentId: on,
      label,
      ref: {
        tracker,
        host,
        scope,
        key,
        ...(boardTaskId === undefined ? {} : { taskId: boardTaskId }),
        ...(boardId &&
          itemId && {
            projectBoard: {
              boardId,
              itemId,
              ...(draftRepository && { draftRepository }),
            },
          }),
      },
    });
  }, [
    environmentId,
    relayOrigin,
    taskId,
    enabled,
    featureOn,
    on,
    label,
    tracker,
    host,
    scope,
    key,
    boardTaskId,
    boardId,
    itemId,
    draftRepository,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows changes to the board's takeover status
  useEffect(() => {
    const changed = previousRevision.current !== revision;
    previousRevision.current = revision;
    if (featureOn && changed && revision !== undefined) refreshBoardLease();
  }, [featureOn, revision]);
  const deadline = takeoverEnabled ? entry?.status?.takeover?.deadline : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the tracker when a posted notice reaches its deadline
  useEffect(() => {
    if (!featureOn || !enabled || !deadline || on === null || tracker === null || host === null)
      return;
    const at = Date.parse(deadline);
    if (!Number.isFinite(at)) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const remaining = at - Date.now();
      if (remaining > 0) {
        timer = setTimeout(refresh, Math.min(remaining, 2_147_483_647));
        return;
      }
      void checkLease({ environmentId, relayOrigin }, taskId, {
        environmentId: on,
        label,
        ref: {
          tracker,
          host,
          scope,
          key,
          ...(boardTaskId === undefined ? {} : { taskId: boardTaskId }),
        },
      });
    };
    timer = setTimeout(refresh, Math.max(0, Math.min(at - Date.now(), 2_147_483_647)));
    return () => clearTimeout(timer);
  }, [
    enabled,
    deadline,
    featureOn,
    on,
    tracker,
    host,
    environmentId,
    relayOrigin,
    taskId,
    label,
    scope,
    key,
    boardTaskId,
  ]);
  if (!featureOn) return undefined;
  return !takeoverEnabled && entry?.status?.actions.takeover
    ? {
        ...entry,
        status: { ...entry.status, actions: { ...entry.status.actions, takeover: false } },
      }
    : entry;
}

/**
 * Starts an operation from a button or menu item. Take asks which machine when several qualify; finish
 * and withdraw ask only when the machine holding the claim is not known; release opens its dialog.
 */
export function startLease(
  props: {
    readonly target: RelayTarget;
    readonly taskId: string;
    readonly title: string;
    readonly route: Extract<LeaseRoute, { kind: "ready" }>;
    readonly openDestination?: boolean;
    readonly project?: BoardLeaseContext | undefined;
    readonly triggerId?: string | undefined;
    /** With "release": the claim is someone else's. */
    readonly forOther?: ReleaseForOther | undefined;
  },
  operation: LeaseOperation,
): void {
  const { target, taskId, title, route } = props;
  if (operation === "release") {
    openReleaseDialog({
      relay: target,
      project: props.project,
      taskId,
      title,
      machines: route.machines,
      chosen: route.chosen,
      held: route.held,
      forOther: props.forOther,
    });
    return;
  }
  const ask =
    operation === "takeover" || operation === "take" || (route.machines.length > 1 && !route.held);
  if (ask) {
    openLeaseConfirm({
      relay: target,
      project: props.project,
      taskId,
      title,
      operation,
      source: route.source,
      triggerId: props.triggerId,
      openDestination: props.openDestination,
      machines: operation === "takeover" ? [route.chosen] : route.machines,
      chosen: route.chosen,
    });
    return;
  }
  void runLease(
    target,
    taskId,
    route.chosen,
    operation,
    undefined,
    undefined,
    operation === "finish" ? props.project?.selection : undefined,
  );
}

/** "Take on dev-server" with one machine; "Take…" when the next step asks which. */
export function takeLabel(
  route: Extract<LeaseRoute, { kind: "ready" }>,
  continues: boolean,
  sandboxRequired = false,
) {
  const verb = continues ? "Continue" : "Take";
  return sandboxRequired || route.machines.length > 1
    ? `${verb}…`
    : `${verb} on ${route.chosen.label}`;
}

function ClaimAccount({
  machine,
  relayOrigin,
  entry,
}: {
  machine: LeaseMachine;
  relayOrigin: string;
  entry?: LeaseEntry | undefined;
}) {
  const { environmentId, ref } = machine;
  const { tracker, host, scope, key, taskId } = ref;
  const known = entry?.statusOn === environmentId ? entry.status : null;
  const [answer, setAnswer] = useState<TaskLeaseStatus | null>(null);
  const status = known ?? answer;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the viewer through this machine and this issue's credential
  useEffect(() => {
    if (known) return;
    let current = true;
    void leaseRpc
      .check(
        { environmentId, relayOrigin },
        { tracker, host, scope, key, ...(taskId && { taskId }) },
      )
      .then((result) => {
        if (current) setAnswer(result.ok ? result.value : null);
      });
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin, tracker, host, scope, key, taskId, known]);
  return (
    <span className="block text-muted-foreground text-xs">
      {status?.viewer ? (
        <>
          Claims as <strong>{status.viewer}</strong> on {machine.label}
        </>
      ) : taskId ? (
        (status?.detail ?? `Uses your sign-in on ${machine.label}`)
      ) : (
        `Tracker login on ${machine.label}: Not available`
      )}
      {!taskId && status?.availability === "wrong-account" && (
        <span className="block text-warning">{status.detail}</span>
      )}
    </span>
  );
}

/** Switches the machine checks and operations run on, while several qualify and none holds the claim. */
function MachineSwitcher(props: {
  readonly entry: LeaseEntry | undefined;
  readonly relayOrigin: string;
  readonly route: Extract<LeaseRoute, { kind: "ready" }>;
  readonly disabled?: boolean;
}) {
  const { route } = props;
  if (route.machines.length < 2 || route.held) return null;
  return (
    <Menu>
      <MenuTrigger
        disabled={props.disabled}
        render={
          <button
            type="button"
            data-testid="lease-machine-switcher"
            aria-label={`Machine: ${route.chosen.label}`}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground text-xs outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        On {route.chosen.label}
        <ChevronDownIcon aria-hidden className="size-3" />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4}>
        {route.machines.map((machine) => (
          <MenuItem
            key={machine.environmentId}
            onClick={() =>
              chooseLeaseMachine(props.relayOrigin, machine.ref, machine.environmentId)
            }
          >
            <span>
              {machine.label}
              <ClaimAccount entry={props.entry} machine={machine} relayOrigin={props.relayOrigin} />
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/** The machines a take or release may run on, as radio buttons. */
function MachinePicker(props: {
  readonly entry?: LeaseEntry | undefined;
  readonly target?: RelayTarget | undefined;
  readonly machines: ReadonlyArray<LeaseMachine>;
  readonly value: EnvironmentId;
  readonly onChange: (machine: LeaseMachine) => void;
}) {
  const feed = useEnvironmentFeed(props.target ?? null);
  const pool = usePoolResources(props.target ?? null, feed.sections.includes("pool"));
  const machines = useEnrolmentStore((s) => s.machines);
  const views = useEnrolmentStore((s) => s.views);
  return (
    <fieldset className="flex flex-col gap-2" data-testid="lease-machine-picker">
      <legend className="mb-2 font-medium text-sm">Machine</legend>
      <RadioGroup
        aria-label="Machine"
        value={props.value}
        onValueChange={(value) => {
          const machine = props.machines.find((candidate) => candidate.environmentId === value);
          if (machine !== undefined) props.onChange(machine);
        }}
      >
        {props.machines.map((machine) => (
          <div key={machine.environmentId}>
            <label className="flex items-center gap-2 text-sm">
              <Radio value={machine.environmentId} />
              {machine.label}
            </label>
            {props.target && (
              <ClaimAccount
                entry={props.entry}
                machine={machine}
                relayOrigin={props.target.relayOrigin}
              />
            )}
            {props.target && (
              <MachineResources
                target={props.target}
                selected={machine.environmentId}
                hostId={machines[machine.environmentId]?.poolHostId}
                owner={
                  views[machine.environmentId]?.find(
                    (v) => v.relayOrigin === props.target?.relayOrigin,
                  )?.me?.login
                }
                pool={pool}
              />
            )}
          </div>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

const CONFIRM_WORDS = {
  take: { title: "Take task", action: "Take", running: "Taking…" },
  takeover: { title: "Request a takeover", action: "Post notice", running: "Posting…" },
  finish: { title: "Retry the tracker update", action: "Retry update", running: "Retrying…" },
  withdraw: { title: "Withdraw your claim", action: "Withdraw", running: "Withdrawing…" },
} as const;

/** Asks which machine a take, finish or withdraw runs on. Mounted once, beside the Task dialog. */
export function LeaseConfirmHost() {
  const target = useLeaseConfirmStore((state) => state.target);
  const on = useRelayFeature(
    target?.relay.environmentId,
    target?.relay.relayOrigin,
    "tasksAndLeases",
  );
  const projectActionsOn = useProjectBoardActions(target?.relay);
  if (target === null || !on || (target.project && !projectActionsOn)) return null;
  return (
    <LeaseConfirmDialog
      key={`${relayKey(target.relay)}\u0000${target.taskId}\u0000${target.operation}`}
    />
  );
}

function LeaseConfirmDialog() {
  const target = useLeaseConfirmStore((state) => state.target)!;
  const navigate = useNavigate();
  const entry = useLeaseEntry(target.relay, target.taskId);
  const [machine, setMachine] = useState<LeaseMachine>(target.chosen);
  const workspaceId =
    useEnrolmentView(machine.environmentId, target.relay.relayOrigin)?.workspaceId ?? null;
  const orchestrators = useFeature(machine.environmentId, workspaceId, "orchestrators");

  // The choice the dialog opens on is the last one used in this workspace on the selected machine, which
  // that machine keeps; picking another machine reads that machine's own. A session that is not the
  // person's own is told so, and is offered no choices.
  const last = useChatRead(
    async () => {
      const answer = await leaseRpc.takeChoice({
        ...target.relay,
        environmentId: machine.environmentId,
      });
      return { environmentId: machine.environmentId, value: answer.ok ? answer.value : null };
    },
    `${machine.environmentId}\u0000${relayKey(target.relay)}`,
  );
  const remembered = last.value?.environmentId === machine.environmentId ? last.value.value : null;
  const person = remembered?.person !== false;
  const lastChoice = remembered?.last ?? null;
  const [picked, setPicked] = useState<TakeDraft | null>(null);
  const choice = picked ?? draftFrom(lastChoice, orchestrators);
  const justClaim = choice.kind === "claim_only";
  const feed = useEnvironmentFeed(target.relay);
  const sandboxRequired = !!feed.pool && ["take", "takeover"].includes(target.operation);
  const sharedMachines = useRelayFeature(
    target.relay.environmentId,
    target.relay.relayOrigin,
    "sharedMachines",
  );
  const canBookSandbox =
    !target.project?.selection.draftRepository &&
    orchestrators &&
    target.operation === "take" &&
    !target.handoffId &&
    target.source === undefined &&
    sharedMachines &&
    feed.sections.includes("pool") &&
    (sandboxRequired || !justClaim);
  const [requestId] = useState(randomUUID);
  const [sending, setSending] = useState(false);
  const [destination, setDestination] = useState<Awaited<ReturnType<typeof sandboxHandoff>>>(null);
  const takeoverEnabled = useTakeoverEnabled(target.relay, machine.environmentId);
  const takeoverOff = target.operation === "takeover" && !takeoverEnabled;
  const words = CONFIRM_WORDS[target.operation];
  const draft = target.project?.selection.draftRepository;
  const showChoices =
    person && !sandboxRequired && !draft && (target.operation === "take" || !!target.handoffId);
  const triggerId = target.triggerId;
  const [problem, setProblem] = useState<ReturnType<typeof handoffProblem> | null>(null);
  const confirm = async () => {
    if (takeoverOff || sandboxRequired) return;
    if (target.handoffId) {
      const sent = showChoices ? toChoice(choice, machine.environmentId) : undefined;
      if (sent === null || (sent?.kind === "send_to_orchestrator" && !orchestrators)) return;
      setSending(true);
      try {
        await chatRpc.run(
          { ...target.relay, environmentId: machine.environmentId },
          { kind: "acceptHandoff", id: target.handoffId, ...(sent && { choice: sent }) },
        );
        chooseLeaseMachine(target.relay.relayOrigin, machine.ref, machine.environmentId);
        openLeaseConfirm(null);
      } catch (e) {
        setProblem(handoffProblem(e));
      }
      setSending(false);
      return;
    }
    openLeaseConfirm(null);
    if (target.operation === "take")
      chooseLeaseMachine(target.relay.relayOrigin, machine.ref, machine.environmentId);
    const answer = await runLease(
      target.relay,
      target.taskId,
      machine,
      target.operation,
      undefined,
      showChoices && target.operation === "take" && toChoice(choice, machine.environmentId)
        ? { taskId: target.taskId, choice: toChoice(choice, machine.environmentId)! }
        : undefined,
      target.operation === "take" || target.operation === "finish"
        ? target.project?.selection
        : undefined,
    );
    const destination = answer.ok ? answer.value.destination : undefined;
    if (target.openDestination && (destination?.kind === "sent" || destination?.kind === "started"))
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: machine.environmentId, threadId: destination.threadId },
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) openLeaseConfirm(null);
      }}
    >
      <DialogPopup
        className="max-w-md"
        data-testid="lease-confirm-dialog"
        finalFocus={triggerId ? () => document.getElementById(triggerId) : undefined}
      >
        <DialogHeader>
          <DialogTitle>{draft ? "Create issue and take" : words.title}</DialogTitle>
          <DialogDescription className="break-words">{target.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {draft && !sandboxRequired && (
            <p className="text-sm text-muted-foreground">
              Create an issue in <strong>{draft}</strong> and take it using your tracker login,{" "}
              <strong>{target.project?.login}</strong>, on {machine.label}.
            </p>
          )}
          {target.operation === "take" && target.project?.takeStatus && (
            <p className="text-sm text-muted-foreground">
              Set the tracker status to {target.project.takeStatus}.
            </p>
          )}
          {target.operation === "takeover" && (
            <p className="text-sm text-muted-foreground">
              The current holder can end the request by commenting or releasing the task before the
              deadline. If they do neither, the claim passes to you.
            </p>
          )}
          {sandboxRequired && (
            <p className="text-sm text-muted-foreground">
              {canBookSandbox
                ? "This company requires a sandbox for this task."
                : "This company requires a sandbox, but sandbox booking is unavailable for this task here."}
            </p>
          )}
          {!sandboxRequired && (
            <MachinePicker
              entry={entry}
              target={target.operation === "take" && !draft ? target.relay : undefined}
              machines={target.machines}
              value={machine.environmentId}
              onChange={(next) => {
                setMachine(next);
                setPicked(null);
              }}
            />
          )}

          {target.handoff && (
            <section
              aria-label="Hand-off note"
              className="grid gap-1 rounded-md bg-muted/60 px-3 py-2 text-xs"
            >
              <p className="font-semibold">Hand-off note</p>
              <p>
                <strong>Goal</strong> {target.handoff.note.goal}
              </p>
              <p>
                <strong>Done</strong> {target.handoff.note.done}
              </p>
              <p>
                <strong>Next</strong> {target.handoff.note.next}
              </p>
            </section>
          )}
          {showChoices && (
            <TakeChoiceFields
              draft={choice}
              onChange={setPicked}
              last={lastChoice?.kind ?? null}
              sendOffered={orchestrators}
              environmentId={machine.environmentId}
              machineLabel={machine.label}
              workspaceName={null}
              branch={target.handoff?.branch ?? null}
              disabled={sending}
            />
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => openLeaseConfirm(null)}>
            Cancel
          </Button>
          {canBookSandbox &&
            (destination ? (
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId: target.relay.environmentId, threadId: destination.id }}
              >
                Open {destination.title}
              </Link>
            ) : (
              <Button
                variant={sandboxRequired ? "default" : "outline"}
                disabled={sending}
                onClick={async () => {
                  setSending(true);
                  setDestination(
                    await sandboxHandoff(target.relay, target.taskId, requestId).finally(() =>
                      setSending(false),
                    ),
                  );
                }}
              >
                A new sandbox
              </Button>
            ))}
          {!sandboxRequired && (
            <Button
              disabled={
                takeoverOff ||
                sending ||
                !!destination ||
                (showChoices && toChoice(choice, machine.environmentId) === null)
              }
              onClick={confirm}
            >
              {draft
                ? "Create issue and take"
                : showChoices
                  ? target.handoffId
                    ? `Accept and ${TAKE_WORDS[choice.kind].button.toLowerCase()}`
                    : TAKE_WORDS[choice.kind].button
                  : target.operation === "takeover"
                    ? words.action
                    : `${words.action} on ${machine.label}`}
            </Button>
          )}
          {problem && (
            <div role="alert">
              <Ending {...problem} />
            </div>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** The status shown with the controls: the check's own one-line reason when take and release are off. */
function unavailableLine(status: TaskLeaseStatus): string | null {
  if (status.availability === "available") return null;
  return status.detail ?? "Take and release are off for this task.";
}

/** What the person should know about the lease beyond the buttons, or null. */
function situationLine(status: TaskLeaseStatus): string | null {
  const lease = status.lease;
  const viewer = status.viewer?.toLowerCase() ?? "";
  if (status.takeover) {
    const { by, deadline } = status.takeover;
    const when = new Date(deadline).toLocaleString();
    return lease?.holder.toLowerCase() === viewer
      ? `${by} requested a takeover. Comment or release the task before ${when} to end the request.`
      : `${by} requested a takeover. It transfers after ${when} if the holder does not respond.`;
  }
  if (lease === null || viewer === "") return null;
  const mine = (login: string) => login.toLowerCase() === viewer;
  if (hasLeftoverAssignment(status)) {
    return `${lease.holder} holds this task. You withdrew your claim but are still assigned.`;
  }
  if (lease.state === "conflict" && !mine(lease.holder) && lease.claimants.some(mine)) {
    return `${lease.holder} took it first. Withdraw your claim.`;
  }
  if (lease.state === "incomplete" && mine(lease.holder)) {
    if (!status.actions.finish) return "The tracker only saved part of the change.";
    if (lease.claimants.length === 0)
      return "Your release was recorded. Retry to clear the assignment and claim label.";
    return status.actions.withdraw
      ? "The tracker only saved part of your claim. Retry to keep it, or withdraw it."
      : "The tracker only saved part of your claim. Retry to keep it.";
  }
  return null;
}

/** The buttons for the task header. Nothing shows until the check answers. */
export function LeaseButtons(props: {
  readonly target: RelayTarget;
  readonly taskId: string;
  readonly title: string;
  readonly route: Extract<LeaseRoute, { kind: "ready" }>;
  readonly entry: LeaseEntry | undefined;
  readonly project?: BoardLeaseContext | undefined;
  /** The last holder left notes for whoever continues: Take reads "Continue". */
  readonly continues: boolean;
}) {
  const enabled = useRelayFeature(
    props.target.environmentId,
    props.target.relayOrigin,
    "tasksAndLeases",
  );
  const sandboxRequired = !!useEnvironmentFeed(props.target).pool;
  if (!enabled) return null;
  const { entry } = props;
  const running = entry?.phase.kind === "running" ? entry.phase.operation : null;
  const switchable = props.route.machines.length > 1 && !props.route.held;
  // The switcher stays while the chosen machine's check failed, so another machine can be picked.
  if (entry?.status == null) {
    return switchable ? (
      <div className="flex shrink-0 flex-wrap items-center gap-2" data-testid="lease-buttons">
        <MachineSwitcher
          entry={entry}
          relayOrigin={props.target.relayOrigin}
          route={props.route}
          disabled={running !== null}
        />
      </div>
    ) : null;
  }
  const status = entry.status;
  // While a check runs the buttons still show the last answer, so they wait for the new one.
  const disabled = running !== null || status.busy || entry.phase.kind === "checking";
  const run = (operation: LeaseOperation) => startLease(props, operation);
  const forOther = releaseForOther(status);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2" data-testid="lease-buttons">
      {(!sandboxRequired || !status.actions.take) && (
        <MachineSwitcher
          entry={entry}
          relayOrigin={props.target.relayOrigin}
          route={props.route}
          disabled={disabled}
        />
      )}
      {status.actions.take ? (
        <Button size="sm" disabled={disabled} onClick={() => run("take")}>
          {running === "take"
            ? "Taking…"
            : takeLabel(props.route, props.continues, sandboxRequired)}
        </Button>
      ) : null}
      {status.actions.takeover && (
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => run("takeover")}>
          Request takeover…
        </Button>
      )}
      {status.actions.release && props.route.source === undefined && (
        <OfferButton
          target={{ ...props.target, environmentId: props.route.chosen.environmentId }}
          taskId={props.taskId}
        />
      )}
      {status.actions.release ? (
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => run("release")}>
          {running === "release" ? "Releasing…" : "Release…"}
        </Button>
      ) : null}
      {forOther && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => startLease({ ...props, forOther }, "release")}
        >
          {running === "release" ? "Releasing…" : `Release for ${forOther.holder}…`}
        </Button>
      )}
      {status.actions.finish ? (
        <Button size="sm" disabled={disabled} onClick={() => run("finish")}>
          {running === "finish" ? "Retrying…" : retryLeaseLabel(status)}
        </Button>
      ) : null}
      {status.actions.withdraw ? (
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => run("withdraw")}>
          {running === "withdraw" ? "Withdrawing…" : withdrawLabel(status)}
        </Button>
      ) : null}
    </div>
  );
}

/** A one-shot bar over the 10 s read-back; it runs once and stops, so it never repaints forever. */
function ReadBackBar() {
  return (
    <span
      aria-hidden
      data-slot="read-back-bar"
      className="block h-1 w-full overflow-hidden rounded-full bg-accent"
    >
      <span
        className="block h-full w-full origin-left rounded-full bg-primary"
        data-lease-readback
      />
    </span>
  );
}

/** How the last change went, what is running, or why take and release are off. */
export function LeaseNoticeLine(props: {
  readonly entry: LeaseEntry | undefined;
  readonly className?: string;
  /** The company source that owns tasks, by title; it needs no read-back wait. */
  readonly source?: string | undefined;
}) {
  const entry = props.entry;
  if (entry === undefined) return null;
  if (entry.phase.kind === "running") {
    return (
      <div
        role="status"
        data-testid="lease-progress"
        data-operation={entry.phase.operation}
        className={cn("flex flex-col gap-1 text-muted-foreground text-xs", props.className)}
      >
        <span>
          {props.source === undefined
            ? RUNNING_WORDS[entry.phase.operation]
            : `Waiting for ${props.source}…`}
        </span>
        {entry.phase.operation === "take" && props.source === undefined ? <ReadBackBar /> : null}
      </div>
    );
  }
  const status = entry.status;
  const lines: Array<{
    readonly key: string;
    readonly text: string;
    readonly tone: "ok" | "warn" | "error" | "muted";
  }> = [];
  if (entry.notice !== null) {
    lines.push({ key: "notice", text: entry.notice.message, tone: entry.notice.tone });
  }
  if (status !== null) {
    const situation = situationLine(status);
    if (situation !== null && situation !== entry.notice?.message) {
      lines.push({ key: "situation", text: situation, tone: "warn" });
    }
    if (status.busy && entry.phase.kind === "settled") {
      lines.push({
        key: "busy",
        text: "Another change to this task is running on this server.",
        tone: "muted",
      });
    }
    const unavailable = unavailableLine(status);
    if (unavailable !== null) lines.push({ key: "off", text: unavailable, tone: "muted" });
  }
  if (lines.length === 0) return null;
  return (
    <div
      className={cn("flex flex-col gap-0.5 text-xs", props.className)}
      data-testid="lease-notice"
    >
      {lines.map((line) => (
        <p
          key={line.key}
          role={line.tone === "error" ? "alert" : "status"}
          data-lease-line={line.key}
          className={cn("break-words", line.tone === "muted" && "text-muted-foreground")}
          {...(line.tone === "muted" ? {} : toneProps(line.tone, "fg"))}
        >
          {line.text}{" "}
          {line.key === "notice" && entry.notice?.destination && (
            <Link to="/$environmentId/$threadId" params={entry.notice.destination}>
              Open the chat
            </Link>
          )}
        </p>
      ))}
    </div>
  );
}

function Counter(props: { readonly used: number; readonly max: number; readonly unit: string }) {
  const over = props.used > props.max;
  return (
    <span
      data-testid={`counter-${props.unit}`}
      className={cn("tabular-nums text-xs", over ? undefined : "text-muted-foreground")}
      {...(over ? toneProps("error", "fg") : {})}
    >
      {props.used} / {props.max} {props.unit}
    </span>
  );
}

function ReleaseFormBody(props: {
  readonly form: ReleaseForm;
  readonly reasons: ListedReasons;
  readonly onChange: (form: ReleaseForm) => void;
}) {
  const id = useId();
  const { form } = props;
  const options = releaseReasonOptions(props.reasons);
  const set = (patch: Partial<ReleaseForm>) => props.onChange({ ...form, ...patch });
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium text-sm">Reason</legend>
        <RadioGroup
          aria-label="Reason"
          value={form.reason ?? ""}
          onValueChange={(value) => {
            const option = options.find((candidate) => candidate.id === value);
            if (option !== undefined) props.onChange(chooseReason(form, option));
          }}
        >
          {options.map((option) => (
            <label key={option.id} className="flex items-center gap-2 text-sm">
              <Radio value={option.id} />
              {option.label}
            </label>
          ))}
        </RadioGroup>
        {form.reason === "other" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-other`}>Why</Label>
            <Input
              id={`${id}-other`}
              value={form.otherText}
              placeholder="One line, for example: not needed after the redesign"
              onChange={(event) => set({ otherText: event.target.value.replace(/[\r\n]/g, " ") })}
            />
            <Counter
              used={otherTextLength(form.otherText)}
              max={OTHER_TEXT_MAX}
              unit="characters"
            />
          </div>
        ) : null}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium text-sm">Note for whoever continues (optional)</legend>
        {(
          [
            ["goal", "Goal"],
            ["done", "Done"],
            ["next", "Next"],
          ] as const
        ).map(([field, label]) => (
          <div key={field} className="grid grid-cols-[48px_1fr] items-start gap-2">
            <span className="pt-1.5">
              <Label htmlFor={`${id}-${field}`}>{label}</Label>
            </span>
            <Textarea
              id={`${id}-${field}`}
              rows={1}
              value={form[field]}
              onChange={(event) => set({ [field]: event.target.value })}
            />
          </div>
        ))}
        <span className="self-end">
          <Counter used={noteBytes(form)} max={NOTE_MAX_BYTES} unit="bytes" />
        </span>
      </fieldset>
      <label className="flex items-start gap-3">
        <Switch
          checked={form.freeToContinue}
          onCheckedChange={(checked) => set({ freeToContinue: checked })}
          aria-label="Free to continue"
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-sm">Free to continue</span>
          <span className="text-muted-foreground text-xs">
            Shows this task at the top of Free, with your note, for anyone to pick up.
          </span>
        </span>
      </label>
    </div>
  );
}

/** The Release dialog for the task in `useReleaseDialogStore`. Mounted once, beside the Task dialog. */
export function ReleaseDialogHost() {
  const target = useReleaseDialogStore((state) => state.target);
  const on = useRelayFeature(
    target?.relay.environmentId,
    target?.relay.relayOrigin,
    "tasksAndLeases",
  );
  const projectActionsOn = useProjectBoardActions(target?.relay);
  if (target === null || !on || (target.project && !projectActionsOn)) return null;
  return <ReleaseDialog key={`${relayKey(target.relay)}\u0000${target.taskId}`} />;
}

function ReleaseDialog() {
  const target = useReleaseDialogStore((state) => state.target)!;
  const entry = useLeaseEntry(target.relay, target.taskId);
  const [form, setForm] = useState<ReleaseForm>(emptyReleaseForm);
  const reasons = useReleaseReasons(target.relay);
  const [machine, setMachine] = useState<LeaseMachine>(target.chosen);
  const pick = !target.held && target.machines.length > 1;
  const [failure, setFailure] = useState<string | null>(null);
  const running = entry?.phase.kind === "running";
  // After a failed write the store checks again. A new claim by the same holder
  // still needs a new decision. Keep retries available if the tracker could not be checked.
  const checked = entry?.statusOn === machine.environmentId ? entry.status : null;
  const offered = checked?.actions.delegatedRelease;
  const stale =
    target.forOther !== undefined &&
    checked?.availability === "available" &&
    (offered?.claim !== target.forOther.claim || offered.holderId !== target.forOther.holderId);
  if (stale) {
    const draft = [form.otherText.trim(), releaseNote(form)].filter(Boolean).join("\n");
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) openReleaseDialog(null);
        }}
      >
        <DialogPopup className="max-w-lg" data-testid="release-dialog">
          <DialogHeader>
            <DialogTitle>Release unavailable</DialogTitle>
            <DialogDescription className="break-words">{target.title}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <p role="alert" className="text-sm break-words">
              You can no longer release this claim for {target.forOther.holder}. Check the current
              owner before trying again.
            </p>
            {draft && (
              <div className="space-y-1 text-sm">
                <p className="text-muted-foreground">Copy your note before closing</p>
                <p className="select-text whitespace-pre-wrap break-words">{draft}</p>
              </div>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => openReleaseDialog(null)}>Close</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    );
  }
  const problem = releaseFormProblem(form, reasons);
  const send = async () => {
    if (form.reason === null || problem !== null) return;
    setFailure(null);
    const answer = await runLease(
      target.relay,
      target.taskId,
      machine,
      "release",
      releaseInput({ ...form, reason: form.reason }, target.forOther),
      undefined,
      target.project?.selection,
    );
    if (answer.ok) openReleaseDialog(null);
    else setFailure(answer.message);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running) openReleaseDialog(null);
      }}
    >
      <DialogPopup className="max-w-lg" data-testid="release-dialog">
        <DialogHeader>
          <DialogTitle>
            {target.forOther ? `Release for ${target.forOther.holder}` : "Release task"}
          </DialogTitle>
          <DialogDescription className="break-words">{target.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {target.forOther && (
            <p className="mb-3 text-sm text-muted-foreground">
              {target.forOther.holder} holds this task. Releasing it ends their claim.
            </p>
          )}
          {target.project?.releaseStatus && (
            <p className="mb-3 text-sm text-muted-foreground">
              Set the tracker status to {target.project.releaseStatus}.
            </p>
          )}
          {pick ? (
            <div className="mb-4">
              <MachinePicker
                machines={target.machines}
                value={machine.environmentId}
                onChange={setMachine}
              />
            </div>
          ) : (
            <p className="mb-4 text-muted-foreground text-xs" data-testid="release-machine">
              Releases on {machine.label}.
            </p>
          )}
          <ReleaseFormBody form={form} reasons={reasons} onChange={setForm} />
        </DialogPanel>
        {failure && (
          <p
            role="alert"
            className="max-h-[20dvh] shrink-0 overflow-y-auto px-6 py-2 text-sm break-words"
            {...toneProps("error", "fg")}
          >
            {failure}
          </p>
        )}
        <DialogFooter>
          <span
            className="me-auto self-center text-muted-foreground text-xs"
            data-testid="release-problem"
          >
            {form.reason === null ? "" : (problem ?? "")}
          </span>
          <Button variant="outline" disabled={running} onClick={() => openReleaseDialog(null)}>
            Cancel
          </Button>
          <Button disabled={running || problem !== null} onClick={() => void send()}>
            {running ? "Releasing…" : "Release"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
