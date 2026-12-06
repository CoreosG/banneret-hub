import { BanneretThreadMoveError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ThreadWorkspaceError, ThreadWorkspaceService } from "../project/ThreadWorkspaceService.ts";
import { requireNoThreadLease, withThreadLeaseLock } from "./lease/ThreadLeaseOwnership.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { clearScratchOwner, recordScratchOwner } from "./ScratchOwnership.ts";
import { authorizeWorkspaceTransfer } from "./workspaceThreadMove.ts";
import { readForMemory } from "./Workspaces.ts";

const guard = Effect.fn("Banneret.guardScratchPromotion")(function* (
  input: Parameters<ThreadWorkspaceService["Service"]["promote"]>[0],
) {
  const threads = yield* ThreadManagementService;
  const folders = yield* ManagedProjectFolders;
  const projects = yield* ProjectService;
  const thread = yield* threads.getThreadShell(input.threadId);
  if (!thread) return [];
  const source = yield* projects.getShell(thread.projectId);
  const folder = thread.worktreePath ?? Option.getOrUndefined(source)?.workspaceRoot;
  if (!folder) return [];
  const identity = yield* (yield* ProjectEnrichmentService).readRepositoryIdentity(folder);
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const target = ownerOf(
    ownersByKey(yield* readForMemory),
    {
      id: thread.projectId,
      workspaceRoot: folder,
      repositoryIdentity: identity,
    },
    environment,
  );
  if (target === null)
    return yield* new BanneretThreadMoveError({
      message: "This folder has conflicting workspace owners.",
    });
  const snapshot = yield* Effect.flatten(threads.readShellSnapshot({ worktreePath: folder }));
  const candidates = new Map(
    [...snapshot.threads, ...snapshot.archivedThreads, thread].map((shell) => [shell.id, shell]),
  );
  const adopted = [];
  for (const candidate of candidates.values()) {
    if (!(yield* folders.isScratchProject(candidate.projectId))) continue;
    yield* requireNoThreadLease(candidate.id);
    yield* authorizeWorkspaceTransfer(
      candidate,
      { threadId: candidate.id, projectId: null },
      undefined,
      target?.id ?? "personal",
    );
    adopted.push(candidate.id);
  }
  return adopted;
});

/**
 * Upstream's Move to project, under the Hub's thread-move rules: no lease on the thread, and no
 * move across workspaces (a person moves those with Banneret's own thread move, which asks). A
 * company thread moved to No project stays the company's; a folder repair also needs every thread
 * rooted in the project free of a lease. Returns the workspace a No project move keeps.
 */
const guardMove = Effect.fn("Banneret.guardWorkspaceMove")(function* (
  input: Parameters<ThreadWorkspaceService["Service"]["moveWorkspace"]>[0],
) {
  const threads = yield* ThreadManagementService;
  const thread = yield* threads.getThreadShell(input.threadId);
  if (!thread) return undefined;
  yield* requireNoThreadLease(input.threadId);
  if (input.target.type === "project-directory") {
    const snapshot = yield* threads.getShellSnapshot({ projectId: thread.projectId });
    for (const sibling of [...snapshot.threads, ...snapshot.archivedThreads])
      if (sibling.worktreePath === null) yield* requireNoThreadLease(sibling.id);
  }
  const { source } = yield* authorizeWorkspaceTransfer(thread, {
    threadId: input.threadId,
    projectId: input.target.type === "project" ? input.target.projectId : null,
  });
  // A folder may belong to any workspace; a company thread moves into one with Banneret's move.
  if (source.owner && input.target.type === "directory")
    return yield* new BanneretThreadMoveError({
      message: `Move this ${source.owner.name} thread with Move to workspace.`,
    });
  return input.target.type === "scratch" ? source.owner?.id : undefined;
});

export const layer = Layer.effect(
  ThreadWorkspaceService,
  Effect.gen(function* () {
    const promotion = yield* ThreadWorkspaceService;
    const state =
      yield* Effect.context<
        Effect.Services<
          | ReturnType<typeof guard>
          | ReturnType<typeof guardMove>
          | ReturnType<typeof recordScratchOwner>
          | ReturnType<typeof clearScratchOwner>
        >
      >();
    return ThreadWorkspaceService.of({
      ...promotion,
      moveWorkspace: Effect.fn("Banneret.moveThreadWorkspace")(
        function* (input) {
          const keep = yield* guardMove(input);
          // Recorded first, so the thread never reads as Personal on the way.
          if (keep !== undefined) yield* recordScratchOwner(input.threadId, keep);
          return yield* promotion.moveWorkspace(input);
        },
        (effect) =>
          withThreadLeaseLock(effect).pipe(
            Effect.provideContext(state),
            Effect.mapError((cause) => new ThreadWorkspaceError({ reason: cause.message, cause })),
          ),
      ),
      promote: Effect.fn("Banneret.promoteScratchThread")(
        function* (input) {
          const adopted = yield* guard(input);
          const project = yield* promotion.promote(input);
          for (const threadId of adopted) yield* clearScratchOwner(threadId);
          return project;
        },
        (effect) =>
          withThreadLeaseLock(effect).pipe(
            Effect.provideContext(state),
            Effect.mapError((cause) => new ThreadWorkspaceError({ reason: cause.message, cause })),
          ),
      ),
    });
  }),
);
