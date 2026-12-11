import {
  filterHandoffProjects,
  handoffChoiceId,
  handoffProjectCandidates,
} from "@t3tools/client-runtime/handoff-request";
import {
  HANDOFF_NO_PROJECT,
  handoffNewProjectName,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadHandoffProjectChoice,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { useLogicalProjectEnvironments } from "~/hooks/useLogicalProjectEnvironments";
import { useProject, useProjects, useThreadShell } from "~/state/entities";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Input } from "../ui/input";
import { SelectButton } from "../ui/select";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  projectChoices?: ReadonlyArray<ThreadHandoffProjectChoice>,
  /** The chosen machine's name. */
  machine = "",
  /** `projectChoices` is all the move may go to. */
  complete = false,
) {
  const gt = useGT();
  const thread = useThreadShell(threadRef);
  const source = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const projects = useProjects();
  const cloneTargets = useAddProjectTargets(source, useLogicalProjectEnvironments(source, false));
  const [picked, setPicked] = useState<{ environmentId: EnvironmentId; projectId: ProjectId }>();
  const [query, setQuery] = useState("");
  // What the person typed for a new project, in place of the name it would get.
  const [name, setName] = useState<string>();
  const synced = needsProject
    ? projects.filter((project) => project.environmentId === targetId)
    : [];
  const candidates = handoffProjectCandidates(
    needsProject ? projectChoices : undefined,
    synced,
    complete,
  );
  const titleOf = (candidate: ThreadHandoffProjectChoice) =>
    handoffNewProjectName(candidate.id) !== null
      ? gt`New project on ${{ machine }}`
      : candidate.id === HANDOFF_NO_PROJECT
        ? gt`No project`
        : candidate.title;
  const labelOf = (candidate: ThreadHandoffProjectChoice) =>
    candidate.workspaceRoot === undefined
      ? titleOf(candidate)
      : `${titleOf(candidate)} · ${candidate.workspaceRoot}`;
  const key = source?.repositoryIdentity?.canonicalKey;
  const matches =
    key && !projectChoices
      ? synced.filter((project) => project.repositoryIdentity?.canonicalKey === key)
      : [];
  const project =
    candidates.find(
      (candidate) => picked?.environmentId === targetId && picked?.projectId === candidate.id,
    ) ?? (matches.length === 1 ? matches[0] : undefined);

  const newName = project === undefined ? null : handoffNewProjectName(project.id);

  const clone =
    needsProject &&
    project === undefined &&
    source !== null &&
    cloneTargets.some((target) => target.environmentId === targetId) &&
    targetId !== undefined
      ? (onReady: (projectId: ProjectId) => void) =>
          openAddProjectToMachine({
            projectRef: { projectId: source.id, environmentId: source.environmentId },
            targetEnvironmentId: targetId,
            onReady: (target) => onReady(target.projectId),
          })
      : undefined;

  return {
    projectId: project === undefined ? undefined : handoffChoiceId(project.id, name),
    clone,
    picker:
      needsProject && candidates.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2">
          <Combobox<ThreadHandoffProjectChoice>
            items={candidates}
            filteredItems={filterHandoffProjects(candidates, query, titleOf)}
            autoHighlight
            itemToStringLabel={labelOf}
            isItemEqualToValue={(a, b) => a.id === b.id}
            value={candidates.find((candidate) => candidate.id === project?.id) ?? null}
            disabled={disabled}
            onOpenChange={(open) => {
              if (!open) setQuery("");
            }}
            onValueChange={(candidate) => {
              if (candidate && targetId)
                setPicked({ environmentId: targetId, projectId: candidate.id });
            }}
          >
            <ComboboxTrigger
              aria-label={gt`Choose a project`}
              render={<SelectButton size="sm" disabled={disabled} />}
            >
              {project ? titleOf(project) : gt`Choose a project`}
            </ComboboxTrigger>
            <ComboboxPopup align="start">
              <ComboboxSearchInput
                aria-label={gt`Search projects`}
                placeholder={gt`Search projects`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <ComboboxEmpty>
                <T>No matching projects.</T>
              </ComboboxEmpty>
              <ComboboxList>
                {(candidate: ThreadHandoffProjectChoice) => (
                  <ComboboxItem key={candidate.id} value={candidate}>
                    <span className="min-w-0 flex-1 truncate">{labelOf(candidate)}</span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxPopup>
          </Combobox>
          {newName === null ? null : (
            <Input
              size="sm"
              aria-label={gt`New project name`}
              value={name ?? newName}
              disabled={disabled}
              maxLength={128}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </div>
      ) : null,
  };
}
