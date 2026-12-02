import { ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { isProjectPath } from "../workflows/WorkflowAgents.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import * as Workspaces from "./Workspaces.ts";

export class PauseWorkspace extends Context.Reference<
  (project: string) => Effect.Effect<string | null | undefined>
>("t3/banneret/PauseWorkspace", { defaultValue: () => () => Effect.succeed(null) }) {}

export const layer = Layer.effect(
  PauseWorkspace,
  Effect.gen(function* () {
    const projects = yield* ProjectService;
    const enrichment = yield* ProjectEnrichmentService;
    const environment = yield* ServerEnvironmentIdentity;
    const context = yield* Effect.context<Effect.Services<typeof Workspaces.readForMemory>>();
    return Effect.fn("PauseWorkspace.project")(
      function* (project: string) {
        const row = yield* isProjectPath(project)
          ? projects.getByWorkspaceRoot(project).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.succeedNone,
                  onSome: (found) => projects.getShell(found.id),
                }),
              ),
            )
          : projects.getShell(ProjectId.make(project));
        if (Option.isNone(row)) return undefined;
        const owners = ownersByKey(
          yield* Workspaces.readForMemory.pipe(Effect.provideContext(context)),
        );
        if (owners.size === 0) return null;
        const { workspaceRoot } = row.value;
        // ProjectService has requested enrichment. Leave this start for the next tick if a
        // repository claim could change the result and the lookup has yet to complete.
        const { repositoryIdentity, repositoryIdentityResolved } =
          yield* enrichment.peek(workspaceRoot);
        if (!repositoryIdentityResolved && owners.keys().some((key) => key.startsWith("repo:"))) {
          return undefined;
        }
        const owner = ownerOf(
          owners,
          { ...row.value, repositoryIdentity },
          yield* environment.getEnvironmentId,
        );
        if (owner === null) return undefined;
        return owner?.relay?.origin ?? (owner?.kind === "enterprise" ? undefined : null);
      },
      Effect.orElseSucceed(() => undefined),
    );
  }),
);
