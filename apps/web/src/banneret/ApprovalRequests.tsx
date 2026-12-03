import { useAtomValue } from "@effect/atom-react";
import {
  allBoardCards,
  APPROVAL_REQUEST_NEEDS_TITLE,
  type ApprovalDecisionInput,
  type ApprovalRequestAction,
  type ApprovalRequestResult,
  type ApprovalRequestView,
  type BanneretFeedNeedsItem,
} from "@t3tools/contracts";
import { ShieldCheckIcon } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { create } from "zustand";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { approvalRequestCommand, approvalRequestRpc } from "./approvalRequestClient";
import { type RelayTarget, relayKey, useEnrolmentView } from "./enrolmentStore";
import { safeLinkOut, taskRefLabel } from "./relayFeed.logic";
import {
  forgetApprovalReceipt,
  refreshApprovalFeeds,
  retainApprovalReceipt,
  useEnvironmentFeed,
} from "./relayFeedStore";
import { SectionRow } from "./ui/Section";
import { TYPE } from "./ui/tokens";

const READ_ONLY = "You don’t have permission to approve or decline this request.";
const UNAVAILABLE = "This approval request is unavailable.";
const CODE_CHANGED = "The code changed since this was requested.";
const WRAP = "min-w-0 [overflow-wrap:anywhere]";

type AccessRefusal = "unavailable" | "readOnly" | "off";
type SharedDecision = {
  pending: boolean;
  refusal?: { kind: AccessRefusal; revision: number };
};
type ScopedApprovalView = ApprovalRequestView & { readRevision: number };

const useApprovalDecisions = create<{
  revision: number;
  requests: ReadonlyMap<string, SharedDecision>;
}>(() => ({ revision: 0, requests: new Map() }));

function approvalDecisionKey(target: RelayTarget, view: ApprovalRequestView) {
  return JSON.stringify([relayKey(target), view.request.fingerprint]);
}

function accessRefusal(decision: SharedDecision | undefined, view: ScopedApprovalView) {
  const refusal = decision?.refusal;
  return refusal && refusal.revision > view.readRevision ? refusal.kind : undefined;
}

async function readApproval(
  target: RelayTarget,
  action: Exclude<ApprovalRequestAction, { kind: "decide" }>,
) {
  // A read already in flight when access is refused cannot restore the details.
  const readRevision = useApprovalDecisions.getState().revision;
  const reply = await approvalRequestRpc.run(target, action);
  if (reply.kind === "request") return { ...reply, value: { ...reply.value, readRevision } };
  if (reply.kind === "page") {
    return { ...reply, items: reply.items.map((view) => ({ ...view, readRevision })) };
  }
  return reply;
}

type ApprovalReadResult = Awaited<ReturnType<typeof readApproval>>;

function useApprovalReadScope(target: RelayTarget) {
  const enrolment = useEnrolmentView(target.environmentId, target.relayOrigin);
  const feed = useEnvironmentFeed(target);
  const allowed = useAtomValue(approvalRequestCommand.permissionAtom(target.environmentId));
  if (enrolment?.state !== "configured" || !feed.joined) return null;
  return JSON.stringify([
    relayKey(target),
    enrolment.workspaceId,
    enrolment.machineId,
    enrolment.me,
    allowed,
    feed.revision,
    feed.sections,
    feed.live,
  ]);
}

function RequestLink({ url, children }: { url?: string | undefined; children: ReactNode }) {
  const href = safeLinkOut(url);
  return href === null ? (
    children
  ) : (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline underline-offset-2"
    >
      {children}
    </a>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={WRAP}>{children}</dd>
    </div>
  );
}

function RequestRow({
  title,
  children,
  focusRef,
}: {
  title: string;
  children: ReactNode;
  focusRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <SectionRow className="items-start gap-3">
      <span
        aria-hidden
        className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border bg-card"
      >
        <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
      </span>
      <article
        aria-label="Approval request"
        className={`flex flex-1 flex-col gap-2 text-sm ${WRAP}`}
      >
        <h3 ref={focusRef} tabIndex={focusRef ? -1 : undefined} className={TYPE.cardTitle}>
          {title}
        </h3>
        {children}
      </article>
    </SectionRow>
  );
}

type Outcome = ApprovalDecisionInput["outcome"];
type DecisionState =
  | { kind: "idle" }
  | { kind: "confirm"; outcome: Outcome }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "refreshing" }
  | { kind: "readOnly" | "headChanged" | "bindingChanged" | "unavailable" | "off" }
  | Extract<ApprovalRequestResult, { kind: "alreadyDecided" }>;

