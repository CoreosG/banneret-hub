// Banneret Hub: upstream's open workflow questions in a company workspace's Needs you. Each row opens
// its row in Workflows, which is where it is answered.
import { useAtomValue } from "@effect/atom-react";
import { requestGuarded } from "@t3tools/client-runtime/rpc";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { NEEDS_LOCATOR_WS_METHODS, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { CircleHelpIcon, WorkflowIcon } from "lucide-react";

import { Button } from "../components/ui/button";
import { useWorkflowEnvironmentIds } from "../components/workflows/useWorkflowEnvironmentIds";
import { connectionAtomRuntime } from "../connection/runtime";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { RelativeTime } from "./ui/RelativeTime";
import { Section, SectionRow } from "./ui/Section";
import { TYPE } from "./ui/tokens";
import {
  workflowQuestionNeeds,
  workflowQuestionThreads,
  workflowRowSearch,
  type WorkflowQuestionNeed,
} from "./workflowQuestionNeeds.logic";
import { useWorkspaces } from "./workspacesStore";

const inWorkspace = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:banneret:needs-in-workspace",
  execute: (input: { readonly workspaceId: string; readonly threadIds: ReadonlyArray<ThreadId> }) =>
    requestGuarded(NEEDS_LOCATOR_WS_METHODS.inWorkspace, input),
});

const threadKey = ({ environmentId, threadId }: ScopedThreadRef) => `${environmentId}:${threadId}`;

/**
 * Which of the named threads are the workspace's, as each thread's own machine says: the client's
 * thread list leaves out long-settled threads, and a question can wait that long.
 */
const threadsHere = Atom.family((key: string) => {
  const [workspaceId, refs] = JSON.parse(key) as [string, ReadonlyArray<ScopedThreadRef>];
  const asked = [...new Set(refs.map((ref) => ref.environmentId))].map((environmentId) => ({
    environmentId,
    answer: inWorkspace({
      environmentId,
      input: {
        workspaceId,
        threadIds: [
          ...new Set(
            refs.flatMap((ref) => (ref.environmentId === environmentId ? [ref.threadId] : [])),
          ),
        ].toSorted(),
      },
    }),
  }));
  return Atom.make(
    (get) =>
      new Set(
        asked.flatMap(({ environmentId, answer }) =>
          Option.getOrElse(AsyncResult.value(get(answer)), () => []).map((threadId) =>
            threadKey({ environmentId, threadId }),
          ),
        ),
      ),
  );
});

/** Empty outside a company workspace, which reads no workflows here. `null` is Personal. */
export function useWorkflowQuestionNeeds(
  workspaceId: string | null,
): ReadonlyArray<WorkflowQuestionNeed> {
  const company = useWorkspaces().some(
    (workspace) => workspace.id === workspaceId && workspace.kind === "enterprise",
  );
  const environmentIds = useWorkflowEnvironmentIds();
  const machines = useAtomValue(
    serverEnvironment.workflowsLiveAcross(JSON.stringify(company ? environmentIds : [])),
  ).map(({ environmentId, result }) => ({
    environmentId,
    snapshot: Option.getOrUndefined(AsyncResult.value(result)),
  }));
  const here = useAtomValue(
    threadsHere(JSON.stringify([workspaceId, workflowQuestionThreads(machines)])),
  );
  return workflowQuestionNeeds(machines, (ref) => here.has(threadKey(ref)));
}

export function WorkflowQuestionNeeds(props: {
  readonly questions: ReadonlyArray<WorkflowQuestionNeed>;
}) {
  if (props.questions.length === 0) return null;
  return (
    <Section title="Workflow questions" icon={WorkflowIcon} count={props.questions.length}>
      <ul aria-label="Workflow questions">
        {props.questions.map((question) => (
          <li key={question.id} data-kind="workflow_question" className="min-w-0">
            <SectionRow className="items-start gap-3">
              <span
                aria-hidden
                className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border bg-card"
              >
                <CircleHelpIcon className="size-3.5 text-muted-foreground" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className={cn(TYPE.cardTitle, "break-words")}>{question.title}</span>
                <span className={cn(TYPE.meta, "break-words")}>
                  {question.runTitle}
                  {" · "}
                  <RelativeTime at={question.askedAt} />
                </span>
              </div>
              <Button
                size="sm"
                variant="outline"
                render={<Link to="/workflows" search={workflowRowSearch(question)} />}
              >
                Open in Workflows
              </Button>
            </SectionRow>
          </li>
        ))}
      </ul>
    </Section>
  );
}
