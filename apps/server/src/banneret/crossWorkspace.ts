// Banneret Hub: who may reach threads in every workspace on this machine. Only two callers do: the
// machine's own `thread` CLI, and a thread a person granted it to with `thread cross-workspace`.
// Both live in files under the state dir, written by the CLI process and read fresh by the server.
// The CLI commands are in crossWorkspaceCli.ts.
import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

const GrantsJson = Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(ThreadId) }));
const decodeGrants = Schema.decodeEffect(GrantsJson);
const encodeGrants = Schema.encodeEffect(GrantsJson);
const SESSION_ID = /^[\w-]{1,128}$/;

const locations = Effect.fn("Banneret.crossWorkspaceLocations")(function* (stateDir: string) {
  const path = yield* Path.Path;
  const sessions = path.join(stateDir, "banneret", "local-cli-sessions");
  return {
    grants: path.join(stateDir, "banneret", "cross-workspace-grants.json"),
    sessions,
    session: (id: string) => path.join(sessions, id),
  };
});

/** Fails when the file exists but cannot be read or parsed; callers treat that as no grant. */
export const readGrants = Effect.fn("Banneret.readCrossWorkspaceGrants")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const { grants } = yield* locations(stateDir);
  const text = yield* fs
    .readFileString(grants)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
  if (text === undefined) return [];
  return (yield* decodeGrants(text)).threads;
});

export const writeGrants = Effect.fn("Banneret.writeCrossWorkspaceGrants")(function* (
  stateDir: string,
  threads: ReadonlyArray<ThreadId>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { grants } = yield* locations(stateDir);
  const staging = `${grants}.staging-${process.pid}`;
  yield* fs.makeDirectory(path.dirname(grants), { recursive: true });
  yield* fs.writeFileString(staging, yield* encodeGrants({ threads }));
  yield* fs.rename(staging, grants);
});

/**
 * Marks a `thread` CLI session as the machine's own until the command ends. Only a process that can
 * write this state dir can do that, which is the same authority that issued the session.
 */
export const registerLocalCliSession = (
  stateDir: string,
  issued: { readonly sessionId: string; readonly expiresAt: DateTime.DateTime },
) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { sessions, session } = yield* locations(stateDir);
      yield* fs.makeDirectory(sessions, { recursive: true });
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      for (const name of yield* fs.readDirectory(sessions)) {
        const expiry = yield* fs.readFileString(session(name)).pipe(Effect.option);
        if (Option.isSome(expiry) && Date.parse(expiry.value) > now) continue;
        yield* fs.remove(session(name)).pipe(Effect.ignore);
      }
      yield* fs.writeFileString(session(issued.sessionId), DateTime.formatIso(issued.expiresAt));
    }),
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove((yield* locations(stateDir)).session(issued.sessionId));
      }).pipe(Effect.ignore),
  );

/**
 * The one test for reaching every workspace on this machine. Peer links never pass: their thread
 * is not a local caller thread, and they are linked clients. Unreadable state grants nothing.
 */
export const makeCrossWorkspaceScope = Effect.gen(function* () {
  const context = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
  >();
  return (caller: McpInvocationScope) =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      if (caller.thread !== undefined) {
        return (yield* readGrants(stateDir)).includes(caller.thread.threadId);
      }
      const client = caller.client;
      if (!client || client.linked || client.access !== "full-access") return false;
      if (!SESSION_ID.test(client.sessionId)) return false;
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.exists((yield* locations(stateDir)).session(client.sessionId));
    }).pipe(
      Effect.provideContext(context),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read cross-workspace access; granting none.", cause).pipe(
          Effect.as(false),
        ),
      ),
    );
});
