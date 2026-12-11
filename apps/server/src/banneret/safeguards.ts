// Banneret Hub: the one provider behind `workspacePolicyFor` (docs/hub/map/safety.md#safeguards),
// read from what each company join's capabilities document last said validly.
import {
  type BanneretSafeguards,
  ProjectId,
  safeguardAsksAnything,
  safeguardAsksFirst,
  safeguardsOn,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { strictRepositoryIdentity } from "./plugins/strictIdentity.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretEnrolment, readStoredSafeguards } from "./relay/Enrolment.ts";
import {
  configuredServers,
  makeServerAddresses,
  type ServerAddresses,
} from "./safeguardAddresses.ts";
import { sourcesFor } from "./sources/ThreadSources.ts";
import {
  installWorkspacePolicy,
  notifyWorkspacePolicyChanged,
  type WorkspacePolicy,
  type WorkspacePolicyTarget,
} from "./workspacePolicy.ts";

/** The MCP server names a list mentions. */
const listedServers = (safeguards: BanneretSafeguards) =>
  Object.keys(safeguards.approvals.tools).flatMap((key) =>
    key.startsWith("mcp:") ? [key.slice("mcp:".length).split("/")[0]!] : [],
  );

/** The policy of several workspaces at once: whatever any of them turns on, at the shortest wait. */
const policyOf = (
  all: ReadonlyArray<BanneretSafeguards>,
  addresses?: ServerAddresses,
): WorkspacePolicy | undefined => {
  const asking = all.filter(safeguardAsksAnything);
  const policy: WorkspacePolicy = {
    ...(asking.length > 0 && {
      approvals: {
        expiryMinutes: Math.min(...asking.map((item) => item.approvals.expiryMinutes)),
        asksFirst: (tool) =>
          asking.some((item) =>
            safeguardAsksFirst(
              item.approvals.tools,
              tool,
              tool.server === undefined
                ? []
                : addresses?.namesAtSameAddress(tool.server, tool.surface, listedServers(item)),
            ),
          ),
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
    const settings = yield* ServerSettingsService;
    const addresses = yield* makeServerAddresses;
    const context = yield* Effect.context<
      | Effect.Services<ReturnType<typeof threadWorkspace<never, never>>>
      | Effect.Services<ReturnType<typeof strictRepositoryIdentity>>
      | Effect.Services<ReturnType<typeof sourcesFor>>
    >();

    const joined = Effect.map(enrolment.list, (views) =>
      views.flatMap((view) =>
        view.safeguards !== undefined && safeguardsOn(view.safeguards)
          ? [{ ...view, safeguards: view.safeguards }]
          : [],
      ),
    );
    type Joined = Effect.Success<typeof joined>;

    /** Notes where each server is now, so a listed one still asks under another name. */
    const noteServers = Effect.fn("Banneret.noteSafeguardedServers")(
      function* (views: Joined) {
        if (!views.some((view) => listedServers(view.safeguards).length > 0)) return;
        const company = yield* Effect.forEach(views, (view) => sourcesFor(view.relayOrigin));
        yield* addresses.record([
          ...configuredServers(yield* settings.getSettings),
          ...company.flat().map((source) => [source.company.id, source.endpoint] as const),
        ]);
      },
      Effect.catch((error) => Effect.logWarning("Could not read the MCP servers", error)),
    );

    /** The company workspace of a thread or project; null for none, "unknown" if it cannot be told. */
    const placeOf = Effect.fn("Banneret.safeguardedPlace")(
      function* (threadId: string | undefined, projectHint: string | undefined) {
        const thread =
          threadId === undefined
            ? null
            : yield* projections.getThreadShell(ThreadId.make(threadId));
        const projectId = thread?.projectId ?? projectHint;
        if (projectId === undefined) return "unknown" as const;
        const found = yield* threadWorkspace(
          // Only a No project thread is placed by its own id; a bare project names none.
          ThreadId.make(threadId ?? projectId),
          ProjectId.make(projectId),
          environment,
          strictRepositoryIdentity,
        );
        if (found === null) return "unknown" as const;
        return found.owner?.kind === "enterprise" ? found.owner.id : null;
      },
      Effect.catch((error) =>
        Effect.logWarning("Could not tell which workspace a safeguard applies to", error).pipe(
          Effect.as("unknown" as const),
        ),
      ),
    );

    const resolve = Effect.fn("Banneret.resolveSafeguards")(function* (
      target: WorkspacePolicyTarget,
    ) {
      const views = yield* joined;
      // Nothing is on anywhere: answer without reading a thread, project or repository.
      if (views.length === 0) return undefined;
      yield* noteServers(views);
      const only = (keep: (view: Joined[number]) => boolean) =>
        policyOf(
          views.filter(keep).map((view) => view.safeguards),
          addresses,
        );
      const all = only(() => true);
      const threadId = target.threadId?.trim() || undefined;
      const projectId = target.projectId?.trim() || undefined;
      const { workspaceId, relayOrigin } = target;
      const inThread = threadId !== undefined || projectId !== undefined;
      // A check that names no workspace keeps every safeguard that might be its own.
      if (target.anyWorkspace || (!inThread && !workspaceId && !relayOrigin)) return all;
      const place = inThread ? yield* placeOf(threadId, projectId) : null;
      if (place === "unknown") return all;
      // Every workspace the check names counts, so an extra argument cannot switch one off.
      return only(
        (view) =>
          (place !== null && view.workspaceId === place) ||
          (!!workspaceId && view.workspaceId === workspaceId) ||
          (!!relayOrigin && view.relayOrigin === relayOrigin),
      );
    });

    yield* installWorkspacePolicy((target) => resolve(target).pipe(Effect.provideContext(context)));
    const note = Effect.flatMap(joined, noteServers).pipe(Effect.provideContext(context));
    const settingsChanges = yield* settings.subscribeChanges;
    yield* note.pipe(
      Effect.andThen(Stream.runForEach(settingsChanges, () => note)),
      Effect.forkScoped,
    );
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
      Stream.runForEach(() => note.pipe(Effect.andThen(Effect.sync(notifyWorkspacePolicyChanged)))),
      Effect.forkScoped,
    );
  }),
);
