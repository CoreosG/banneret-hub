// oxlint-disable effecttsgo/node-builtin-import -- resolves a project folder before the guarded file reads.
// Banneret Hub: the "one instructions file" settings of this machine, for the person's own files and
// for one project's. Files are read when the person opens the settings and written when they ask.
// The one thing that runs by itself is theirs to switch on: with Keep in step, an ended turn updates
// the copies of their own shared file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  InstructionsError,
  type InstructionsInput,
  instructionsMethod,
  type InstructionsView,
  type ProjectId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { instanceHomeFolder } from "../memory/providerMatch.ts";
import { nativeFiles } from "../setupSync/files.ts";
import { writableOn } from "../setupSync/model.ts";
import { foldersBelow } from "./folders.ts";
import { makeInstructions } from "./shim.ts";
import { projectTargetsFor, type Target, targetFor, type Unsupported } from "./targets.ts";

export class Instructions extends Context.Reference<{
  readonly run: (input: InstructionsInput) => Effect.Effect<InstructionsView, InstructionsError>;
}>("t3/banneret/instructions/Instructions", {
  defaultValue: () => ({
    run: () =>
      Effect.logWarning("Banneret instruction files are not served in this context").pipe(
        Effect.andThen(Effect.fail(new InstructionsError({ reason: "failed" }))),
      ),
  }),
}) {}

const isInstructionsError = Schema.is(InstructionsError);
/** A failure the engine did not expect: logged with its cause, then answered as `failed`. */
class InstructionsUnexpected extends Schema.TaggedError<InstructionsUnexpected>()(
  "InstructionsUnexpected",
  { cause: Schema.Defect() },
) {}
const ended = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
const failed = () => new InstructionsError({ reason: "failed" });

type Engine = ReturnType<typeof makeInstructions>;

