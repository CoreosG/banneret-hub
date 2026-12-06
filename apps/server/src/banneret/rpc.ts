export { makeScratchLaunch } from "./scratchCreation.ts";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  setupSyncMethod,
  type SetupSyncInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as WorkspaceFiles from "../workspace/WorkspaceFiles.ts";
import * as ListeningPorts from "../preview/ListeningPorts.ts";
import { PauseThreadRelay, pauseRpcHandlers } from "./Pause.ts";
import * as BanneretFeatures from "./Features.ts";
import { UsageGuard } from "./usageGuard/Guard.ts";
import * as UsageGuardService from "./usageGuard/Service.ts";
import * as ThreadSettings from "./plugins/threadSettings.ts";
import { scratchOwnershipRpcHandlers } from "./ScratchOwnership.ts";
import { isPersonSession, isVerifiedPersonSession } from "./personSession.ts";
import { guardLaneChat, laneBriefRpcHandlers, makeLaneAccess } from "./chat/LaneBriefs.ts";
import { openItemRpcHandlers } from "./OpenItemsRpc.ts";
import { needsResolveRpcHandlers } from "./NeedsLocators.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import * as BanneretWorkspaces from "./Workspaces.ts";
import * as BanneretEnrolment from "./relay/Enrolment.ts";
import * as BanneretRelayFeed from "./relay/RelayFeed.ts";
import { WorkflowDocuments } from "./relay/WorkflowDocument.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import { Trackers } from "./trackers.ts";
import * as ThreadMove from "./ThreadMove.ts";
import { DirectoryProjects } from "./files/DirectoryProjects.ts";
import * as WorktreeJanitor from "./worktrees/Janitor.ts";

import * as OrchestratorWatch from "./OrchestratorWatch.ts";
import { projectOrchestratorRpcHandlers } from "./ProjectOrchestratorLive.ts";
import { SetupSync } from "./setupSync/Service.ts";

export const handlers = Effect.fnUntraced(function* (
  session: EnvironmentAuth.AuthenticatedSession,
  serverAuth: EnvironmentAuth.EnvironmentAuth["Service"],
) {
  const laneAccess = yield* makeLaneAccess;
  return {
    ...WorkspaceFiles.rpcHandlers,
    "banneretPorts.list": ({ workspaceId }: { readonly workspaceId?: string | null }) =>
      Effect.flatMap(BanneretFeatures.machineFeatureEnabled("portsPanel", workspaceId), (on) =>
        on
          ? ListeningPorts.rpcHandlers["banneretPorts.list"]()
          : Effect.succeed({ ports: [], serverPort: null, code: "feature_unavailable" as const }),
      ),
    ...(yield* pauseRpcHandlers),
    ...BanneretWorkspaces.rpcHandlers,
    ...scratchOwnershipRpcHandlers(isPersonSession(session, serverAuth)),
    ...BanneretFeatures.rpcHandlers,
    ...UsageGuardService.rpcHandlers(isVerifiedPersonSession(session, serverAuth)),
    ...ThreadSettings.rpcHandlers(isPersonSession(session, serverAuth)),
    ...BanneretEnrolment.rpcHandlers,
    ...BanneretRelayFeed.rpcHandlers,
    [BANNERET_RELAY_FEED_WS_METHODS.chat]: guardLaneChat(
      isVerifiedPersonSession(session, serverAuth),
      laneAccess,
      BanneretRelayFeed.sessionRpcHandlers(isVerifiedPersonSession(session, serverAuth))[
        BANNERET_RELAY_FEED_WS_METHODS.chat
      ],
    ),
    ...(yield* laneBriefRpcHandlers(isVerifiedPersonSession(session, serverAuth), laneAccess)),
    ...WorktreeJanitor.rpcHandlers,
    ...ThreadMove.rpcHandlers(session),
    ...(yield* openItemRpcHandlers(isVerifiedPersonSession(session, serverAuth))),
    ...(yield* projectOrchestratorRpcHandlers(isVerifiedPersonSession(session, serverAuth))),
    ...(yield* needsResolveRpcHandlers(isVerifiedPersonSession(session, serverAuth))),
    [setupSyncMethod]: (input: SetupSyncInput) =>
      Effect.flatMap(SetupSync, (service) => service.run(input)),
    ...LeaseService.sessionHandlers(session, serverAuth),
    ...(yield* crossWorkspaceRpcHandlers(isPersonSession(session, serverAuth))),
    ...OrchestratorWatch.rpcHandlers(isPersonSession(session, serverAuth)),
  };
});

// Capture the host services before building each authenticated session's RPC layer.
export const sessionServices = Effect.gen(function* () {
  const banneretEnrolment = yield* BanneretEnrolment.BanneretEnrolment;
  const banneretRelayFeed = yield* BanneretRelayFeed.BanneretRelayFeed;
  const leaseService = yield* LeaseService.LeaseService;
  const trackers = yield* Trackers;
  const workflowDocuments = yield* WorkflowDocuments;
  const worktreeJanitor = yield* WorktreeJanitor.WorktreeJanitor;
  const features = yield* BanneretFeatures.Features;
  const usageGuard = yield* UsageGuard;
  const setupSync = yield* SetupSync;
  const pauseThreadRelay = yield* PauseThreadRelay;
  const directoryProjects = yield* DirectoryProjects;
  // Without it the Banneret menu lists every write tool, not the ones the thread's agent is offered.
  const offeredBuiltins = yield* ThreadSettings.OfferedBuiltins;
  return Layer.mergeAll(
    Layer.succeed(BanneretEnrolment.BanneretEnrolment, banneretEnrolment),
    Layer.succeed(BanneretRelayFeed.BanneretRelayFeed, banneretRelayFeed),
    Layer.succeed(LeaseService.LeaseService, leaseService),
    Layer.succeed(Trackers, trackers),
    Layer.succeed(WorkflowDocuments, workflowDocuments),
    Layer.succeed(WorktreeJanitor.WorktreeJanitor, worktreeJanitor),
    Layer.succeed(BanneretFeatures.Features, features),
    Layer.succeed(UsageGuard, usageGuard),
    Layer.succeed(PauseThreadRelay, pauseThreadRelay),
    Layer.succeed(DirectoryProjects, directoryProjects),
    Layer.succeed(SetupSync, setupSync),
    Layer.succeed(ThreadSettings.OfferedBuiltins, offeredBuiltins),
  );
});
