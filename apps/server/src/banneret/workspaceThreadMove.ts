import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import {
  allBoardCards,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  BanneretThreadMoveError,
  type LinkedMoveRolePlan,
  type OrchestrationV2ThreadShell,
  type ThreadMoveInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { featureEnabled } from "./Features.ts";
import { readDesignations } from "./OrchestratorState.ts";
import { PERSONAL_KEY } from "./OrchestratorScope.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretRelayFeed } from "./relay/RelayFeed.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readForMemory } from "./Workspaces.ts";
import { isScratchThread } from "./scratchThread.ts";
import { freshRepositoryIdentity } from "./workspaceRepositoryIdentity.ts";

export type MoveSession = Pick<AuthenticatedSession, "scopes"> & {
  readonly verifiedPerson?: Effect.Effect<boolean>;
};

const refused = (message: string) => new BanneretThreadMoveError({ message });
const denied = () => refused("This session cannot move threads between those workspaces.");
const isMoveError = Schema.is(BanneretThreadMoveError);
const unreadable = () =>
  refused(
    "This machine's workspace records (workspaces.json or scratch-owners.json) could not be read. Repair them before moving threads.",
  );

export const LinkedMoveWorkspace = Context.Reference<
  | {
      readonly workspaceId: string;
      readonly whileConfirmed: <A, E, R>(
        write: Effect.Effect<A, E, R>,
      ) => Effect.Effect<A, E | BanneretThreadMoveError, R>;
      readonly rolePlan?: LinkedMoveRolePlan;
      readonly company: { readonly origin: string; readonly memberId: string } | null;
    }
  | undefined
>("banneret/LinkedMoveWorkspace", { defaultValue: () => undefined });

