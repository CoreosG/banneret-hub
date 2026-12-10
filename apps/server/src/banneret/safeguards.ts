// Banneret Hub: the one provider behind `workspacePolicyFor` (docs/hub/map/safety.md#safeguards),
// read from what each company join's capabilities document last said validly.
import {
  type BanneretSafeguards,
  ProjectId,
  safeguardAsksAnything,
  safeguardsOn,
  safeguardToolValue,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { strictRepositoryIdentity } from "./plugins/strictIdentity.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretEnrolment, readStoredSafeguards } from "./relay/Enrolment.ts";
import {
  installWorkspacePolicy,
  notifyWorkspacePolicyChanged,
  type WorkspacePolicy,
  type WorkspacePolicyTarget,
} from "./workspacePolicy.ts";

/** The policy of several workspaces at once: whatever any of them turns on, at the shortest wait. */
const policyOf = (all: ReadonlyArray<BanneretSafeguards>): WorkspacePolicy | undefined => {
  const asking = all.filter(safeguardAsksAnything);
  const policy: WorkspacePolicy = {
    ...(asking.length > 0 && {
      approvals: {
        expiryMinutes: Math.min(...asking.map((item) => item.approvals.expiryMinutes)),
        asksFirst: (tool) =>
          asking.some((item) => safeguardToolValue(item.approvals.tools, tool) === "ask"),
      },
    }),
    ...(all.some((item) => item.deviceConfirmation) && { deviceConfirmation: true }),
    ...(all.some((item) => item.crossWorkspaceGrants) && { crossWorkspaceGrants: true }),
  };
  return Object.keys(policy).length > 0 ? policy : undefined;
};

/** The CLI runs no server: any saved join's safeguards apply to what it does on this machine. */
export const installStoredWorkspacePolicy = Effect.fn("Banneret.installStoredWorkspacePolicy")(
  function* (stateDir: string) {
    const stored = policyOf(yield* readStoredSafeguards(stateDir));
    yield* installWorkspacePolicy(() => stored);
  },
);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const enrolment = yield* BanneretEnrolment;
    const environment = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    const projections = yield* ProjectionStoreV2;
    const context = yield* Effect.context<
      Effect.Services<ReturnType<typeof threadWorkspace<never, never>>> | ProjectionStoreV2
    >();

    const joined = Effect.map(enrolment.list, (views) =>
      views.flatMap((view) =>
        view.safeguards !== undefined && safeguardsOn(view.safeguards)
          ? [{ ...view, safeguards: view.safeguards }]
          : [],
      ),
    );

    const resolve = Effect.fn("Banneret.resolveSafeguards")(function* (
      target: WorkspacePolicyTarget,
    ) {
      const views = yield* joined;
      // Nothing is on anywhere: answer without reading a thread, project or repository.
      if (views.length === 0) return undefined;
      const only = (keep: (view: (typeof views)[number]) => boolean) =>
        policyOf(views.filter(keep).map((view) => view.safeguards));
      const all = only(() => true);
      if (target.anyWorkspace) return all;
      if (target.workspaceId !== undefined)
        return only((view) => view.workspaceId === target.workspaceId);
      if (target.relayOrigin !== undefined)
        return only((view) => view.relayOrigin === target.relayOrigin);
      const threadId = target.threadId?.trim() || undefined;
      return yield* Effect.gen(function* () {
        const thread =
          threadId === undefined
            ? null
            : yield* projections.getThreadShell(ThreadId.make(threadId));
        const projectId = thread?.projectId ?? (target.projectId?.trim() || undefined);
        if (projectId === undefined || projectId === null) return undefined;
        const found = yield* threadWorkspace(
          // Only a No project thread is placed by its own id; a bare project names none.
          ThreadId.make(threadId ?? projectId),
          ProjectId.make(projectId),
          environment,
          strictRepositoryIdentity,
        );
        // A workspace that cannot be told keeps every safeguard that might be its own.
        if (found === null) return all;
        return found.owner?.kind === "enterprise"
          ? only((view) => view.workspaceId === found.owner?.id)
          : undefined;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not tell which workspace a safeguard applies to", error).pipe(
            Effect.as(all),
          ),
        ),
      );
    });

    yield* installWorkspacePolicy((target) => resolve(target).pipe(Effect.provideContext(context)));
    yield* Stream.unfold(Effect.void, (wait) =>
      wait.pipe(
        Effect.andThen(enrolment.nextChange),
        Effect.map((next) => [undefined, next] as const),
      ),
    ).pipe(
      Stream.mapEffect(() =>
        Effect.map(joined, (views) => views.map((view) => [view.workspaceId, view.safeguards])),
      ),
      Stream.changes,
      Stream.drop(1),
      Stream.runForEach(() => Effect.sync(notifyWorkspacePolicyChanged)),
      Effect.forkScoped,
    );
  }),
);
