// Removing project entries and their threads, from Project settings and the sidebar's project menu.
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import { mapAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { leaveRemovedProject } from "../banneret/leaveRemovedProject";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { m } from "../i18n/messages";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { readLocalApi } from "../localApi";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { readThreadShells, waitForProjectRemoval } from "../state/entities";
import { readUnloadedThreadCount } from "../state/olderSettledShelf";
import { projectEnvironment } from "../state/projects";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { checkProjectAccess, reportProjectFailure } from "./useProjectGroupUpdate";

export interface ProjectRemoval {
  /** The checkouts to remove. */
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  /** Every checkout of the project; unsent drafts move to one that stays. */
  readonly allMembers: ReadonlyArray<SidebarProjectGroupMember>;
  /** The checkouts on screen, which `members` may be only some of. */
  readonly groupMemberCount: number;
  readonly hasOtherMembers: boolean;
  readonly displayName: string;
}

/**
 * Deletes project entries and their threads after a confirm; files on disk are kept. Resolves true
 * once every one of `members` is gone.
 */
export function useRemoveProject() {
  const gt = useGT();
  const router = useRouter();
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });

  return async ({
    members,
    allMembers,
    groupMemberCount,
    hasOtherMembers,
    displayName,
  }: ProjectRemoval): Promise<boolean> => {
    if (checkProjectAccess(members, gt`Failed to remove project`)) return false;
    const api = readLocalApi();
    if (!api) return false;

    const threads = readThreadShells();
    const { projectThreads, confirmationMessage } = planProjectRemoval(
      {
        members,
        groupMemberCount,
        hasOtherMembers,
        displayName,
        threads,
        unloadedThreadCount: readUnloadedThreadCount(members, threads),
        wholeProjectNote: gt`Deletes the project entry and its threads. Files on disk are not touched.`,
      },
      m,
    );
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(confirmationMessage, { variant: "destructive" }),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return false;
    if (checkProjectAccess(members, gt`Failed to remove project`)) return false;

    const draftStore = useComposerDraftStore.getState();
    const remainingMember = allMembers.find(
      (candidate) =>
        !members.some(
          (member) =>
            member.environmentId === candidate.environmentId && member.id === candidate.id,
        ),
    );
    for (const member of members) {
      if (checkProjectAccess([member], gt`Failed to remove project`)) return false;
      const memberThreads = projectThreads.filter(
        (thread) => thread.environmentId === member.environmentId && thread.projectId === member.id,
      );
      const result = mapAtomCommandResult(
        await deleteProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            force: true,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        reportProjectFailure(gt`Failed to remove "${{ title: member.title }}"`, result);
        return false;
      }
      const projectRef = scopeProjectRef(member.environmentId, member.id);
      await waitForProjectRemoval(projectRef);
      const threadRefs = memberThreads.map((thread) =>
        scopeThreadRef(thread.environmentId, thread.id),
      );
      releaseProjectDraftUploads(projectRef, threadRefs);
      // A checkout holds its ordinary draft plus one draft per thread group; move them all.
      if (remainingMember) {
        const drafts = Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey);
        for (const [draftId, draft] of drafts) {
          if (draft.environmentId !== member.environmentId || draft.projectId !== member.id) {
            continue;
          }
          if (draft.promotedTo) continue;
          draftStore.setDraftThreadContext(DraftId.make(draftId), {
            projectRef: scopeProjectRef(remainingMember.environmentId, remainingMember.id),
            environmentSelection: "manual",
            loadBalancedEnvironmentId: null,
          });
        }
      }
      // Before the drafts still in this project are cleared: their tabs go too.
      leaveRemovedProject(router, projectRef, threadRefs);
      draftStore.clearProjectDraftThreadId(projectRef);
    }
    return true;
  };
}
