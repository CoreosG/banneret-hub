import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "./auth.ts";
import { WORKSPACE_FILES_WS_METHODS } from "./workspaceFiles.ts";
import { BANNERET_PORTS_WS_METHODS } from "./banneretPorts.ts";
import { BANNERET_WORKSPACES_WS_METHODS } from "./banneretWorkspaces.ts";
import { BANNERET_RELAY_RPC_SCOPES } from "./banneretRelay.ts";

import { setupSyncMethod } from "./banneretSetupSync.ts";
import { servedSkillsMethod } from "./banneretServedSkills.ts";
import { instructionsMethod } from "./banneretInstructions.ts";
import { ORCHESTRATOR_WATCH_RPC_SCOPES } from "./banneretOrchestratorWatch.ts";
import { PROJECT_ORCHESTRATOR_RPC_SCOPES } from "./banneretProjectOrchestrator.ts";
import { MACHINE_WAKE_RPC_SCOPES } from "./banneretMachineWake.ts";
import { PERSON_DEVICE_RPC_SCOPES } from "./banneretPersonDevices.ts";
import { MEMORY_CHIP_RPC_SCOPES } from "./banneretMemoryChip.ts";
import { ORCHESTRATOR_SETUP_RPC_SCOPES } from "./banneretOrchestratorSetup.ts";
import { CROSS_WORKSPACE_WS_METHODS } from "./banneretCrossWorkspace.ts";
import { BANNERET_LANE_WS_METHODS } from "./banneretLane.ts";
import { BANNERET_RECIPE_WS_METHODS } from "./banneretRecipes.ts";
import { BANNERET_AUTO_BUDGET_WS_METHODS } from "./banneretAutoBudgets.ts";

export const banneretRpcScopes = {
  [setupSyncMethod]: AuthSettingsWriteScope,
  // The handler also refuses any change from a session that is not a person's.
  [servedSkillsMethod]: AuthSettingsWriteScope,
  [instructionsMethod]: AuthSettingsWriteScope,
  [WORKSPACE_FILES_WS_METHODS.move]: AuthFilesystemWriteScope,
  [WORKSPACE_FILES_WS_METHODS.delete]: AuthFilesystemWriteScope,
  [WORKSPACE_FILES_WS_METHODS.makeDirectory]: AuthFilesystemWriteScope,
  [WORKSPACE_FILES_WS_METHODS.createUploadUrl]: AuthFilesystemWriteScope,
  [WORKSPACE_FILES_WS_METHODS.createDownloadUrl]: AuthFilesystemReadScope,
  [BANNERET_PORTS_WS_METHODS.list]: AuthOrchestrationReadScope,
  [BANNERET_WORKSPACES_WS_METHODS.list]: AuthOrchestrationReadScope,
  [BANNERET_WORKSPACES_WS_METHODS.put]: AuthOrchestrationOperateScope,
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwners]: AuthOrchestrationReadScope,
  // The handler also refuses any session that is not a person's.
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair]: AuthEnvironmentMaintainScope,
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue]: AuthOrchestrationOperateScope,
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersHeld]: AuthOrchestrationOperateScope,
  ...BANNERET_RELAY_RPC_SCOPES,
  ...PERSON_DEVICE_RPC_SCOPES,
  ...ORCHESTRATOR_SETUP_RPC_SCOPES,
  ...ORCHESTRATOR_WATCH_RPC_SCOPES,
  ...PROJECT_ORCHESTRATOR_RPC_SCOPES,
  ...MACHINE_WAKE_RPC_SCOPES,
  ...MEMORY_CHIP_RPC_SCOPES,
  "server.banneretFeaturesWatch": AuthOrchestrationReadScope,
  "server.banneretFeaturesSet": AuthSettingsWriteScope,
  "server.banneretSettingsWatch": AuthOrchestrationReadScope,
  // As strict as tool levels: Allow loosens the exact-call approval. The handler also refuses any
  // session that is not a person's (CLI-issued and MCP sessions), whatever its scopes.
  "server.banneretSettingsSet": AuthEnvironmentMaintainScope,
  "server.banneretUsageGuardWatch": AuthOrchestrationReadScope,
  "server.banneretUsageGuardSet": AuthSettingsWriteScope,
  "server.banneretUsageGuardWorkspaceSet": AuthSettingsWriteScope,
  "server.banneretUsageGuardSwitch": AuthOrchestrationOperateScope,
  "server.banneretUsageGuardResume": AuthOrchestrationOperateScope,
  "banneretPause.status": AuthOrchestrationReadScope,
  "banneretPause.change": AuthOrchestrationOperateScope,
  "server.banneretCompanyPause": AuthEnvironmentMaintainScope,
  "server.banneretWorktreeNeeds": AuthOrchestrationReadScope,
  // As strict as storage cleanup's "Delete now": it removes worktrees and branches.
  "server.banneretWorktreeResolve": AuthSettingsWriteScope,
  "server.banneretWorktreeDisk": AuthOrchestrationReadScope,
  // The handler asks linked machines only for a person's session.
  "server.banneretRestartImpact": AuthOrchestrationReadScope,
  "server.banneretThreadMovePlan": AuthOrchestrationReadScope,
  "server.banneretThreadMove": AuthOrchestrationOperateScope,
  "server.banneretThreadCopy": AuthOrchestrationOperateScope,
  // The handlers also refuse any session that is not a person's.
  "server.banneretOpenItems": AuthOrchestrationReadScope,
  "server.banneretOpenItemAct": AuthOrchestrationOperateScope,
  // The handler also refuses any session that is not a person's.
  "server.banneretNeedsResolve": AuthOrchestrationReadScope,
  "server.banneretNeedsWaiting": AuthOrchestrationReadScope,
  "server.banneretNeedsInWorkspace": AuthOrchestrationReadScope,
  // The lane handlers also refuse any session that is not a person's.
  [BANNERET_LANE_WS_METHODS.briefs]: AuthOrchestrationReadScope,
  [BANNERET_LANE_WS_METHODS.setBrief]: AuthOrchestrationOperateScope,
  // The recipe handlers also refuse any session that is not a person's.
  [BANNERET_RECIPE_WS_METHODS.list]: AuthOrchestrationReadScope,
  [BANNERET_RECIPE_WS_METHODS.runs]: AuthOrchestrationReadScope,
  [BANNERET_RECIPE_WS_METHODS.save]: AuthOrchestrationOperateScope,
  [BANNERET_RECIPE_WS_METHODS.remove]: AuthOrchestrationOperateScope,
  [BANNERET_RECIPE_WS_METHODS.decide]: AuthOrchestrationOperateScope,
  [BANNERET_RECIPE_WS_METHODS.startSetup]: AuthOrchestrationOperateScope,
  [BANNERET_RECIPE_WS_METHODS.readSetup]: AuthOrchestrationReadScope,
  // The budget handlers also refuse any session that is not a person's.
  [BANNERET_AUTO_BUDGET_WS_METHODS.get]: AuthOrchestrationReadScope,
  [BANNERET_AUTO_BUDGET_WS_METHODS.waits]: AuthOrchestrationReadScope,
  [BANNERET_AUTO_BUDGET_WS_METHODS.set]: AuthOrchestrationOperateScope,
  // Who may reach threads here is access, as approving a client is.
  [CROSS_WORKSPACE_WS_METHODS.list]: AuthAccessReadScope,
  [CROSS_WORKSPACE_WS_METHODS.act]: AuthAccessWriteScope,
} as const;
