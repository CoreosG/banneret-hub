import { toServerClock } from "@t3tools/client-runtime/clock";
import { Atom } from "effect/reactivity";
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthEnvironmentMaintainScope,
  type CallApproval,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowLeftRightIcon, KeyRoundIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toastManager } from "../components/ui/toast";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { cn } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useProject, useQuietThreadShell } from "../state/entities";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { useConnectedEnvironmentIds } from "../state/environments";
import { useEnvironmentsWithScope } from "../state/session";
import { buildThreadRouteParams } from "../threadRoutes";
import { isWorkspaceScratch, workspaceIdForProject } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { workspaceRelayFeed } from "./composerAccess";
import { useNowMs } from "./ui/RelativeTime";

export const callApprovalsFeed = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Local call approvals",
  tag: "plugins.approvals",
});
const decision = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Decide exact call",
  tag: "plugins.decide",
});
type Choice = "once" | "always" | "refuse" | "dismiss";

interface MoveArgs {
  readonly action: "move" | "copy";
  readonly projectId: ProjectId | null;
  readonly threadId?: ThreadId;
}
/** A held thread move or copy, which the card shows in plain words instead of its arguments. */
function moveArgs(call: CallApproval): MoveArgs | null {
  if (call.source !== "banneret" || call.name !== "banneret_thread_move") return null;
  try {
    const args = JSON.parse(call.args) as Partial<MoveArgs>;
    return args.action === "move" || args.action === "copy" ? (args as MoveArgs) : null;
  } catch {
    return null;
  }
}

function usePlace(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const project = useProject(projectId ? { environmentId, projectId } : null);
  const workspaces = useWorkspaces();
  if (projectId === null) return { workspace: null, project: "No project" };
  if (!project) return { workspace: null, project: "Unknown project" };
  const id = isWorkspaceScratch(project) ? null : workspaceIdForProject(project, workspaces);
  return {
    workspace: workspaces.find((workspace) => workspace.id === id)?.name ?? "Personal",
    project: project.title,
  };
}

function MoveDetails(props: {
  environmentId: EnvironmentId;
  call: CallApproval;
  move: MoveArgs;
  title: ReactNode;
}) {
  const moved = (props.move.threadId ?? props.call.threadId) as ThreadId;
  const shell = useQuietThreadShell({ environmentId: props.environmentId, threadId: moved });
  const from = usePlace(props.environmentId, shell?.projectId ?? null);
  const to = usePlace(props.environmentId, props.move.projectId);
  const join = (place: { workspace: string | null; project: string }) =>
    place.workspace ? `${place.workspace} · ${place.project}` : place.project;
  // A machine on an older Hub sends no hold-time places, so its card falls back to the live ones.
  const fromPlace = props.call.fromPlace ?? (shell ? join(from) : undefined);
  const toPlace = props.call.toPlace ?? join(to);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <dt className="text-muted-foreground">Asked by</dt>
      <dd>
        {"This thread's agent · "}
        {props.title}
      </dd>
      <dt className="text-muted-foreground">Action</dt>
      <dd>
        {props.move.action === "move" ? "Move" : "Copy"}{" "}
        {props.move.threadId && props.move.threadId !== props.call.threadId
          ? (shell?.title ?? "another thread")
          : "this thread"}
      </dd>
      {fromPlace && (
        <>
          <dt className="text-muted-foreground">From</dt>
          <dd>{fromPlace}</dd>
        </>
      )}
      <dt className="text-muted-foreground">To</dt>
      <dd>{toPlace}</dd>
      <dt className="text-muted-foreground">Machine</dt>
      <dd>This machine (it stays here)</dd>
    </dl>
  );
}

/** Names Ask first only when that is why the move waits; other turns ask whatever the setting. */
function MoveNote(props: { environmentId: EnvironmentId; call: CallApproval; action: string }) {
  const result = useAtomValue(
    workspaceRelayFeed({
      environmentId: props.environmentId,
      input: { target: { threadId: props.call.threadId as ThreadId } },
    }),
  );
  const askFirst = result._tag === "Success" && result.value.value === "ask";
  return (
    <p className="text-xs text-muted-foreground">
      {askFirst ? "Workspace & relay is set to Ask first. " : ""}
      {`Approving runs only this ${props.action}; the next one asks again.`}
    </p>
  );
}

