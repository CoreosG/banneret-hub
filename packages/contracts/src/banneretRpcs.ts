import {
  WsWorkspaceFilesCreateDownloadUrlRpc,
  WsWorkspaceFilesCreateUploadUrlRpc,
  WsWorkspaceFilesDeleteRpc,
  WsWorkspaceFilesMakeDirectoryRpc,
  WsWorkspaceFilesMoveRpc,
} from "./workspaceFiles.ts";
import { WsBanneretPortsListRpc } from "./banneretPorts.ts";
import {
  WsBanneretWorkspacesListRpc,
  WsBanneretWorkspacesPutRpc,
  WsScratchOwnersRpc,
} from "./banneretWorkspaces.ts";
import { BANNERET_RELAY_RPCS } from "./banneretRelay.ts";
import { pauseRpcs } from "./banneretPause.ts";
import { banneretWorktreeRpcs } from "./banneretWorktrees.ts";
import { banneretThreadMoveRpcs } from "./banneretThreadMove.ts";
import { banneretFeatureRpcs } from "./banneretFeatures.ts";
import { workspaceRelayRpcs } from "./banneretWorkspaceRelay.ts";

import { setupSyncRpc } from "./banneretSetupSync.ts";

export const banneretRpcs = [
  setupSyncRpc,
  WsWorkspaceFilesMoveRpc,
  WsWorkspaceFilesDeleteRpc,
  WsWorkspaceFilesMakeDirectoryRpc,
  WsWorkspaceFilesCreateUploadUrlRpc,
  WsWorkspaceFilesCreateDownloadUrlRpc,
  WsBanneretPortsListRpc,
  WsBanneretWorkspacesListRpc,
  WsBanneretWorkspacesPutRpc,
  WsScratchOwnersRpc,
  ...BANNERET_RELAY_RPCS,
  ...pauseRpcs,
  ...banneretFeatureRpcs,
  ...workspaceRelayRpcs,
  ...banneretWorktreeRpcs,
  ...banneretThreadMoveRpcs,
] as const;
