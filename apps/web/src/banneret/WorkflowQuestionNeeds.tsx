// Banneret Hub: upstream's open workflow questions in a company workspace's Needs you. Each row opens
// its row in Workflows, which is where it is answered.
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { CircleHelpIcon, WorkflowIcon } from "lucide-react";

import { Button } from "../components/ui/button";
import { useWorkflowEnvironmentIds } from "../components/workflows/useWorkflowEnvironmentIds";
import { cn } from "../lib/utils";
import { useProjects } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { environmentThreadShells } from "../state/threads";
import { placeThread } from "./orchestratorSurface/inWorkspace";
import { useScratchOwners } from "./scratchOwnership";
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

/** The named threads, read one by one so one the sidebar's tag filter hides is still read. */
const shellsOf = Atom.family((refsKey: string) =>
  Atom.make((get) =>
    (JSON.parse(refsKey) as ReadonlyArray<ScopedThreadRef>).map((ref) =>
      get(environmentThreadShells.threadShellAtom(ref)),
    ),
  ),
);

/** Empty outside a company workspace, which reads no workflows here. `null` is Personal. */
export function useWorkflowQuestionNeeds(
  workspaceId: string | null,
): ReadonlyArray<WorkflowQuestionNeed> {
  const workspaces = useWorkspaces();
  const projects = useProjects();
  const scratchOwners = useScratchOwners((state) => state.byEnvironment);
  const company = workspaces.some(
    (workspace) => workspace.id === workspaceId && workspace.kind === "enterprise",
  );
  const environmentIds = useWorkflowEnvironmentIds();
  const machines = useAtomValue(
    serverEnvironment.workflowsLiveAcross(JSON.stringify(company ? environmentIds : [])),
  ).map(({ environmentId, result }) => ({
    environmentId,
    snapshot: Option.getOrUndefined(AsyncResult.value(result)),
  }));
  const shells = useAtomValue(shellsOf(JSON.stringify(workflowQuestionThreads(machines))));
  return workflowQuestionNeeds(machines, ({ environmentId, threadId }) => {
    const shell =
      shells.find((entry) => entry?.environmentId === environmentId && entry.id === threadId) ??
      null;
    const project =
      projects.find(
        (entry) => entry.environmentId === environmentId && entry.id === shell?.projectId,
      ) ?? null;
    return placeThread(shell, project, workspaceId, workspaces, scratchOwners);
  });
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
