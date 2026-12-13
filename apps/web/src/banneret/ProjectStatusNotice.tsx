import {
  IssueTrackerKind,
  type BanneretBoardTask,
  type EnvironmentId,
  type PendingProjectStatus,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AsyncResult } from "effect/reactivity";
import type { EnterpriseFeed } from "./useEnterpriseFeed";
import { Button } from "../components/ui/button";
import { useConnectedEnvironmentIds } from "../state/environments";
import { type RelayTarget, useEnrolmentStore } from "./enrolmentStore";
import { useProjectBoardActions } from "./featuresStore";
import { leaseRpc, retryProjectChange, useLeaseEntry, useLeaseStore } from "./leaseStore";

export type SavedProjectStatus = PendingProjectStatus & { readonly environmentId: EnvironmentId };

function distinctStatuses(replies: readonly (readonly SavedProjectStatus[])[]) {
  const rows = new Map<string, SavedProjectStatus>();
  for (const row of replies.flat()) {
    const { boardId, itemId } = row.projectBoard;
    const key = JSON.stringify([boardId, itemId]);
    if (!rows.has(key)) rows.set(key, row);
  }
  return [...rows.values()];
}

// The board, task dialog and inbox share a single read per revision.
// Include the member and machine set so a previous enrolment cannot supply the answer.
const savedStatuses = Atom.family((key: string | null) => {
  const [machines, , relayOrigin] = key
    ? (JSON.parse(key) as [EnvironmentId[], unknown, string])
    : ([[], null, ""] as const);
  return Atom.make(
    Effect.forEach(
      machines,
      (environmentId) =>
        Effect.promise(async () => {
          const result = await leaseRpc.projectProblems({ environmentId, relayOrigin });
          return result.ok ? result.value.map((row) => ({ ...row, environmentId })) : [];
        }),
      { concurrency: 4 },
    ).pipe(Effect.map(distinctStatuses)),
  ).pipe(Atom.setIdleTTL(0));
});

export function useProjectStatusProblems(target: RelayTarget | null, revision: string | null) {
  const actionsOn = useProjectBoardActions(target);
  const localRevision = useLeaseStore((state) => state.projectRevision);
  const views = useEnrolmentStore((state) => state.views);
  const connected = useConnectedEnvironmentIds();
  const environmentId = target?.environmentId;
  const relayOrigin = target?.relayOrigin;
  const member = (id: EnvironmentId) =>
    views[id]?.find((view) => view.relayOrigin === relayOrigin && view.state === "configured")?.me;
  const own = environmentId && member(environmentId);
  const machines = environmentId
    ? [
        environmentId,
        ...connected.filter((id) => id !== environmentId && own && member(id)?.id === own.id),
      ]
    : [];
  const key =
    actionsOn &&
    environmentId &&
    relayOrigin &&
    revision &&
    JSON.stringify([machines, own && own.id, relayOrigin, revision, localRevision]);
  const result = useAtomValue(savedStatuses(key || null));
  return AsyncResult.getOrElse(result, () => []);
}

export function useBoardStatusProblems(enterprise: EnterpriseFeed | null) {
  const read = enterprise?.feed.board;
  return useProjectStatusProblems(
    enterprise &&
      read?.leases &&
      !enterprise.feed.elsewhere?.tasks &&
      read.value?.boards.some(({ board }) => board?.project)
      ? enterprise.target
      : null,
    read?.fetchedAt ?? null,
  );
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
  readonly saved?: SavedProjectStatus | undefined;
}) {
  const actionsOn = useProjectBoardActions(target);
  const entry = useLeaseEntry(target, task.id);
  const pending = entry?.projectProblem;
  const local =
    pending?.selection.boardId === boardId && pending.selection.itemId === itemId
      ? pending
      : undefined;
  if (!actionsOn || (!local && !saved)) return null;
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
        environmentId: saved.environmentId,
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
