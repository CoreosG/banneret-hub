import {
  IssueTrackerKind,
  type BanneretBoardTask,
  type PendingProjectStatus,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button";
import type { RelayTarget } from "./enrolmentStore";
import { leaseRpc, retryProjectChange, useLeaseEntry, useLeaseStore } from "./leaseStore";

export function useProjectStatusProblems(target: RelayTarget | null, revision: string | null) {
  const localRevision = useLeaseStore((state) => state.projectRevision);
  const environmentId = target?.environmentId;
  const relayOrigin = target?.relayOrigin;
  const key =
    environmentId &&
    relayOrigin &&
    revision &&
    JSON.stringify([environmentId, relayOrigin, revision, localRevision]);
  const [read, setRead] = useState<{ key: string; rows: readonly PendingProjectStatus[] }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads this machine's saved outcomes when the board or a lease changes
  useEffect(() => {
    if (!key || !environmentId || !relayOrigin) return;
    let active = true;
    void leaseRpc.projectProblems({ environmentId, relayOrigin }).then((result) => {
      if (active && result.ok) setRead({ key, rows: result.value });
    });
    return () => {
      active = false;
    };
  }, [key, environmentId, relayOrigin]);
  return read && read.key === key ? read.rows : [];
}

export function ProjectStatusNotice({
  target,
  task,
  boardId,
  itemId,
  saved,
}: {
  readonly target: RelayTarget;
  readonly task: Pick<BanneretBoardTask, "id" | "ref">;
  readonly boardId: string;
  readonly itemId: string;
  readonly saved?: PendingProjectStatus | undefined;
}) {
  const entry = useLeaseEntry(target, task.id);
  const pending = entry?.projectProblem;
  const local =
    pending?.selection.boardId === boardId && pending.selection.itemId === itemId
      ? pending
      : undefined;
  if (!local && !saved) return null;
  const change = local?.kind === "status" ? local.change : saved?.change;
  const message = change
    ? change.action === "take"
      ? "Taken, status not updated."
      : "Released, status not updated."
    : "Could not finish taking the draft.";
  const retry = () => {
    if (local) return retryProjectChange(target, task.id);
    if (!saved) return;
    const { tracker, host, scope, key } = task.ref;
    return retryProjectChange(target, task.id, {
      pending: saved,
      machine: {
        environmentId: target.environmentId,
        label: "",
        ref: { tracker: IssueTrackerKind.make(tracker), host, scope, key },
      },
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-2 py-1 text-xs">
      <span role="status" className="min-w-0 flex-1 wrap-anywhere">
        {message} {local?.message ?? saved?.message}
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={entry?.phase.kind === "running"}
        onClick={() => void retry()}
      >
        Retry
      </Button>
    </div>
  );
}