/** "23 h", "12 min", "under a minute": what is left before a held call expires. */
function expiresInLabel(leftMs: number): string {
  if (leftMs >= 3_600_000) return `${Math.floor(leftMs / 3_600_000)} h`;
  if (leftMs >= 60_000) return `${Math.floor(leftMs / 60_000)} min`;
  return "under a minute";
}

/** The machine stamps `expiresAt` on its own clock, so the countdown reads that clock too. */
function useExpiry(call: CallApproval, environmentId: EnvironmentId | undefined) {
  const offset = environmentId ? toServerClock(environmentId, 0) : 0;
  const passed = useDeadlinePassed(call.state === "pending" ? call.expiresAt - offset : null);
  // The tick is floored to the minute, so count from its end: the label never promises extra time.
  const left = call.expiresAt - offset - (useNowMs() + 60_000);
  return { expired: call.state === "expired" || passed, left: expiresInLabel(left) };
}

const stateLabel: Record<CallApproval["state"], string> = {
  pending: "Waiting for you",
  running: "Running",
  scheduled: "Waiting for the turn to end",
  ran: "Ran",
  failed: "Failed",
  refused: "Denied",
  expired: "Expired",
  unknown: "Unknown",
};

export function CallApprovalCard({
  call,
  decide,
  environmentId,
  inNeeds = false,
}: {
  call: CallApproval;
  decide: (choice: Choice, reason: string) => Promise<CallApproval>;
  /** Lets a thread move show its workspaces and projects by name. */
  environmentId?: EnvironmentId;
  /** Needs you: the title opens the thread, Deny takes a reason, and Always stays on the thread. */
  inNeeds?: boolean;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<CallApproval>();
  const [problem, setProblem] = useState("");
  const shown = call.state === "pending" ? (answer ?? call) : call;
  const expiry = useExpiry(shown, environmentId);
  const move = environmentId ? moveArgs(call) : null;
  const title =
    inNeeds && environmentId ? (
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams({ environmentId, threadId: call.threadId as ThreadId })}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {call.threadTitle}
      </Link>
    ) : (
      call.threadTitle
    );
  async function choose(choice: Choice) {
    setBusy(true);
    setProblem("");
    try {
      setAnswer(await decide(choice, reason));
    } catch {
      setProblem("Could not save your decision.");
    }
    setBusy(false);
  }
  return (
    <section
      aria-label="Exact call approval"
      data-banneret-call-approval
      className={cn(
        "my-2 grid gap-2 rounded-lg border bg-card p-3 text-sm",
        expiry.expired ? "border-border text-muted-foreground" : "border-warning/40",
      )}
    >
      <header className="flex items-center gap-2">
        {move ? (
          <ArrowLeftRightIcon
            className={cn("size-4", expiry.expired ? "text-muted-foreground" : "text-warning")}
          />
        ) : (
          <KeyRoundIcon
            className={cn("size-4", expiry.expired ? "text-muted-foreground" : "text-warning")}
          />
        )}
        <strong>
          {move
            ? move.action === "move"
              ? "Move this thread to another workspace?"
              : "Copy this thread to another project?"
            : "Approve this exact call?"}
        </strong>
        {!expiry.expired && (
          <span className="ml-auto text-xs">
            {shown.state === "pending" ? `Expires in ${expiry.left}` : stateLabel[shown.state]}
          </span>
        )}
      </header>
      {move && environmentId ? (
        <MoveDetails environmentId={environmentId} call={call} move={move} title={title} />
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3">
            <dt>Thread</dt>
            <dd>{title}</dd>
            <dt>Source</dt>
            <dd>
              {call.source === "banneret" ? "Banneret tools" : call.source.replace(/^plugin:/, "")}
            </dd>
            <dt>Tool</dt>
            <dd>
              <code>{call.name}</code>{" "}
              <span className="text-xs text-warning">{call.sensitive ? "sensitive" : "write"}</span>
            </dd>
          </dl>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
            {JSON.stringify(JSON.parse(call.args), null, 2)}
          </pre>
        </>
      )}
      {expiry.expired ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">Expired, ask again</p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void choose("dismiss")}
          >
            Dismiss
          </Button>
        </div>
      ) : shown.state === "pending" ? (
        <>
          {move && environmentId ? (
            <MoveNote environmentId={environmentId} call={call} action={move.action} />
          ) : (
            <p className="text-xs text-muted-foreground">
              Call <code>{call.id.slice(0, 8)}</code>. If you approve, the Hub runs this stored
              call.
            </p>
          )}
          {!call.allowAlways && !move && (
            <p className="text-xs">
              {call.sensitive
                ? "This destructive tool needs approval every time."
                : "Only a turn started by its owner can save an always-allow rule."}
            </p>
          )}
          {(!move || inNeeds) && (
            <label className="text-xs text-muted-foreground">
              Reason for the agent (optional)
              <input
                className="ml-2 rounded border px-2 text-foreground"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void choose("once")}>
              Approve once
            </Button>
            {call.allowAlways && !inNeeds && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void choose("always")}
              >
                Always allow this tool for this thread
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void choose("refuse")}
            >
              Deny
            </Button>
          </div>
        </>
      ) : (
        <>
          <p role="status">
            {shown.state === "unknown"
              ? "The call may or may not have run."
              : shown.state === "refused"
                ? "Denied"
                : shown.actor && "Decision saved"}
            {shown.actor && " by " + shown.actor}
            {/* A call Workspace & relay let run has no actor: its reason stands alone. */}
            {shown.reason &&
              (shown.actor || !["ran", "failed", "scheduled"].includes(shown.state) ? ". " : "") +
                shown.reason}
          </p>
          {shown.state === "scheduled" && (
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void choose("refuse")}
              >
                Cancel
              </Button>
            </div>
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}
const noApprovals = Atom.make(null);

export function useCallApprovalCards(
  environmentId: EnvironmentId,
  threadId?: ThreadId,
  enabled = true,
) {
  const result = useAtomValue(
    enabled
      ? callApprovalsFeed({ environmentId, input: threadId ? { threadId } : {} })
      : noApprovals,
  );
  const cards = (result?._tag === "Success" ? result.value : []).map((call) => ({
    call,
    content: (
      <CallApprovalCard
        key={call.id}
        call={call}
        environmentId={environmentId}
        inNeeds={!threadId}
        decide={async (choice, reason) => {
          const reply = await runAtomCommand(appAtomRegistry, decision, {
            environmentId,
            input: { id: call.id, choice, reason },
          });
          if (reply._tag !== "Success") throw new Error("Decision failed.");
          if (!threadId && choice !== "dismiss")
            toastManager.add({
              type: "info",
              title: reply.value.actor
                ? "Decided by " + reply.value.actor
                : "Call " + reply.value.state,
              description: call.name,
            });
          return reply.value;
        }}
      />
    ),
  }));
  return cards;
}
/** Machines this client may decide held calls on: the same scope `plugins.approvals` requires. */
function useDecidingMachines() {
  const connected = useConnectedEnvironmentIds();
  const allowed = useEnvironmentsWithScope(
    connected.map((environmentId) => ({ environmentId })),
    AuthEnvironmentMaintainScope,
  );
  return connected.filter((environmentId) => allowed.has(environmentId));
}

const heldCallsByMachine = environmentAtomList("web-held-calls", (environmentId) =>
  callApprovalsFeed({ environmentId, input: {} }),
);

/** Calls held for a person on every machine this client can decide on, for the sidebar. */
export function useHeldCallCount() {
  return useAtomValue(heldCallsByMachine(environmentIdsKey(useDecidingMachines())), (results) =>
    results.reduce(
      (count, result) =>
        count +
        (result._tag === "Success"
          ? result.value.filter((call) => call.state === "pending").length
          : 0),
      0,
    ),
  );
}

/** Needs you: each held call once, from every machine, until it is decided, cancelled or expires. */
export function LocalCallApprovals() {
  return useDecidingMachines().map((environmentId) => (
    <LocalApprovalList key={environmentId} environmentId={environmentId} />
  ));
}

function LocalApprovalList({ environmentId }: { environmentId: EnvironmentId }) {
  return useCallApprovalCards(environmentId).map(({ content }) => content);
}
