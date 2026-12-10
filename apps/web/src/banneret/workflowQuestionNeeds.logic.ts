// Banneret Hub: which of upstream's open workflow questions a company workspace's Needs you lists.
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import {
  WorkflowReferenceKind,
  workflowQuestionKey,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";

import type { ThreadPlace } from "./orchestratorSurface/inWorkspace";

export interface WorkflowQuestionNeed {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly title: string;
  readonly runTitle: string;
  readonly askedAt: string;
}

type MachineRuns = ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly snapshot: WorkflowRunsSnapshot | undefined;
}>;

/** The threads a question names: its run's latest agent thread, and a thread the run is about. */
function namedThreads(
  environmentId: EnvironmentId,
  question: WorkflowQuestion,
  run: WorkflowRun | undefined,
): ReadonlyArray<ScopedThreadRef> {
  const refs: ScopedThreadRef[] = [];
  if (question.thread)
    refs.push({
      environmentId: (question.thread.environmentId ?? environmentId) as EnvironmentId,
      threadId: question.thread.threadId as ThreadId,
    });
  if (run?.subject?.kind === WorkflowReferenceKind.thread)
    refs.push({ environmentId, threadId: run.subject.key as ThreadId });
  return refs;
}

const openQuestions = (machines: MachineRuns) =>
  machines.flatMap(({ environmentId, snapshot }) => {
    const runs = new Map(snapshot?.runs.map((run) => [run.runId, run]));
    return (snapshot?.questions ?? []).map((question) => {
      const run = runs.get(question.runId);
      return { environmentId, question, run, threads: namedThreads(environmentId, question, run) };
    });
  });

/** Every thread an open question names, for the caller to read. */
export const workflowQuestionThreads = (machines: MachineRuns) =>
  openQuestions(machines).flatMap(({ threads }) => threads);

/**
 * Workflows is per machine, so a question belongs to a workspace only through the threads it names,
 * and all of them must be this workspace's. A question that names no thread belongs to none, and
 * stays in Workflows only. Oldest first.
 */
export function workflowQuestionNeeds(
  machines: MachineRuns,
  placeOf: (ref: ScopedThreadRef) => ThreadPlace,
): ReadonlyArray<WorkflowQuestionNeed> {
  return openQuestions(machines)
    .filter(({ threads }) => threads.length > 0 && threads.every((ref) => placeOf(ref) === "here"))
    .map(({ environmentId, question, run }) => ({
      id: `${environmentId}:${workflowQuestionKey(question)}`,
      environmentId,
      runId: question.runId,
      title: readWorkflowQuestion(question).title,
      runTitle: run?.title || run?.workflow || "Workflow",
      askedAt: question.askedAt,
    }))
    .toSorted((left, right) => left.askedAt.localeCompare(right.askedAt));
}

/** The question's row under Needs you in Workflows, where it is answered. */
export const workflowRowSearch = (row: {
  readonly environmentId: string;
  readonly runId: string;
}) => ({ env: row.environmentId, run: row.runId, view: "queue" as const, file: undefined });