export const authorizeWorkspaceTransfer = Effect.fn("BanneretThreadMove.authorize")(function* (
  thread: OrchestrationV2ThreadShell,
  input: ThreadMoveInput,
  session?: MoveSession,
  scratchWorkspace?: string,
  action: "move" | "copy" = "move",
) {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const destination = input.destinationWorkspace;
  if (destination && destination.environmentId !== environmentId)
    return yield* refused("Different machine");
  const mainWorkspaces =
    action === "move"
      ? Object.entries(yield* readDesignations).filter(([, roles]) => roles.main === thread.id)
      : [];
  const person =
    mainWorkspaces.length > 0 &&
    (!(yield* resolveWorkspacePolicy("deviceConfirmation", {
      environmentId,
      threadId: thread.id,
    })) ||
      (yield* session?.verifiedPerson ?? Effect.succeed(false)));
  const workspaces = yield* readForMemory;
  const needsFreshIdentity =
    !person &&
    mainWorkspaces.length > 0 &&
    workspaces.some(
      (workspace) =>
        !workspace.deleted && workspace.projectKeys.some((key) => key.startsWith("repo:")),
    );
  const enrichment = Option.getOrUndefined(yield* Effect.serviceOption(ProjectEnrichmentService));
  const linked = yield* LinkedMoveWorkspace;
  const resolveIdentity =
    linked || needsFreshIdentity ? freshRepositoryIdentity : enrichment?.readRepositoryIdentity;
  const source = yield* threadWorkspace(
    thread.id,
    thread.projectId,
    environmentId,
    resolveIdentity,
  ).pipe(Effect.mapError((error) => (isMoveError(error) ? error : unreadable())));
  if (!source) return yield* denied();
  const projects = yield* ProjectService;
  let target = source.owner;
  if (destination || scratchWorkspace !== undefined) {
    if (input.projectId !== null) return yield* refused("Choose a workspace or a project.");
    const workspaceId = destination?.workspaceId ?? scratchWorkspace;
    target = workspaces.find((workspace) => workspace.id === workspaceId && !workspace.deleted);
    if (!target && workspaceId !== PERSONAL_KEY) return yield* denied();
  } else if (input.projectId !== null) {
    const project = yield* projects.getShell(input.projectId);
    if (Option.isNone(project)) return yield* refused("That project no longer exists.");
    if (
      !project.value.legacyScratch &&
      !(yield* (yield* ManagedProjectFolders).isScratchProject(input.projectId))
    ) {
      const repositoryIdentity = resolveIdentity
        ? yield* resolveIdentity(project.value.workspaceRoot)
        : project.value.repositoryIdentity;
      const owner = ownerOf(
        ownersByKey(workspaces),
        { ...project.value, repositoryIdentity },
        environmentId,
      );
      if (owner === null) return yield* denied();
      target = owner;
    }
  }
  const workspaceId = target?.id ?? PERSONAL_KEY;
  const crossesWorkspace = source.owner?.id !== target?.id;
  const releasesMain =
    mainWorkspaces.length > 0 &&
    (crossesWorkspace || mainWorkspaces.some(([id]) => id !== workspaceId));
  if (releasesMain && !person)
    return yield* refused(
      "Only a confirmed device of the person can move a main orchestrator to another workspace.",
    );
  if (
    crossesWorkspace &&
    (!session?.scopes.includes(AuthEnvironmentMaintainScope) ||
      !session.scopes.includes(AuthOrchestrationOperateScope))
  ) {
    return yield* denied();
  }
  if (
    linked &&
    ((source.owner?.id ?? PERSONAL_KEY) !== linked.workspaceId ||
      (target?.id ?? PERSONAL_KEY) !== linked.workspaceId ||
      (source.owner?.kind !== "enterprise" && (source.owner || linked.company)))
  )
    return yield* denied();
  for (const workspace of new Set([source.owner, target])) {
    if (workspace?.kind === "enterprise") {
      if (!workspace.relay) return yield* denied();
      const enrolment = yield* (yield* BanneretEnrolment).status(workspace.relay.origin);
      if (
        enrolment.state !== "configured" ||
        enrolment.workspaceId !== workspace.id ||
        enrolment.me?.admission !== "member" ||
        (linked &&
          (enrolment.featurePolicy?.linkedOrchestratorWrites?.enabled !== true ||
            (linked.company &&
              (linked.company.origin !== workspace.relay.origin ||
                linked.company.memberId !== enrolment.me.id))))
      )
        return yield* denied();
      if (workspace.id === source.owner?.id && thread.issues?.length) {
        const login = enrolment.me.login.toLowerCase();
        const feed = yield* BanneretRelayFeed;
        const snapshot = Option.getOrUndefined(
          yield* Stream.runHead(feed.events(workspace.relay.origin)),
        );
        const linked = allBoardCards(snapshot?.board?.value).find(
          ({ task, lease }) =>
            lease &&
            lease.holder.login.toLowerCase() === login &&
            lease.state !== "expired" &&
            thread.issues?.some(
              (issue) =>
                issue.host === task.ref.host &&
                issue.scope === task.ref.scope &&
                issue.key === task.ref.key,
            ),
        );
        if (linked) return yield* refused("Release the task first");
      }
    }
    if (!(yield* featureEnabled("threadTransfer", workspace?.relay?.origin, workspace?.id)))
      return yield* new BanneretThreadMoveError({
        code: "feature_unavailable",
        message: "Move and copy threads is off in one of these workspaces.",
      });
  }
  return { environmentId, source, target, workspaces, resolveIdentity, releasesMain };
});

/**
 * Where a move into another workspace lands: always that workspace's No project. The thread keeps its
 * folder and only its owner changes; a move never makes a project for the folder.
 */
export const workspaceDestination = Effect.fn("BanneretThreadMove.workspaceDestination")(function* (
  thread: OrchestrationV2ThreadShell,
  input: ThreadMoveInput,
  session?: MoveSession,
) {
  const { source, target, releasesMain } = yield* authorizeWorkspaceTransfer(
    thread,
    input,
    session,
  );
  const workspaceId = target?.id ?? PERSONAL_KEY;
  const scratch = source.scratch || (yield* isScratchThread(thread));
  if (scratch && (source.owner?.id ?? PERSONAL_KEY) === workspaceId)
    return { kind: "current", workspaceId, projectId: thread.projectId, releasesMain } as const;
  return { kind: "scratch", workspaceId, projectId: thread.projectId, releasesMain } as const;
});
