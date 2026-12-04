import { BanneretThreadMoveError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import {
  ScratchThreadPromotion,
  ScratchThreadPromotionError,
} from "../project/ScratchThreadPromotion.ts";
import { requireNoThreadLease, withThreadLeaseLock } from "./lease/ThreadLeaseOwnership.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { clearScratchOwner } from "./ScratchOwnership.ts";
import { authorizeWorkspaceTransfer } from "./workspaceThreadMove.ts";
import { readForMemory } from "./Workspaces.ts";

const guard = Effect.fn("Banneret.guardScratchPromotion")(function* (
  input: Parameters<ScratchThreadPromotion["Service"]["promote"]>[0],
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

export const layer = Layer.effect(
  ScratchThreadPromotion,
  Effect.gen(function* () {
    const promotion = yield* ScratchThreadPromotion;
    const state =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof guard> | ReturnType<typeof clearScratchOwner>>
      >();
    return ScratchThreadPromotion.of({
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
            Effect.mapError(
              (cause) => new ScratchThreadPromotionError({ reason: cause.message, cause }),
            ),
          ),
      ),
    });
  }),
);
