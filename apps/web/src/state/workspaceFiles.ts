import { WORKSPACE_FILES_WS_METHODS } from "@t3tools/contracts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

// One workspace's mutations run in order, so a move cannot race the delete queued after it.
const scheduler = createAtomCommandScheduler();
const byWorkspace = {
  mode: "serial" as const,
  key: ({ environmentId, input }: { environmentId: string; input: { cwd: string } }) =>
    `${environmentId}\u0000${input.cwd}`,
};
const runtime = connectionAtomRuntime;

/** Banneret Hub: file-explorer operations against a workspace on any connected environment. */
export const workspaceFilesEnvironment = {
  move: createEnvironmentRpcCommand(runtime, {
    label: "environment-data:workspace-files:move",
    tag: WORKSPACE_FILES_WS_METHODS.move,
    scheduler,
    concurrency: byWorkspace,
  }),
  delete: createEnvironmentRpcCommand(runtime, {
    label: "environment-data:workspace-files:delete",
    tag: WORKSPACE_FILES_WS_METHODS.delete,
    scheduler,
    concurrency: byWorkspace,
  }),
  makeDirectory: createEnvironmentRpcCommand(runtime, {
    label: "environment-data:workspace-files:make-directory",
    tag: WORKSPACE_FILES_WS_METHODS.makeDirectory,
    scheduler,
    concurrency: byWorkspace,
  }),
  createUploadUrl: createEnvironmentRpcCommand(runtime, {
    label: "environment-data:workspace-files:create-upload-url",
    tag: WORKSPACE_FILES_WS_METHODS.createUploadUrl,
  }),
  createDownloadUrl: createEnvironmentRpcCommand(runtime, {
    label: "environment-data:workspace-files:create-download-url",
    tag: WORKSPACE_FILES_WS_METHODS.createDownloadUrl,
  }),
};
