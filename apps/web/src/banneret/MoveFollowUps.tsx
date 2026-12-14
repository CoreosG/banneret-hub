// Banneret Hub: what happens around a move to another machine. The orchestrator role goes along, a
// sleeping machine can be woken from its row, the old copy is hidden, and scheduled tasks that sent to
// the moved thread pause. The role alert is not shown anywhere: the main orchestrator role does not
// follow a thread to another machine yet.
import { CalendarClockIcon, CopyIcon, CrownIcon, MonitorUpIcon, PowerIcon } from "lucide-react";

import { useDeadlinePassed } from "../hooks/useDeadline";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { Section } from "./ui/Section";

export function RoleMovesAlert({ machine }: { readonly machine: string }) {
  return (
    <Alert variant="info">
      <CrownIcon />
      <AlertTitle>Your orchestrator role moves too</AlertTitle>
      <AlertDescription>
        {machine} becomes the home of your Personal orchestrator. Scheduled tasks that send here
        will pause.
      </AlertDescription>
    </Alert>
  );
}

/** At the end of the move picker's footer, for the orchestrator thread. */
export function RoleStaysNote() {
  return <span className="font-normal text-xs">This thread stays your main orchestrator.</span>;
}

/** Under a sleeping machine in the machine list. */
export function WakeMachine({
  state,
  command,
  onWake,
  onCopy,
}: {
  readonly state: "asleep" | "waking" | "failed";
  /** The command that wakes the machine, offered when the button did not work. */
  readonly command: string;
  readonly onWake: () => void;
  readonly onCopy: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2 ps-6.5">
      <Button size="xs" variant="outline" disabled={state === "waking"} onClick={onWake}>
        {state === "waking" ? <Spinner size="sm" /> : <PowerIcon />}
        {state === "waking" ? "Waking" : state === "failed" ? "Try again" : "Wake"}
      </Button>
      {state === "failed" ? (
        <>
          <span className="text-muted-foreground text-xs">Or run the wake command yourself:</span>
          <span className="flex w-full items-center justify-between gap-2 rounded-md border bg-muted/40 py-1 ps-3 pe-1">
            <code className="truncate font-mono text-xs">{command}</code>
            <Button size="xs" variant="ghost" onClick={onCopy}>
              <CopyIcon />
              Copy
            </Button>
          </span>
        </>
      ) : null}
    </div>
  );
}

/** The toast after a move: what went along, with the way to the paused tasks and the old copy. */
export function movedToast({
  machine,
  pausedTasks,
  roleMoved = false,
  onReviewTasks,
  onShowOldCopy,
}: {
  readonly machine: string;
  readonly pausedTasks: number;
  readonly roleMoved?: boolean;
  readonly onReviewTasks: () => void;
  readonly onShowOldCopy: () => void;
}) {
  return {
    type: "success" as const,
    title: `Moved to ${machine}`,
    description: [
      ...(roleMoved ? ["Your main orchestrator role went with it."] : []),
      pausedTasks === 1 ? "1 scheduled task paused." : `${pausedTasks} scheduled tasks paused.`,
    ].join(" "),
    timeout: 0,
    actionProps: { children: "Review tasks", onClick: onReviewTasks },
    data: {
      actionLayout: "stacked-end" as const,
      secondaryActionProps: { children: "Show old copy", onClick: onShowOldCopy },
      secondaryActionVariant: "ghost" as const,
    },
  };
}

/** Takes the composer's place in the hidden copy a move left behind. */
export function OldCopyNotice({
  machine,
  onHide,
  onOpen,
}: {
  readonly machine: string;
  readonly onHide: () => void;
  readonly onOpen: () => void;
}) {
  return (
    <Alert variant="info" className="mb-3">
      <MonitorUpIcon />
      <AlertTitle>This thread moved to {machine}</AlertTitle>
      <AlertDescription>
        This copy is hidden from your sidebar and can't take new messages.
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={onHide}>
          Hide again
        </Button>
        <Button size="xs" onClick={onOpen}>
          Open on {machine}
        </Button>
      </AlertAction>
    </Alert>
  );
}

