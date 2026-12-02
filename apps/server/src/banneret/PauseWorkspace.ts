import { ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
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
    const environment = yield* ServerEnvironmentIdentity;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof Workspaces.list>>>();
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
        const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
        const owner = ownerOf(
          ownersByKey(workspaces),
          row.value,
          yield* environment.getEnvironmentId,
        );
        return owner === null ? undefined : (owner?.relay?.origin ?? null);
      },
      Effect.orElseSucceed(() => undefined),
    );
  }),
);