function DecisionNotice({ state, refresh }: { state: DecisionState; refresh: () => void }) {
  const notice =
    state.kind === "alreadyDecided"
      ? `Already decided by ${state.decider.login}. ${state.outcome === "approved" ? "Approved" : "Declined"}.`
      : state.kind === "headChanged"
        ? CODE_CHANGED
        : state.kind === "bindingChanged"
          ? "The approval request changed. Read the current request before deciding."
          : state.kind === "readOnly"
            ? READ_ONLY
            : UNAVAILABLE;
  return (
    <div className="flex flex-col items-start gap-1">
      <p role="status">{notice}</p>
      {state.kind === "headChanged" && (
        <p className={TYPE.meta}>A new request is needed for the current commit.</p>
      )}
      <Button variant="outline" size="sm" onClick={refresh}>
        Refresh request
      </Button>
    </div>
  );
}

function ApprovalCard({
  target,
  initial,
  taskTitle,
  onRecorded,
}: {
  target: RelayTarget;
  initial: ScopedApprovalView;
  taskTitle?: string | undefined;
  onRecorded?: () => void;
}) {
  const [view, setView] = useState(initial);
  const [state, setState] = useState<DecisionState>({ kind: "idle" });
  const busy = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const allowed = useAtomValue(approvalRequestCommand.permissionAtom(target.environmentId));
  const { request, repository } = view;
  const decisionKey = approvalDecisionKey(target, view);
  const shared = useApprovalDecisions((store) => store.requests.get(decisionKey));
  const pending = shared?.pending;
  const refusal = accessRefusal(shared, view);
  const deciding = state.kind === "confirm" ? state.outcome : null;
  const action = deciding === "declined" ? "Decline" : "Approve";
  const canDecide = request.canDecide && allowed && !refusal;

  if ((pending || refusal) && state.kind === "confirm") setState({ kind: "idle" });

  function confirm(outcome: Outcome, button: HTMLButtonElement) {
    trigger.current = button;
    setState({ kind: "confirm", outcome });
  }

  async function decide(outcome: Outcome) {
    const { requests } = useApprovalDecisions.getState();
    const current = requests.get(decisionKey);
    if (!canDecide || deciding !== outcome || current?.pending || accessRefusal(current, view))
      return;
    useApprovalDecisions.setState({
      requests: new Map(requests).set(decisionKey, { ...current, pending: true }),
    });
    trigger.current = null;
    setState({ kind: "saving" });
    const result = await approvalRequestRpc
      .run(target, {
        kind: "decide",
        id: request.id,
        decision: { outcome, fingerprint: request.fingerprint },
      })
      .catch(() => ({ kind: "unavailable" }) as const);
    const saved = result.kind === "request" && result.value.request.decision !== undefined;
    const failure =
      result.kind === "request" || result.kind === "page"
        ? ({ kind: "unavailable" } as const)
        : result;
    const kind = failure.kind;
    const refused = !saved && (kind === "unavailable" || kind === "readOnly" || kind === "off");
    if (saved) {
      setView({ ...view, ...result.value });
      setState({ kind: "saved" });
    } else {
      setState(refused ? { kind: "idle" } : failure);
    }
    useApprovalDecisions.setState(({ revision, requests }) => {
      const nextRevision = refused ? revision + 1 : revision;
      const updated = new Map(requests);
      if (refused) {
        updated.set(decisionKey, { pending: false, refusal: { kind, revision: nextRevision } });
      } else if (current?.refusal) {
        updated.set(decisionKey, { pending: false, refusal: current.refusal });
      } else {
        updated.delete(decisionKey);
      }
      return { revision: nextRevision, requests: updated };
    });
    if (saved) onRecorded?.();
  }

  async function refresh() {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: "refreshing" });
    const result = await readApproval(target, { kind: "read", id: request.id });
    if (result.kind === "request") {
      setView(result.value);
      setState({ kind: "idle" });
      await refreshApprovalFeeds(target);
    } else {
      setState(result.kind === "off" ? result : { kind: "unavailable" });
    }
    busy.current = false;
  }

  const access = state.kind === "refreshing" ? state.kind : (refusal ?? state.kind);
  if (access === "off") return null;
  if (access === "unavailable" || access === "readOnly" || access === "refreshing") {
    return (
      <RequestRow title={APPROVAL_REQUEST_NEEDS_TITLE} focusRef={heading}>
        {access === "refreshing" ? (
          <p role="status" className={TYPE.meta}>
            Refreshing approval request…
          </p>
        ) : (
          <DecisionNotice state={{ kind: access }} refresh={() => void refresh()} />
        )}
      </RequestRow>
    );
  }
  const recorded = request.decision;
  const stale = request.staleAt !== undefined;
  const conflict =
    state.kind === "alreadyDecided" ||
    state.kind === "headChanged" ||
    state.kind === "bindingChanged";
  return (
    <RequestRow title={request.typeTitle} focusRef={heading}>
      <p className={TYPE.meta}>
        Asked by <RequestLink url={request.askerUrl}>{request.asker.login}</RequestLink>
      </p>
      <dl className="grid gap-1.5">
        <Field label="Repository">{repository ?? "Repository for this change"}</Field>
        <Field label="Task">
          <RequestLink url={request.taskUrl}>
            {taskTitle ?? taskRefLabel(request.taskUrl) ?? "Open task"}
          </RequestLink>
        </Field>
        <Field label="Commit">
          <RequestLink url={request.changeUrl}>
            <code>{request.head}</code>
          </RequestLink>
        </Field>
        <Field label="Steps">
          <ol className="list-decimal space-y-0.5 pl-5">
            {request.steps.map((step, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- the numbered steps are immutable for this request
              <li className="whitespace-pre-wrap" key={index}>
                {step}
              </li>
            ))}
          </ol>
        </Field>
        <Field label="Evidence">
          <ul className="space-y-0.5">
            {[...new Set(request.evidence)].map((url) => (
              <li key={url}>
                <RequestLink url={url}>{url}</RequestLink>
              </li>
            ))}
          </ul>
        </Field>
        <Field label="Risks">
          <p className="whitespace-pre-wrap">{request.risks}</p>
        </Field>
        {request.persona && request.nextStep && (
          <Field label="Next step">
            <p className="whitespace-pre-wrap">{request.nextStep}</p>
          </Field>
        )}
      </dl>
      {state.kind === "saving" || (pending && !recorded) ? (
        <p role="status" className={TYPE.meta}>
          Saving your decision…
        </p>
      ) : conflict ? (
        <DecisionNotice state={state} refresh={() => void refresh()} />
      ) : recorded || stale ? (
        <div className="flex flex-col items-start gap-1">
          {recorded && (
            <p role="status">
              {state.kind === "saved"
                ? `You ${recorded.outcome} this request.`
                : `${recorded.outcome === "approved" ? "Approved" : "Declined"} by ${recorded.decider.login}.`}
            </p>
          )}
          {stale && (
            <div role="status">
              <p>{CODE_CHANGED}</p>
              <p className={TYPE.meta}>A new request is needed for the current commit.</p>
            </div>
          )}
        </div>
      ) : !canDecide ? (
        <p role="status" className={TYPE.meta}>
          {READ_ONLY}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={(event) => confirm("approved", event.currentTarget)}>
            Approve
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={(event) => confirm("declined", event.currentTarget)}
          >
            Decline
          </Button>
        </div>
      )}
      <AlertDialog
        open={deciding !== null && canDecide && !pending}
        onOpenChange={(open) => {
          if (open || deciding === null || pending) return;
          setState({ kind: "idle" });
        }}
      >
        <AlertDialogPopup
          initialFocus={cancel}
          finalFocus={() => (trigger.current?.isConnected ? trigger.current : heading.current)}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{action} this approval request?</AlertDialogTitle>
            <AlertDialogDescription>
              {action} {request.typeTitle} for commit <code className={WRAP}>{request.head}</code>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={
                <Button ref={cancel} variant="outline">
                  Cancel
                </Button>
              }
            />
            <Button
              variant={deciding === "declined" ? "outline" : "default"}
              onClick={() => {
                if (deciding !== null) void decide(deciding);
              }}
            >
              {action} request
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </RequestRow>
  );
}