export interface PausedTask {
  readonly id: string;
  readonly name: string;
  readonly schedule: string;
  readonly runAt?: string | undefined;
  /** Recreating it on the new machine did not work; it stays paused here. */
  readonly failed?: boolean;
  readonly createdThere?: boolean;
  readonly copy?: { readonly enabled: boolean; readonly review: () => void };
  readonly gate?: "review" | "unavailable" | undefined;
  readonly busy?: boolean;
}

/** Needs you: the scheduled tasks a move paused, recreated or deleted one at a time. */
interface MovedTaskActions {
  readonly source?: string | undefined;
  readonly thread: string;
  readonly machine: string;
  readonly onRecreate: (id: string) => void;
  readonly onDelete: (id: string) => void;
}

export function PausedAfterMove({
  tasks,
  ...actions
}: MovedTaskActions & { readonly tasks: ReadonlyArray<PausedTask> }) {
  const { thread, machine } = actions;

  return (
    <Section title="Schedules after a move" icon={CalendarClockIcon} count={tasks.length}>
      <p className="px-3 py-2 text-muted-foreground text-sm wrap-anywhere">
        {thread} moved to {machine}. Old tasks can't send to it. Deleting here only affects{" "}
        {actions.source ?? "the previous machine"}.
      </p>
      <ul className="divide-y border-t">
        {tasks.map((task) => (
          <PausedTaskRow key={task.id} task={task} {...actions} />
        ))}
      </ul>
    </Section>
  );
}

function PausedTaskRow({
  task,
  thread,
  machine,
  onRecreate,
  onDelete,
}: MovedTaskActions & { readonly task: PausedTask }) {
  const copied = task.createdThere || task.copy !== undefined;
  const expired = useDeadlinePassed(task.runAt ? Date.parse(task.runAt) : null);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
      <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
        <span className="font-medium text-sm">{task.name}</span>
        <span className="text-muted-foreground text-xs">
          {task.schedule} · sends to {thread}
        </span>
        {task.gate === "unavailable" && !copied ? (
          <span className="text-muted-foreground text-xs">
            Can't confirm gate script support on {machine}. Connect or update that machine to copy
            this task.
          </span>
        ) : !copied && (expired || task.gate) ? (
          <span className="text-muted-foreground text-xs">
            {expired
              ? "The scheduled time has passed. The copy starts paused. "
              : "The copy starts paused. "}
            {expired && task.gate
              ? "Review the gate script and pick a new time in Scheduled tasks before enabling it."
              : expired
                ? "Pick a new time in Scheduled tasks before enabling it."
                : "Review the gate script in Settings → Scheduled tasks before enabling it."}
          </span>
        ) : null}
        {copied && !task.busy ? (
          <span role="status" className="text-muted-foreground text-xs">
            {task.copy
              ? `${task.copy.enabled ? "Enabled" : "Paused"} on ${machine}.`
              : `Created on ${machine}. Delete the old copy here.`}
          </span>
        ) : null}
        {task.failed && !copied ? (
          <span role="alert" className="text-destructive text-xs">
            {task.gate || expired
              ? `Couldn't verify the paused copy on ${machine}. Check Scheduled tasks there. The original is still paused here.`
              : `Couldn't create it on ${machine}. The task is still paused here.`}
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        {task.copy && (
          <Button size="xs" variant="outline" disabled={task.busy} onClick={task.copy.review}>
            Review schedule
          </Button>
        )}
        {!copied && task.gate !== "unavailable" && (
          <Button
            size="xs"
            variant="outline"
            disabled={task.busy}
            onClick={() => onRecreate(task.id)}
          >
            {task.gate || expired ? "Copy to" : "Recreate on"} {machine}
          </Button>
        )}
        <Button size="xs" variant="ghost" disabled={task.busy} onClick={() => onDelete(task.id)}>
          {copied ? "Delete old copy" : "Delete task"}
        </Button>
      </span>
    </li>
  );
}
