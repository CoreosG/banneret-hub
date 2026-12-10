// Banneret Hub: a Full access shell can call a company server that trusts the machine's network,
// around the Hub's tool levels and approvals. For a source marked `auth.supervisedShell`, the
// company's threads run at most in Auto-accept edits, where a command that reaches out asks first.
import type { OrchestrationV2AppThread, RuntimeMode } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { strictRepositoryIdentity } from "../plugins/strictIdentity.ts";
import { threadWorkspace } from "../plugins/workspace.ts";
import { readForMemory } from "../Workspaces.ts";
import { readSavedOwnership } from "./ownership.ts";

const SUPERVISED_MODE: RuntimeMode = "auto-accept-edits";

/** The joined companies with a source that asks for a supervised shell. None on a personal machine. */
const askingCompanies = Effect.gen(function* () {
  const asking = [];
  for (const workspace of yield* readForMemory) {
    if (workspace.deleted || workspace.kind !== "enterprise" || !workspace.relay) continue;
    const saved = yield* readSavedOwnership(workspace.relay.origin);
    if (saved?.sources.some((source) => source.supervisedShell)) asking.push(workspace);
  }
  return asking;
});

/**
 * Built with the runtime policy. Answers which company limits a thread's permission mode, and to
 * what; undefined when none does.
 */
export const supervisedShellLimit = Effect.gen(function* () {
  const context = yield* Effect.context<never>();
  const files = Option.all({
    config: yield* Effect.serviceOption(ServerConfig),
    fs: yield* Effect.serviceOption(FileSystem.FileSystem),
    path: yield* Effect.serviceOption(Path.Path),
  });
  const projects = yield* Effect.serviceOption(ProjectService);
  const environment = yield* Effect.serviceOption(ServerEnvironment);

  return Effect.fn("Banneret.supervisedShellLimit")(function* (thread: OrchestrationV2AppThread) {
    // A server with no state folder has joined no company.
    if (Option.isNone(files)) return undefined;
    const { config, fs, path } = files.value;
    const asking = yield* askingCompanies.pipe(
      Effect.provideService(ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      // An unreadable workspace list names no company, as everywhere else.
      Effect.orElseSucceed(() => []),
    );
    if (asking.length === 0) return undefined;

    const found =
      Option.isSome(projects) && Option.isSome(environment)
        ? yield* environment.value.getEnvironmentId.pipe(
            Effect.flatMap((id) =>
              threadWorkspace(thread.id, thread.projectId, id, strictRepositoryIdentity),
            ),
            Effect.provideService(ProjectService, projects.value),
            Effect.provideService(ServerConfig, config),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            // The repository read needs services that are only looked up when it runs.
            Effect.provideContext(context),
            Effect.orElseSucceed(() => null),
          )
        : null;
    // Null means the Hub cannot tell whose thread this is, so the limit applies.
    const company = found === null ? asking[0] : asking.find((w) => w.id === found.owner?.id);
    return company && { organization: company.name, maxRuntimeMode: SUPERVISED_MODE };
  });
});