export const layer = Layer.effect(
  Instructions,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const invocation = platform === "linux" ? undefined : yield* resolveSelfInvocation();
    const registry = yield* ProviderInstanceRegistry;
    const projects = yield* ProjectStoreV2;
    const threads = yield* ThreadManagementService;
    const run = Effect.runPromiseWith(
      yield* Effect.context<ServerSettingsService | FileSystem.FileSystem | Path.Path>(),
    );
    const lock = Semaphore.makeUnsafe(1);

    const installed = Effect.gen(function* () {
      const found = [];
      for (const instance of yield* registry.listInstances) {
        const snapshot = yield* instance.snapshot.getSnapshot;
        if (snapshot.installed)
          found.push({ driver: snapshot.driver, instanceId: instance.instanceId });
      }
      return found;
    });

    /** One per instructions file among the providers installed here. */
    const byFile = (targets: ReadonlyArray<Target | Unsupported>) => [
      ...new Map(
        targets.map((target) => ["file" in target ? target.file : target.agent, target]),
      ).values(),
    ];

    const personal = Effect.gen(function* () {
      const targets = [];
      for (const { driver, instanceId } of yield* installed) {
        const providerHome = yield* instanceHomeFolder(driver, instanceId);
        const target = targetFor(driver, home, providerHome);
        if (target) targets.push(target);
      }
      return byFile(targets);
    });

    const engine = makeInstructions({
      stateDir,
      home,
      files: nativeFiles(home, platform, invocation),
      supported: writableOn(platform),
      targets: () => run(personal),
    });

    /** One per project folder, so each keeps its own pending preview. */
    const projectEngines = new Map<string, Engine>();

    /** The folder comes from the project record, never from the request. */
    const projectEngine = Effect.fn("Instructions.project")(function* (projectId: ProjectId) {
      const project = Option.getOrNull(
        yield* projects.getShell(projectId).pipe(
          Effect.tapCause((cause) =>
            Effect.logWarning("Banneret instruction files: the project could not be read", cause),
          ),
          Effect.mapError(failed),
        ),
      );
      if (!project || project.archivedAt != null) return yield* failed();
      const resolve = (path: string) =>
        Effect.tryPromise({
          try: () => NodeFSP.realpath(path),
          catch: (cause) => new InstructionsUnexpected({ cause }),
        }).pipe(
          Effect.tapError(({ cause }) =>
            Effect.logWarning("Banneret instruction files: a folder could not be found", {
              path,
              cause,
            }),
          ),
          Effect.mapError(failed),
        );
      const root = yield* resolve(project.workspaceRoot);
      const cached = projectEngines.get(root);
      if (cached) return cached;
      // The home folder's files are the personal ones, handled above.
      const isHome = NodePath.relative(root, yield* resolve(home)) === "";
      const targets = Effect.gen(function* () {
        if (isHome) return [];
        const own = new Set((yield* personal).map((target) => "file" in target && target.file));
        const drivers = (yield* installed).map(({ driver }) => driver);
        // The file names to look for in the folders below the root.
        const names = new Set(
          drivers
            .flatMap((driver) => projectTargetsFor(driver, root, true))
            .flatMap((target) => ("file" in target ? [NodePath.basename(target.file)] : [])),
        );
        const below = yield* Effect.promise(() => foldersBelow(root, names));
        return byFile(
          drivers
            .flatMap((driver) => [
              ...projectTargetsFor(driver, root),
              ...below.flatMap((folder) => projectTargetsFor(driver, folder, true)),
            ])
            .filter((target) => !("file" in target) || !own.has(target.file)),
        );
      });
      const created = makeInstructions({
        stateDir,
        home,
        project: root,
        // Refuses to write a file git tracks: those are handed to an agent instead.
        files: nativeFiles(root, platform, invocation),
        supported: writableOn(platform),
        targets: () => run(targets),
      });
      projectEngines.set(root, created);
      return created;
    });

    const act = async (on: Engine, input: InstructionsInput, now: number) => {
      switch (input.kind) {
        case "status":
          await on.keepUp();
          return on.status(now);
        case "preview":
          return on.preview(now);
        case "apply":
          return on.apply(input.previewId, now);
        case "undo":
          return on.undo(now);
        case "resolve":
          await on.resolve(input.path, input.choice, now);
          // A line moved into the shared file leaves the copies behind it.
          await on.keepUp();
          return on.status(now);
        case "backup":
          return on.original(input.path, now);
        case "keepInStep":
          return on.keepInStep(input.on, now);
      }
    };

    yield* Stream.suspend(() => threads.streamDomainEvents).pipe(
      Stream.runForEach((event) =>
        event.type === "run.updated" && ended.has(event.payload.status)
          ? lock
              .withPermits(1)(Effect.tryPromise({ try: () => engine.keepUp(), catch: failed }))
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Banneret instructions could not be kept in step", cause),
                ),
              )
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Banneret instructions stopped following turns", cause),
      ),
      Effect.forkScoped,
    );

    return {
      run: Effect.fn("Instructions.run")(function* (input: InstructionsInput) {
        const now = yield* Clock.currentTimeMillis;
        const on =
          "projectId" in input && input.projectId !== undefined
            ? yield* projectEngine(input.projectId)
            : engine;
        return yield* lock
          .withPermits(1)(
            Effect.tryPromise({
              try: () => act(on, input, now),
              catch: (cause) =>
                isInstructionsError(cause) ? cause : new InstructionsUnexpected({ cause }),
            }),
          )
          .pipe(
            Effect.tapError((error) =>
              error._tag === "InstructionsUnexpected"
                ? Effect.logWarning("Banneret instruction files could not be read or written", {
                    kind: input.kind,
                    cause: error.cause,
                  })
                : Effect.void,
            ),
            Effect.mapError((error) =>
              error._tag === "InstructionsUnexpected" ? failed() : error,
            ),
          );
      }),
    };
  }),
);

/** All of it is the person's own: the answers hold their files' text, and an agent never gets it. */
export const rpcHandlers = (person: Effect.Effect<boolean>) => ({
  [instructionsMethod]: Effect.fn("Instructions.rpc")(function* (input: InstructionsInput) {
    if (!(yield* person)) return yield* new InstructionsError({ reason: "refused" });
    return yield* (yield* Instructions).run(input);
  }),
});
