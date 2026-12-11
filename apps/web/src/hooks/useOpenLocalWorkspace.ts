import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { useAtomValue } from "@effect/atom-react";
import type { DesktopAppActivationRequest } from "@t3tools/contracts";
import { msg } from "gt-react";

import { resolveReAdd } from "../banneret/archivedProjectChoice";
import { claimNewProject } from "../banneret/claimNewProject";
import { useWorkspacesStore } from "../banneret/workspacesStore";
import { handleDesktopAppActivationRequest } from "../desktopAppActivation";
import { m } from "../i18n/messages";
import { newProjectId } from "../lib/utils";
import { readProjects, waitForProject } from "../state/entities";
import { useEnvironment } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { reportProjectFailure } from "./useProjectGroupUpdate";
import { useNewThreadHandler } from "./useHandleNewThread";

/**
 * Opens a folder on this computer as a project in this computer's environment: an
 * existing project opens (an archived one only if asked for), a new one is added. Used by `t3 <dir>`
 * activations and folders dropped on the sidebar. `ready` is false until that
 * environment's projects have loaded, so a known folder is not added twice.
 */
export function useOpenLocalWorkspace() {
  const localEnvironment = useEnvironment(useAtomValue(localEnvironmentIdAtom));
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const openThread = useNewThreadHandler();
  const shellHasSnapshot = useEnvironmentShellHasSnapshot(localEnvironment?.environmentId ?? null);
  const ready =
    localEnvironment?.connection.phase === "connected" &&
    localEnvironment.serverConfig !== null &&
    shellHasSnapshot;

  const open = (request: DesktopAppActivationRequest) => {
    let startFresh = false;
    return handleDesktopAppActivationRequest(request, {
      getTarget: () => {
        if (
          localEnvironment?.connection.phase !== "connected" ||
          localEnvironment.serverConfig === null
        ) {
          return null;
        }
        return {
          environmentId: localEnvironment.environmentId,
          platform: localEnvironment.serverConfig.environment.platform.os,
        };
      },
      findProject: async (environmentId, workspaceRoot) => {
        const readd = await resolveReAdd(
          findProjectByPath(
            readProjects().filter((project) => project.environmentId === environmentId),
            workspaceRoot,
          ),
        );
        if (readd.action === "cancel") return "dismissed";
        if (readd.action === "create") {
          startFresh = readd.startFresh;
          return null;
        }
        if (readd.restore) {
          void updateProject({
            environmentId,
            input: { projectId: readd.project.id, archived: false },
          }).then((result) => reportProjectFailure(m(msg("Failed to unarchive project")), result));
        }
        return readd.project;
      },
      createProject: async (environmentId, workspaceRoot) => {
        const projectId = newProjectId();
        const workspaceId = useWorkspacesStore.getState().activeId;
        const result = await createProject({
          environmentId,
          input: {
            projectId,
            title: inferProjectTitleFromPath(workspaceRoot),
            workspaceRoot,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
            ...(startFresh ? { startFresh } : {}),
          },
        });
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          throw error instanceof Error
            ? error
            : new Error(m(msg("T3 Code could not add the project.")));
        }
        claimNewProject(workspaceId, { ...result.value, environmentId });
        return projectId;
      },
      waitForProject: async (projectRef) => {
        await waitForProject(projectRef);
      },
      openThread: (projectRef) => openThread(projectRef),
    });
  };

  return { ready, open };
}
