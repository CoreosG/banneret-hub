import * as RecipeSetupScanner from "./chat/recipeSetupScanner.ts";
import * as RecipeSetupSearch from "./chat/recipeSetupSearch.ts";
import * as RecipeSetupGuest from "./chat/recipeSetupGuest.ts";
import * as RecipeSetupHttp from "./chat/recipeSetupHttp.ts";
import { handoffRecovery } from "./sources/providerLeases.ts";
import * as ScratchPromotionGuard from "./scratchPromotionGuard.ts";
import * as HandoffGuard from "./handoffGuard.ts";
import { httpDispatchLayer } from "./httpDispatch.ts";
import * as RestartImpact from "./restartImpact.ts";
import { ownerConfirmationLayer } from "./ownerConfirmations.ts";
import { pairingTransport } from "./peerPairingDispatch.ts";
import * as PeerDispatch from "./peerSensitiveDispatch.ts";
import * as ScratchShellViews from "./scratchShellViews.ts";
import * as ProjectShellViews from "./projectShellViews.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import * as WorkspaceFiles from "../workspace/WorkspaceFiles.ts";
import * as BanneretRelayFeed from "./relay/RelayFeed.ts";
import * as WorkflowDocument from "./relay/WorkflowDocument.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as Features from "./Features.ts";
import * as Pause from "./Pause.ts";
import { enableRevocationGuard, pairingCleanupLayer } from "./personSession.ts";
import * as OrchestratorWatch from "./OrchestratorWatch.ts";
import * as WorktreeJanitor from "./worktrees/Janitor.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ReviewHosts from "./chat/ReviewHosts.ts";
import * as Trackers from "./trackers.ts";
import * as DirectoryProjects from "./files/DirectoryProjects.ts";
import { layerPoolHostIdCheck } from "./relay/Enrolment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { ThreadHandoff as ThreadHandoffService } from "../peer/handoff/ThreadHandoff.ts";

import { offeredLayer } from "./plugins/threadSettings.ts";
import * as SetupSync from "./setupSync/Service.ts";
import * as ServedSkills from "./skills/ServedSkills.ts";
import * as Instructions from "./instructions/Instructions.ts";
import * as CompanyFolderBackfill from "./companyFolderBackfill.ts";
import * as CompanyThresholdsWatch from "./resources/CompanyThresholdsWatch.ts";
import * as PeerTranscriptHttp from "./peerTranscriptHttp.ts";
import * as PersonaSeatRuns from "./personas/seatRuns.ts";

export const httpRoutes = RecipeSetupHttp.layer.pipe(
  Layer.provideMerge(httpDispatchLayer),
  // A linked machine asks over HTTP what a restart here would stop.
  Layer.provide(RestartImpact.layer),
);

// Signed transfers recheck the token's path and owner using live host services outside an RPC session.
export const withTransferServices = HttpRouter.provideRequest(
  Layer.merge(
    Layer.effect(DirectoryProjects.DirectoryProjects, DirectoryProjects.DirectoryProjects),
    Layer.effect(Features.Features, Features.Features),
  ),
);
const fileTransferRoutes = Layer.merge(
  WorkspaceFiles.layerUploadRoute,
  WorkspaceFiles.layerDownloadRoute,
).pipe(withTransferServices);

// The lifecycle sits above the feed: its memory work asks the feed who owns memory. Below it, the
// feed reference would silently answer with its never-joined default.
const services = Layer.mergeAll(
  layerPoolHostIdCheck,
  fileTransferRoutes,
  Orchestrator.lifecycle,
  Layer.effectDiscard(Effect.sync(enableRevocationGuard)),
  pairingCleanupLayer,
  ownerConfirmationLayer,
  OrchestratorWatch.layer,
  CompanyThresholdsWatch.layer,
  handoffRecovery,
  Pause.layer,
  offeredLayer,
  SetupSync.layer.pipe(Layer.provide(ProjectStore.layer)),
  CompanyFolderBackfill.layer.pipe(Layer.provide(ProjectStore.layer)),
  ProjectShellViews.layer,
  ScratchShellViews.layer,
  RecipeSetupGuest.layer,
  RecipeSetupScanner.layer,
  RecipeSetupSearch.layer,
  ScratchPromotionGuard.layer,
  HandoffGuard.layer,
).pipe(
  Layer.provideMerge(
    DirectoryProjects.layer.pipe(
      Layer.provide(ProjectStore.layer),
      Layer.provide(GitVcsDriver.layer),
    ),
  ),
  Layer.provideMerge(httpRoutes),
  Layer.provideMerge(BanneretRelayFeed.layer),
  // Below the feed, which tells it when the company's skills change.
  Layer.provideMerge(ServedSkills.layer),
  Layer.provideMerge(Instructions.layer.pipe(Layer.provide(ProjectStore.layer))),
  Layer.provideMerge(LeaseService.layer),
  // Below both: the feed writes each relay's workflow document, take and release read it.
  Layer.provideMerge(WorkflowDocument.layer),
  Layer.provideMerge(WorktreeJanitor.layer.pipe(Layer.provide(ProjectionStoreV2.layer))),
  // Last, so every service above finds trackers; its default finds none.
  Layer.provide(ReviewHosts.layer),
  Layer.provideMerge(Trackers.layer),
);

export const ThreadHandoff = {
  ThreadHandoff: ThreadHandoffService,
  layer: services.pipe(Layer.provideMerge(HandoffGuard.threadHandoffLayer)),
};
/** What an environment serves to the environments linked to it. */
export const LinkThreadHttp = {
  layer: Layer.mergeAll(PeerTranscriptHttp.layer, PersonaSeatRuns.layer),
};
// The route layer shares the link, its guarded client, and outbound pairing approval.
export const PeerMcpClient = {
  layer: PeerDispatch.layer.pipe(Layer.provideMerge(pairingTransport)),
};
export * as WorkflowForge from "./workflowSensitiveDispatch.ts";
