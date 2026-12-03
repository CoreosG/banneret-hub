import type { OrchestrationProjectShell } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { makeLegacyScratchClassifier } from "./legacyScratch.ts";

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const store = yield* ProjectStoreV2;
    const projects = yield* ProjectService;
    const path = yield* Path.Path;
    const { baseDir } = yield* ServerConfig;
    const configuredHome =
      path.basename(baseDir) === ".banneret" ? path.dirname(baseDir) : undefined;
    const classify = yield* makeLegacyScratchClassifier(undefined, configuredHome);
    const classifyOne = <E>(shell: Effect.Effect<Option.Option<OrchestrationProjectShell>, E>) =>
      shell.pipe(
        Effect.flatMap((project) => classify(Option.toArray(project))),
        Effect.map((result) => Option.fromNullishOr(result[0])),
      );
    return Context.make(
      ProjectStoreV2,
      ProjectStoreV2.of({
        ...store,
        getShell: Effect.fn("BanneretProjectStore.getShell")((id) =>
          classifyOne(store.getShell(id)),
        ),
        listShells: Effect.fn("BanneretProjectStore.listShells")((options) =>
          store.listShells(options).pipe(Effect.flatMap(classify)),
        ),
      }),
    ).pipe(
      Context.add(
        ProjectService,
        ProjectService.of({
          ...projects,
          getShell: Effect.fn("BanneretProjectService.getShell")((id) =>
            classifyOne(projects.getShell(id)),
          ),
        }),
      ),
    );
  }),
);
