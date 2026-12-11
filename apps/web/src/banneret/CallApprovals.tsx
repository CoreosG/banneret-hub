import { threadPlace } from "./orchestratorSurface/inWorkspace";
import { readActiveWorkspaceId, useActiveWorkspaceId } from "./featuresStore";
import { useWorkspaceBinding } from "./workspaceScope";
import { Atom } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthEnvironmentMaintainScope,
  type CallApproval,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { Link, useLocation } from "@tanstack/react-router";
import { KeyRoundIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { toastManager } from "../components/ui/toast";
import { approvalDisplay } from "./approvalDisplay";
import { heldCallHash } from "./heldCallHash";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { cn } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useQuietThreadShell } from "../state/entities";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { useClientSettings } from "../hooks/useSettings";
import { formatShortTimestamp } from "../timestampFormat";
import { useConnectedEnvironmentIds, useEnvironment } from "../state/environments";
import { useLinkedEnvironments } from "../state/peerLinks";
import { useEnvironmentsWithScope } from "../state/session";
import { buildThreadRouteParams } from "../threadRoutes";

export const callApprovalsFeed = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Local call approvals",
  tag: "plugins.approvals",
});
const decision = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Decide exact call",
  tag: "plugins.decide",
});
type Choice = "once" | "always" | "refuse" | "dismiss";

const stateLabel: Record<CallApproval["state"], string> = {
  pending: "Waiting for you",
  running: "Running",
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
  /** Lets the title in Needs you open the thread. */
  environmentId?: EnvironmentId;
  /** Needs you: the title opens the thread, Deny takes a reason, and Always stays on the thread. */
  inNeeds?: boolean;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<CallApproval>();
  const [problem, setProblem] = useState("");
  // A Needs you row names one call among several in a thread: its card scrolls into view and is outlined.
  const focused = useLocation({ select: (location) => location.hash }) === heldCallHash(call.id);
  const card = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the named card into view once it is shown
  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: "center" });
  }, [focused]);
  const shown = call.state === "pending" || call.state === "running" ? (answer ?? call) : call;
  const pending = shown.state === "pending";
  const expired = shown.state === "expired";
  const display = approvalDisplay(call);
  const workspaceId = useActiveWorkspaceId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const binding = useWorkspaceBinding();
  const targetEnvironmentId = display.environmentId ?? environmentId ?? null;
  const remote = display.environmentId !== undefined && display.environmentId !== environmentId;
  const targetEnvironment = useEnvironment(targetEnvironmentId);
  const linkedEnvironments = useLinkedEnvironments(
    remote ? (environmentId ?? null) : null,
    targetEnvironment === null ? display.environmentId : undefined,
  );
  const targetThread = useQuietThreadShell(
    targetEnvironmentId === null || display.threadId === undefined
      ? null
      : scopeThreadRef(targetEnvironmentId, display.threadId),
  );
  const targetTitle =
    !remote && display.threadId === call.threadId
      ? call.threadTitle
      : targetEnvironmentId !== null &&
          display.threadId !== undefined &&
          threadPlace(targetEnvironmentId, display.threadId, workspaceId) === "here"
        ? targetThread?.title
        : undefined;
  const machine =
    targetEnvironment?.label ??
    (remote && display.environmentId !== undefined
      ? (linkedEnvironments.get(display.environmentId) ?? "a linked machine")
      : "this machine");
  const title =
    inNeeds && environmentId ? (
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams({ environmentId, threadId: call.threadId as ThreadId })}
        onClick={(event) => {
          if (threadPlace(environmentId, call.threadId, readActiveWorkspaceId(binding)) !== "here")
            event.preventDefault();
        }}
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
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not save your decision.");
    }
    setBusy(false);
  }
  return (
    <section
      ref={card}
      aria-label="Exact call approval"
      data-banneret-call-approval
      data-focused={focused || undefined}
      className={cn(
        "my-2 grid gap-2 rounded-lg border bg-card p-3 text-sm",
        pending ? "border-warning/40" : "border-border text-muted-foreground",
        focused && "ring-2 ring-primary ring-inset",
      )}
    >
      <header className="flex min-w-0 items-center gap-2">
        <KeyRoundIcon
          aria-hidden
          className={cn("size-4 shrink-0", pending ? "text-warning" : "text-muted-foreground")}
        />
        <strong className="min-w-0 [overflow-wrap:anywhere]">
          {display.summary(targetTitle, machine)}
        </strong>
        {!expired && <span className="ml-auto shrink-0 text-xs">{stateLabel[shown.state]}</span>}
      </header>
      {pending && (
        <>
          {inNeeds && call.threadId !== "approval-background" && (
            <p className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              Requested by {title}
            </p>
          )}
          <details className="min-w-0 text-xs">
            <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
              Details
            </summary>
            <dl className="my-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 [overflow-wrap:anywhere]">
              <dt>Source</dt>
              <dd>
                {call.source.startsWith("banneret")
                  ? "Banneret tools"
                  : call.source.replace(/^plugin:/, "")}
              </dd>
              <dt>Tool</dt>
              <dd>
                <code>{call.name}</code>{" "}
                <span className="text-warning">{call.sensitive ? "sensitive" : "write"}</span>
              </dd>
              <dt>Call</dt>
              <dd>
                <code>{call.id.slice(0, 8)}</code>
              </dd>
            </dl>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2">
              {display.details}
            </pre>
          </details>
        </>
      )}
      {expired ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">{shown.reason || "Expired, ask again"}</p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void choose("dismiss")}
          >
            Dismiss
          </Button>
        </div>
      ) : pending ? (
        <>
          {call.expires !== undefined && (
            <p className="text-xs text-muted-foreground">
              Expires at{" "}
              {formatShortTimestamp(new Date(call.expires).toISOString(), timestampFormat)}
            </p>
          )}
          {!call.allowAlways && <p className="text-xs">This call needs approval each time.</p>}
          <label className="text-xs text-muted-foreground">
            Reason for the agent (optional)
            <input
              className="ml-2 rounded border px-2 text-foreground"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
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
            {shown.state === "failed" && shown.reason ? (
              shown.reason
            ) : (
              <>
                {shown.state === "unknown"
                  ? "The call may or may not have run."
                  : shown.state === "refused"
                    ? "Denied"
                    : shown.actor && "Decision saved"}
                {shown.actor && " by " + shown.actor}
                {shown.reason && ". " + shown.reason}
              </>
            )}
          </p>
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
  const workspaceId = useActiveWorkspaceId() ?? "personal";
  const result = useAtomValue(
    enabled
      ? callApprovalsFeed({ environmentId, input: threadId ? { threadId } : { workspaceId } })
      : noApprovals,
  );
  return approvalCards(result?._tag === "Success" ? result.value : [], environmentId, threadId);
}

function approvalCards(
  rows: ReadonlyArray<CallApproval>,
  environmentId: EnvironmentId,
  threadId?: ThreadId,
) {
  return rows.map((call) => ({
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
          if (reply._tag !== "Success") {
            const error = Cause.squash(reply.cause);
            throw error instanceof Error ? error : new Error("Could not save your decision.");
          }
          if (choice !== "dismiss" && (!threadId || (!call.turn && reply.value.state === "failed")))
            toastManager.add({
              type: reply.value.state === "failed" ? "error" : "info",
              title:
                reply.value.state === "failed"
                  ? "Approved call failed"
                  : reply.value.actor
                    ? "Decided by " + reply.value.actor
                    : "Call " + reply.value.state,
              description: reply.value.reason || call.name,
            });
          return reply.value;
        }}
      />
    ),
  }));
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

