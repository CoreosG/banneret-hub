import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useRouter } from "@tanstack/react-router";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { msg } from "gt-react";

import { leaveRemovedProject } from "../banneret/leaveRemovedProject";
import { useComposerDraftStore } from "../composerDraftStore";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { waitForProjectRemoval } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";

export function useRemoveClonedProject() {
  const router = useRouter();
  const deleteProject = useAtomCommand(projectEnvironment.delete, { reportFailure: false });

  return async (projectRef: ScopedProjectRef) => {
    const result = await deleteProject({
      environmentId: projectRef.environmentId,
      // Leave deletion unforced so a thread created since the failed clone cannot be silently deleted.
      input: { projectId: projectRef.projectId },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to remove project")),
          description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
        }),
      );
      return false;
    }
    await waitForProjectRemoval(projectRef);
    releaseProjectDraftUploads(projectRef);
    // Reads the route after deletion; the user may have left this project.
    leaveRemovedProject(router, projectRef, []);
    useComposerDraftStore.getState().clearProjectDraftThreadId(projectRef);
    return true;
  };
}
