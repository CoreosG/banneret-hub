// Banneret Hub: `thread cross-workspace grant|revoke|list`. A person runs these on this machine;
// no MCP tool grants or revokes, so an agent cannot widen its own reach.
import { ThreadId } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { Argument, Command, GlobalFlag } from "effect/cli";

import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import { readGrants, writeGrants } from "./crossWorkspace.ts";

export { registerLocalCliSession } from "./crossWorkspace.ts";

class CrossWorkspaceError extends Schema.TaggedError<CrossWorkspaceError>()("CrossWorkspaceError", {
  detail: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

const isCrossWorkspaceError = Schema.is(CrossWorkspaceError);
const threadArgument = Argument.String("thread").pipe(Argument.withDescription("Thread id."));

const withGrants = Effect.fn("Banneret.crossWorkspaceCli")(
  function* <A, E, R>(
    flags: { readonly baseDir: Option.Option<string> },
    run: (
      stateDir: string,
      grants: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<A, E | CrossWorkspaceError, R>,
  ) {
    const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
      quietLogs: true,
    });
    const grants = yield* readGrants(config.stateDir).pipe(
      Effect.mapError(
        () =>
          new CrossWorkspaceError({
            detail: `Could not read ${config.stateDir}/banneret/cross-workspace-grants.json. Fix or remove it, then retry.`,
          }),
      ),
    );
    return yield* run(config.stateDir, grants);
  },
  Effect.tapError((error) =>
    isCrossWorkspaceError(error) ? Console.error(error.message) : Effect.void,
  ),
);

const decodeThreadIdValue = Schema.decodeUnknownEffect(ThreadId);
const decodeThreadId = (value: string) =>
  decodeThreadIdValue(value.trim()).pipe(
    Effect.mapError(() => new CrossWorkspaceError({ detail: `'${value}' is not a thread id.` })),
  );

const grantCommand = Command.make("grant", {
  ...projectLocationFlags,
  thread: threadArgument,
}).pipe(
  Command.withDescription(
    "Let one thread list, read, message and wait on threads in every workspace on this machine.",
  ),
  Command.withHandler((flags) =>
    withGrants(flags, (stateDir, grants) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        if (!grants.includes(threadId)) yield* writeGrants(stateDir, [...grants, threadId]);
        yield* Console.log(`${threadId} can now reach threads in every workspace here.`);
      }),
    ),
  ),
);

const revokeCommand = Command.make("revoke", {
  ...projectLocationFlags,
  thread: threadArgument,
}).pipe(
  Command.withDescription("Return a thread to its own workspace."),
  Command.withHandler((flags) =>
    withGrants(flags, (stateDir, grants) =>
      Effect.gen(function* () {
        const threadId = yield* decodeThreadId(flags.thread);
        yield* writeGrants(
          stateDir,
          grants.filter((id) => id !== threadId),
        );
        yield* Console.log(`${threadId} now reaches only its own workspace.`);
      }),
    ),
  ),
);

const listCommand = Command.make("list", projectLocationFlags).pipe(
  Command.withDescription("List the threads that reach every workspace here."),
  Command.withHandler((flags) =>
    withGrants(flags, (_, grants) =>
      grants.length === 0
        ? Console.log("No thread reaches other workspaces.")
        : Effect.forEach(grants, (id) => Console.log(id), { discard: true }),
    ),
  ),
);

// Unlisted: listed commands must each be named in upstream's feedback subjects (FeedbackReport.ts).
export const crossWorkspaceCommand = Command.make("cross-workspace").pipe(
  Command.unlisted,
  Command.withDescription(
    "Let a chosen orchestrator thread reach threads in every workspace on this machine. Off by default.",
  ),
  Command.withSubcommands([grantCommand, revokeCommand, listCommand]),
);
