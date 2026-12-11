import { StackActions, useNavigation } from "@react-navigation/native";
import {
  filterHandoffProjects,
  handoffChoiceId,
  handoffProjectCandidates,
} from "@t3tools/client-runtime/handoff-request";
import {
  getCloneDirectoryName,
  projectSubdirectory,
} from "@t3tools/client-runtime/operations/projects";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  HANDOFF_NO_PROJECT,
  handoffNewProjectName,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadHandoffProjectChoice,
  type TurnItemId,
} from "@t3tools/contracts";
import { withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { AppTextInput } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useProject, useProjects, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "../settings/components/SettingsSection";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  projectChoices?: ReadonlyArray<ThreadHandoffProjectChoice>,
  turnItemId?: TurnItemId,
  /** The chosen machine's name. */
  machine = "",
) {
  const gt = useGT();
  const navigation = useNavigation();
  const thread = useThreadShell(threadRef);
  const source = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const projects = useProjects();
  const mayClone = useEnvironmentScope(targetId ?? null, AuthSourceControlWriteScope);
  const mayCreate = useEnvironmentScope(targetId ?? null, AuthOrchestrationOperateScope);
  const [picked, setPicked] = useState<{ environmentId: EnvironmentId; projectId: ProjectId }>();
  const [query, setQuery] = useState("");
  // What the person typed for a new project, in place of the name it would get.
  const [name, setName] = useState<string>();
  const synced = needsProject
    ? projects.filter((project) => project.environmentId === targetId)
    : [];
  const candidates = handoffProjectCandidates(needsProject ? projectChoices : undefined, synced);
  const key = source?.repositoryIdentity?.canonicalKey;
  const matches =
    key && !projectChoices
      ? synced.filter((project) => project.repositoryIdentity?.canonicalKey === key)
      : [];
  const project =
    candidates.find(
      (candidate) => picked?.environmentId === targetId && picked?.projectId === candidate.id,
    ) ?? (matches.length === 1 ? matches[0] : undefined);
  const remoteUrl = withoutRemoteUrlCredentials(
    source?.repositoryIdentity?.origin?.remoteUrl ??
      source?.repositoryIdentity?.locator.remoteUrl ??
      "",
  );

  const titleOf = (candidate: ThreadHandoffProjectChoice) =>
    handoffNewProjectName(candidate.id) !== null
      ? gt`New project on ${{ machine }}`
      : candidate.id === HANDOFF_NO_PROJECT
        ? gt`No project`
        : candidate.title;
  const newName = project === undefined ? null : handoffNewProjectName(project.id);

  return {
    projectId: project === undefined ? undefined : handoffChoiceId(project.id, name),
    clone:
      needsProject && project === undefined && targetId && mayClone && mayCreate && remoteUrl
        ? () =>
            navigation.dispatch(
              StackActions.push("AddProjectDestination", {
                environmentId: targetId,
                remoteUrl,
                repositoryTitle: source?.title,
                repositoryName: getCloneDirectoryName(remoteUrl),
                subdirectory: source
                  ? projectSubdirectory(source.repositoryIdentity?.rootPath, source.workspaceRoot)
                  : "",
                handoff: { ...threadRef, turnItemId },
              }),
            )
        : undefined,
    picker:
      needsProject && candidates.length > 0 ? (
        <SettingsSection title={gt`Choose a project`}>
          <AppTextInput
            accessibilityLabel={gt`Search projects`}
            placeholder={gt`Search projects`}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {filterHandoffProjects(candidates, query, titleOf).map((candidate, index) => (
            <ListChoiceRow
              key={candidate.id}
              label={titleOf(candidate)}
              {...(candidate.workspaceRoot === undefined
                ? {}
                : { description: candidate.workspaceRoot })}
              selected={project?.id === candidate.id}
              separated={index > 0}
              disabled={disabled}
              onPress={() => {
                if (targetId) setPicked({ environmentId: targetId, projectId: candidate.id });
              }}
            />
          ))}
          {newName === null ? null : (
            <AppTextInput
              accessibilityLabel={gt`New project name`}
              value={name ?? newName}
              onChangeText={setName}
              editable={!disabled}
              maxLength={128}
            />
          )}
        </SettingsSection>
      ) : null,
  };
}