export function ApprovalNeedRow(props: {
  item: BanneretFeedNeedsItem;
  target: RelayTarget;
  receiptOnly?: boolean | undefined;
}) {
  const scope = useApprovalReadScope(props.target);
  return scope === null ? null : (
    <ApprovalNeed key={JSON.stringify([scope, props.item.id, props.receiptOnly])} {...props} />
  );
}

function ApprovalNeed({ item, target, receiptOnly }: Parameters<typeof ApprovalNeedRow>[0]) {
  const { environmentId, relayOrigin } = target;
  const id = item.id;
  const [result, setResult] = useState<ApprovalReadResult | null>(null);
  const board = useEnvironmentFeed(target).board?.value;
  const receiptRefusal = useApprovalDecisions(({ requests }) =>
    receiptOnly && result?.kind === "request"
      ? accessRefusal(requests.get(approvalDecisionKey(target, result.value)), result.value)
      : undefined,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the scoped request while its Needs row is on screen
  useEffect(() => {
    let current = true;
    void readApproval({ environmentId, relayOrigin }, { kind: "read", id }).then((reply) => {
      if (current) setResult(reply);
    });
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin, id]);
  if (receiptOnly) {
    const decision = result?.kind === "request" ? result.value.request.decision : undefined;
    if (!decision || receiptRefusal) return null;
    return (
      <li data-kind={item.kind} className="min-w-0">
        <RequestRow title={APPROVAL_REQUEST_NEEDS_TITLE}>
          <p role="status">
            {decision.outcome === "approved" ? "Approved" : "Declined"} by {decision.decider.login}.
          </p>
          <div>
            <Button variant="outline" size="sm" onClick={() => forgetApprovalReceipt(target, id)}>
              Dismiss
            </Button>
          </div>
        </RequestRow>
      </li>
    );
  }
  if (result?.kind === "off") return null;
  const taskTitle =
    result?.kind === "request"
      ? allBoardCards(board).find((card) => card.task.id === result.value.request.taskId)?.task
          .title
      : undefined;
  return (
    <li data-kind={item.kind} className="min-w-0">
      {result?.kind === "request" ? (
        <ApprovalCard
          target={target}
          initial={result.value}
          taskTitle={taskTitle}
          onRecorded={() => retainApprovalReceipt(target, item)}
        />
      ) : (
        <RequestRow title={APPROVAL_REQUEST_NEEDS_TITLE}>
          {result === null ? (
            <p role="status" className={TYPE.meta}>
              Loading approval request…
            </p>
          ) : (
            <DecisionNotice
              state={{ kind: "unavailable" }}
              refresh={() => {
                setResult(null);
                void readApproval(target, { kind: "read", id }).then(setResult);
              }}
            />
          )}
        </RequestRow>
      )}
    </li>
  );
}

export function TaskApprovalRequests(props: {
  target: RelayTarget;
  taskId: string;
  taskTitle: string;
  boardRead: string | null;
}) {
  const scope = useApprovalReadScope(props.target);
  return scope === null ? null : (
    <TaskApprovalList key={JSON.stringify([scope, props.taskId, props.boardRead])} {...props} />
  );
}

function TaskApprovalList({
  target,
  taskId,
  taskTitle,
}: Omit<Parameters<typeof TaskApprovalRequests>[0], "boardRead">) {
  const { environmentId, relayOrigin } = target;
  const [list, setList] = useState<ApprovalReadResult | null>(null);
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the current task's scoped approval requests while the panel is open
  useEffect(() => {
    let current = true;
    void readApproval({ environmentId, relayOrigin }, { kind: "list", taskId }).then((reply) => {
      if (current) setList(reply);
    });
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin, taskId]);

  async function loadMore() {
    if (list?.kind !== "page" || !list.nextCursor || more === "loading") return;
    setMore("loading");
    const page = await readApproval(target, {
      kind: "list",
      taskId,
      cursor: list.nextCursor,
    });
    if (page.kind === "page") {
      setList({ ...page, items: [...list.items, ...page.items] });
      setMore("idle");
    } else if (page.kind === "off") {
      setList(page);
    } else {
      setMore("failed");
    }
  }

  if (list?.kind === "off") return null;
  if (list?.kind === "page" && list.items.length === 0)
    return <p className={`px-4 pb-3 ${TYPE.meta}`}>No approval requests for this task.</p>;
  return (
    <section
      aria-label="Approval requests"
      className="min-h-0 max-h-[50dvh] shrink-0 overflow-y-auto px-4 pb-3"
    >
      <h2 className={TYPE.cardTitle}>Approval requests</h2>
      {list === null ? (
        <p role="status" className={TYPE.meta}>
          Loading approval requests…
        </p>
      ) : list.kind === "page" ? (
        <>
          <ul className="divide-y">
            {list.items.map((view) => (
              <li key={JSON.stringify([view.request.id, view.request.fingerprint])}>
                <ApprovalCard initial={view} target={target} taskTitle={taskTitle} />
              </li>
            ))}
          </ul>
          {more === "failed" && <p role="status">More approval requests are unavailable.</p>}
          {list.nextCursor && (
            <Button
              size="sm"
              variant="outline"
              disabled={more === "loading"}
              onClick={() => void loadMore()}
            >
              {more === "failed" ? "Try again" : "Load more approval requests"}
            </Button>
          )}
        </>
      ) : (
        <>
          <p role="status">Approval requests are unavailable.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setList(null);
              void readApproval(target, { kind: "list", taskId }).then(setList);
            }}
          >
            Refresh requests
          </Button>
        </>
      )}
    </section>
  );
}
