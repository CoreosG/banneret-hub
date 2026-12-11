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
  WsScratchOwnersRepairRpc,
  WsScratchOwnersContinueRpc,
  WsScratchOwnersHeldRpc,
} from "./banneretWorkspaces.ts";
import { BANNERET_RELAY_RPCS } from "./banneretRelay.ts";
import { pauseRpcs } from "./banneretPause.ts";
import { banneretWorktreeRpcs } from "./banneretWorktrees.ts";
import { banneretRestartImpactRpc } from "./banneretRestartImpact.ts";
import { crossWorkspaceRpcs } from "./banneretCrossWorkspace.ts";
import { banneretLaneRpcs } from "./banneretLane.ts";
import { banneretRecipeRpcs } from "./banneretRecipes.ts";
import { banneretAutoBudgetRpcs } from "./banneretAutoBudgets.ts";
import { banneretThreadMoveRpcs } from "./banneretThreadMove.ts";
import { banneretOpenItemRpcs } from "./banneretOpenItems.ts";
import { banneretNeedsLocatorRpcs } from "./banneretNeedsLocator.ts";
import { banneretFeatureRpcs } from "./banneretFeatures.ts";
import { usageGuardRpcs } from "./banneretUsageGuard.ts";
import { banneretSettingsRpcs } from "./banneretThreadSettings.ts";

import { OrchestratorWatchRpc } from "./banneretOrchestratorWatch.ts";
import { machineWakeRpcs } from "./banneretMachineWake.ts";
import { projectOrchestratorRpcs } from "./banneretProjectOrchestrator.ts";
import { firstDeviceChangesRpc, personDeviceRpc } from "./banneretPersonDevices.ts";
import { orchestratorSetupRpc } from "./banneretOrchestratorSetup.ts";
import { setupSyncRpc } from "./banneretSetupSync.ts";
import { servedSkillsRpc } from "./banneretServedSkills.ts";
import { instructionsRpc } from "./banneretInstructions.ts";
import { memoryChipRpcs } from "./banneretMemoryChip.ts";

export const banneretRpcs = [
  banneretRestartImpactRpc,
  setupSyncRpc,
  servedSkillsRpc,
  instructionsRpc,
  WsWorkspaceFilesMoveRpc,
  WsWorkspaceFilesDeleteRpc,
  WsWorkspaceFilesMakeDirectoryRpc,
  WsWorkspaceFilesCreateUploadUrlRpc,
  WsWorkspaceFilesCreateDownloadUrlRpc,
  WsBanneretPortsListRpc,
  WsBanneretWorkspacesListRpc,
  WsBanneretWorkspacesPutRpc,
  WsScratchOwnersRpc,
  WsScratchOwnersRepairRpc,
  WsScratchOwnersContinueRpc,
  WsScratchOwnersHeldRpc,
  ...BANNERET_RELAY_RPCS,
  ...pauseRpcs,
  ...banneretFeatureRpcs,
  ...usageGuardRpcs,
  ...banneretSettingsRpcs,
  ...banneretWorktreeRpcs,
  ...banneretThreadMoveRpcs,
  ...banneretOpenItemRpcs,
  ...banneretNeedsLocatorRpcs,
  ...crossWorkspaceRpcs,
  ...banneretLaneRpcs,
  ...banneretRecipeRpcs,
  ...banneretAutoBudgetRpcs,
  personDeviceRpc,
  firstDeviceChangesRpc,
  orchestratorSetupRpc,
  OrchestratorWatchRpc,
  ...projectOrchestratorRpcs,
  ...machineWakeRpcs,
  ...memoryChipRpcs,
] as const;