const heldCallsByWorkspace = Atom.family((workspaceId: string) =>
  environmentAtomList("web-held-calls", (environmentId) =>
    callApprovalsFeed({ environmentId, input: { workspaceId } }),
  ),
);

function useWorkspaceHeldCalls() {
  const workspaceId = useActiveWorkspaceId();
  const environments = useDecidingMachines();
  const feed = heldCallsByWorkspace(workspaceId ?? "personal")(environmentIdsKey(environments));
  const results = useAtomValue(feed);
  return environments.flatMap((environmentId, index) => {
    const result = results[index];
    return result?._tag === "Success"
      ? result.value.flatMap((call) =>
          call.state === "pending" &&
          threadPlace(environmentId, call.threadId, workspaceId) !== "other"
            ? [{ environmentId, call }]
            : [],
        )
      : [];
  });
}

/** The threads with a held call waiting on you, by thread key: a tab marks them as waiting. */
export function useHeldCallThreadKeys(): ReadonlySet<string> {
  return new Set(
    useWorkspaceHeldCalls().map(({ environmentId, call }) =>
      threadKey({ environmentId, threadId: call.threadId as ThreadId }),
    ),
  );
}

/** The sidebar uses the same scoped calls as the standalone Needs you page. */
export function useHeldCallCount() {
  return useWorkspaceHeldCalls().length;
}

export function LocalCallApprovals() {
  return useWorkspaceHeldCalls().map(({ environmentId, call }) => (
    <Fragment key={JSON.stringify([environmentId, call.id])}>
      {approvalCards([call], environmentId)[0]?.content}
    </Fragment>
  ));
}
