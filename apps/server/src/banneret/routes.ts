import * as Layer from "effect/Layer";
import * as WorkspaceFiles from "../workspace/WorkspaceFiles.ts";
import * as BanneretEnrolment from "./relay/Enrolment.ts";
import * as BanneretFacts from "./relay/Facts.ts";
import * as BanneretRelayFeed from "./relay/RelayFeed.ts";
import * as WorkflowDocument from "./relay/WorkflowDocument.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as WorktreeJanitor from "./worktrees/Janitor.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ReviewHosts from "./chat/ReviewHosts.ts";
import * as Trackers from "./trackers.ts";

export const files = Layer.merge(
  WorkspaceFiles.layerUploadRoute,
  WorkspaceFiles.layerDownloadRoute,
);
// The lifecycle sits above the feed: its memory work asks the feed who owns memory. Below it, the
// feed reference would silently answer with its never-joined default.
export const services = Orchestrator.lifecycle.pipe(
  Layer.provideMerge(BanneretRelayFeed.layer),
  Layer.provideMerge(LeaseService.layer),
  // Below both: the feed writes each relay's workflow document, take and release read it.
  Layer.provideMerge(WorkflowDocument.layer),
  Layer.provideMerge(BanneretEnrolment.layer.pipe(Layer.provide(BanneretFacts.layer))),
  Layer.provideMerge(WorktreeJanitor.layer.pipe(Layer.provide(ProjectionStoreV2.layer))),
  // Last, so every service above finds trackers; its default finds none.
  Layer.provide(ReviewHosts.layer),
  Layer.provideMerge(Trackers.layer),
);
