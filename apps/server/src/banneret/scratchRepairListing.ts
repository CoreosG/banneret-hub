// Banneret Hub: what the ownership repair shows a person: the No project threads on this machine, and
// where each may go. It reads through the engine directly, not through the ownership-annotated thread
// views, because those wait on the lock the repair holds.
import {
  DEFAULT_WORKSPACE_LABEL,
  ScratchOwnersRepairError,
  type ScratchOwnersRepairResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { readForMemory } from "./Workspaces.ts";

export interface ScratchRepairListing {
  readonly threads: ScratchOwnersRepairResult["unassigned"];
  readonly targets: ScratchOwnersRepairResult["targets"];
}

const unavailable = () =>
  new ScratchOwnersRepairError({ message: "This machine could not list its No project threads." });

export const scratchRepairListing = Effect.gen(function* () {
  const engine = Option.getOrUndefined(yield* Effect.serviceOption(OrchestratorV2));
  const projects = Option.getOrUndefined(yield* Effect.serviceOption(ProjectService));
  const folders = Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders));
  if (!engine || !projects || !folders) return yield* unavailable();
  const scratch = new Set<string>();
  for (const project of yield* projects.listShells())
    if (project.legacyScratch || (yield* folders.isScratchProject(project.id)))
      scratch.add(project.id);
  const snapshot = yield* Effect.flatten(engine.readShellSnapshot());
  const threads = [...snapshot.threads, ...snapshot.archivedThreads]
    .filter((thread) => scratch.has(thread.projectId))
    .map((thread) => ({ threadId: thread.id, title: thread.title }));
  // The people who may assign a thread into a workspace are those who may move one there.
  const enrolment = yield* BanneretEnrolment;
  const targets = [{ id: "personal", name: DEFAULT_WORKSPACE_LABEL }];
  for (const workspace of yield* readForMemory) {
    if (workspace.deleted) continue;
    if (workspace.kind === "enterprise") {
      if (!workspace.relay) continue;
      const status = yield* enrolment.status(workspace.relay.origin);
      if (
        status.state !== "configured" ||
        status.workspaceId !== workspace.id ||
        status.me?.admission !== "member"
      )
        continue;
    }
    targets.push({ id: workspace.id, name: workspace.name });
  }
  return { threads, targets } satisfies ScratchRepairListing;
}).pipe(Effect.mapError(unavailable));

/** Every thread the engine knows, archived ones included. */
export const existingThreadIds = Effect.gen(function* () {
  const engine = Option.getOrUndefined(yield* Effect.serviceOption(OrchestratorV2));
  if (!engine) return yield* unavailable();
  const snapshot = yield* Effect.flatten(engine.readShellSnapshot());
  return new Set<string>([...snapshot.threads, ...snapshot.archivedThreads].map(({ id }) => id));
}).pipe(Effect.mapError(unavailable));
