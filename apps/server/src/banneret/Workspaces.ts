// Banneret Hub: this environment's copy of the person's workspaces, in a JSON file of our own
// (no database table, so no migration can collide with upstream's numbering).
import {
  BANNERET_WORKSPACES_WS_METHODS,
  BanneretWorkspaceList,
  type BanneretWorkspace,
  mergeBanneretWorkspaces,
  withWorkspaceClaims,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const WorkspacesFileJson = Schema.fromJsonString(BanneretWorkspaceList);
const decodeFile = Schema.decodeUnknownEffect(WorkspacesFileJson);
const encodeFile = Schema.encodeEffect(WorkspacesFileJson);

/** Under the state dir, so a dev server and the installed app keep separate workspaces. */
export const workspacesFilePath = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "banneret", "workspaces.json");
});

// Serializes read-modify-write: two puts from different clients must not drop each other's change.
const fileLock = Semaphore.makeUnsafe(1);

const readFile = Effect.fn("BanneretWorkspaces.readFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeFile),
    Effect.map((contents) => contents.workspaces),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])),
  );
});

export const readForMemory = Effect.flatMap(workspacesFilePath, readFile);

const readFileOrEmpty = (file: string) => readFile(file).pipe(Effect.orElseSucceed(() => []));

const writeFile = Effect.fn("BanneretWorkspaces.writeFile")(function* (
  file: string,
  workspaces: BanneretWorkspaceList["workspaces"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = yield* encodeFile({ workspaces });
  const staging = `${file}.staging-${process.pid}`;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(staging, contents);
  yield* fs.rename(staging, file);
}, Effect.orDie);

export const list = Effect.fn("BanneretWorkspaces.list")(function* () {
  return { workspaces: yield* readFileOrEmpty(yield* workspacesFilePath) };
});

export const put = Effect.fn("BanneretWorkspaces.put")(function* (input: BanneretWorkspaceList) {
  const file = yield* workspacesFilePath;
  return yield* fileLock.withPermits(1)(
    Effect.gen(function* () {
      const merged = mergeBanneretWorkspaces(yield* readFileOrEmpty(file), input.workspaces);
      yield* writeFile(file, merged);
      return { workspaces: merged };
    }),
  );
});

/** Reserve the folder before publishing its project shell. A failed create releases the claim. */
export const withProjectFolderClaim = <A, E, R>(
  workspaceId: string,
  projectKey: string,
  validate: (workspaces: readonly BanneretWorkspace[]) => Effect.Effect<void, E, R>,
  create: Effect.Effect<A, E, R>,
  projectMissing: Effect.Effect<boolean, never, R>,
) =>
  fileLock.withPermits(1)(
    Effect.gen(function* () {
      const file = yield* workspacesFilePath;
      const workspaces = yield* readFile(file);
      yield* validate(workspaces);
      const workspace = workspaces.find((entry) => entry.id === workspaceId && !entry.deleted);
      if (!workspace || workspace.projectKeys.includes(projectKey)) return yield* create;
      const previous = DateTime.make(workspace.updatedAt);
      const now = yield* DateTime.now;
      const updatedAt = DateTime.formatIso(
        Option.isSome(previous) && DateTime.isLessThanOrEqualTo(now, previous.value)
          ? DateTime.add(previous.value, { milliseconds: 1 })
          : now,
      );
      const next = workspaces.map((entry) =>
        entry === workspace
          ? withWorkspaceClaims(entry, new Map([[projectKey, false]]), updatedAt)
          : entry,
      );
      return yield* writeFile(file, next).pipe(
        Effect.andThen(create),
        Effect.onError(() =>
          Effect.flatMap(projectMissing, (missing) =>
            missing ? writeFile(file, workspaces) : Effect.void,
          ),
        ),
        Effect.uninterruptible,
      );
    }),
  );

export const rpcHandlers = {
  [BANNERET_WORKSPACES_WS_METHODS.list]: () => list(),
  [BANNERET_WORKSPACES_WS_METHODS.put]: (input: BanneretWorkspaceList) => put(input),
};
