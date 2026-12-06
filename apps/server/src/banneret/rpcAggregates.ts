import { BANNERET_RELAY_RPC_AGGREGATES } from "@t3tools/contracts";

import { ORCHESTRATOR_WATCH_RPC_AGGREGATES, setupSyncMethod } from "@t3tools/contracts";

export const rpcAggregates = {
  "workspaceFiles.move": "workspace",
  "workspaceFiles.delete": "workspace",
  "workspaceFiles.makeDirectory": "workspace",
  "workspaceFiles.createUploadUrl": "workspace",
  "workspaceFiles.createDownloadUrl": "workspace",
  "banneretPorts.list": "preview",
  "banneretWorkspaces.list": "orchestration",
  "banneretWorkspaces.put": "orchestration",
  "server.banneretScratchOwnersRepair": "orchestration",
  ...BANNERET_RELAY_RPC_AGGREGATES,
  ...ORCHESTRATOR_WATCH_RPC_AGGREGATES,
  "server.banneretFeaturesWatch": "orchestration",
  "server.banneretFeaturesSet": "orchestration",
  "server.banneretSettingsWatch": "orchestration",
  "server.banneretSettingsSet": "orchestration",
  [setupSyncMethod]: "orchestration",
  "banneretPause.status": "orchestration",
  "banneretPause.change": "orchestration",
  "server.banneretCompanyPause": "banneret-relay",
  "server.banneretWorktreeNeeds": "vcs",
  "server.banneretWorktreeResolve": "vcs",
  "server.banneretWorktreeDisk": "vcs",
  "server.banneretThreadMovePlan": "orchestration",
  "server.banneretThreadMove": "orchestration",
  "server.banneretThreadCopy": "orchestration",
  "server.banneretPeerGrants": "orchestration",
  "server.banneretPeerGrantRevoke": "orchestration",
} as const;
