// Banneret Hub: `thread scratch-owners repair`. A person runs it on this machine when the No project
// ownership file cannot be read, or when threads wait for an owner. It asks the running server, which
// stays the one writer of the file, as the local CLI: the same trust as `thread cross-workspace`.
// No MCP tool exists for it, so an agent's own tools cannot place threads.
import {
  describeScratchOwnersRepair,
  ScratchOwnersRepairResult,
  type ScratchOwnersRepairInput,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag, Prompt } from "effect/cli";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { keepLocalCliSessionAlive } from "./crossWorkspaceCli.ts";
import { SCRATCH_OWNERS_REPAIR_ROUTE } from "./scratchOwnersRoute.ts";

class ScratchOwnersCliError extends Schema.TaggedError<ScratchOwnersCliError>()(
  "ScratchOwnersCliError",
  { detail: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}
const fail = (detail: string) => new ScratchOwnersCliError({ detail });

const isCliError = Schema.is(ScratchOwnersCliError);
const decodeResult = Schema.decodeUnknownEffect(ScratchOwnersRepairResult);

/** Calls the running server as the person's local CLI. With no server running, nothing is changed. */
const callServer = Effect.fn("Banneret.scratchOwnersCli.call")(function* <E, R>(
  flags: { readonly baseDir: Option.Option<string> },
  run: (
    call: (
      input: ScratchOwnersRepairInput,
    ) => Effect.Effect<ScratchOwnersRepairResult, ScratchOwnersCliError>,
  ) => Effect.Effect<void, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
    quietLogs: true,
  });
  yield* Effect.gen(function* () {
    const runtime = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
    if (Option.isNone(runtime))
      return yield* fail(
        `No running T3 Code server uses ${config.baseDir}, so nothing was changed. Start T3 Code, then retry.`,
      );
    const origin = runtime.value.origin;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const issued = yield* Effect.acquireRelease(
      auth.issueMcpClientSession({
        label: "t3 thread scratch-owners",
        access: "full-access",
        peerLink: false,
        localCli: true,
        client: { deviceType: "bot" },
      }),
      (session) => auth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
    yield* keepLocalCliSessionAlive(issued.sessionId);
    const http = yield* HttpClient.HttpClient;
    const send = Effect.fn("Banneret.scratchOwnersCli.send")(function* (
      input: ScratchOwnersRepairInput,
    ): Effect.fn.Return<ScratchOwnersRepairResult, ScratchOwnersCliError> {
      return yield* Effect.gen(function* () {
        const response = yield* HttpClientRequest.post(
          new URL(SCRATCH_OWNERS_REPAIR_ROUTE, origin).href,
        ).pipe(
          HttpClientRequest.bearerToken(issued.token),
          HttpClientRequest.bodyJsonUnsafe(input),
          http.execute,
        );
        const body: unknown = yield* response.json;
        if (response.status === 200) return yield* decodeResult(body);
        return yield* fail(
          typeof body === "object" && body !== null && "message" in body
            ? String(body.message)
            : `The server refused (${response.status}).`,
        );
      }).pipe(
        Effect.timeout(Duration.seconds(60)),
        Effect.mapError((error) =>
          isCliError(error)
            ? error
            : fail(`The T3 Code server at ${origin} did not answer; check it and retry.`),
        ),
      );
    });
    yield* run(send);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        EnvironmentAuth.layerRuntime.pipe(
          Layer.provide(ServerConfig.layer(config)),
          Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
        ),
        FetchHttpClient.layer,
      ),
    ),
  );
});

const assignFlag = Flag.String("assign").pipe(
  Flag.withDescription(
    "Give a thread an owner: <thread id>=<personal or a workspace id or name>. Repeat it.",
  ),
  Flag.atLeast(0),
);
const assignAllFlag = Flag.String("assign-all").pipe(
  Flag.withDescription(
    "Give every thread still waiting for an owner this one (personal or a workspace).",
  ),
  Flag.optional,
);

const repairCommand = Command.make("repair", {
  ...projectLocationFlags,
  assign: assignFlag,
  assignAll: assignAllFlag,
  yes: Flag.Boolean("yes").pipe(
    Flag.withDescription("Apply without asking."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Repair an unreadable scratch-owners.json, or give threads that lost their owner one. Threads without a choice stay hidden from agents.",
  ),
  Command.withHandler((flags) =>
    callServer(flags, (call) =>
      Effect.gen(function* () {
        const preview = yield* call({});
        yield* Console.log(describeScratchOwnersRepair(preview));
        if (preview.state === "readable") return;
        const target = (wanted: string) => {
          const hits = preview.targets.filter(
            (candidate) =>
              candidate.id === wanted || candidate.name.toLowerCase() === wanted.toLowerCase(),
          );
          return hits.length === 1
            ? Effect.succeed(hits[0]!.id)
            : fail(
                `'${wanted}' is not one workspace you can assign to (personal, or: ${preview.targets.map((t) => `${t.name} ${t.id}`).join(", ")}).`,
              );
        };
        const assign: Record<string, string> = {};
        if (Option.isSome(flags.assignAll)) {
          const owner = yield* target(flags.assignAll.value);
          for (const thread of preview.unassigned) assign[thread.threadId] = owner;
        }
        for (const entry of flags.assign) {
          const split = entry.indexOf("=");
          const id = entry.slice(0, split).trim();
          if (split < 0 || !preview.unassigned.some((thread) => thread.threadId === id))
            return yield* fail(`'${entry}' does not name a thread waiting for an owner.`);
          assign[id] = yield* target(entry.slice(split + 1).trim());
        }
        for (const thread of preview.unassigned)
          yield* Console.log(
            `${thread.threadId}  ${thread.title}  → ${assign[thread.threadId] ?? "stays unassigned"}`,
          );
        const left = preview.unassigned.filter(
          (thread) => assign[thread.threadId] === undefined,
        ).length;
        const confirmed =
          flags.yes ||
          (yield* Prompt.run(
            Prompt.Confirm({
              message:
                left === 0
                  ? "Apply?"
                  : `Apply, leaving ${left} thread${left === 1 ? "" : "s"} unassigned and hidden from agents?`,
              initial: false,
            }),
          ));
        if (!confirmed) return yield* Console.log("Nothing changed.");
        yield* Console.log(
          describeScratchOwnersRepair(
            yield* call({
              confirm: preview.fingerprint,
              assign: assign as ScratchOwnersRepairInput["assign"],
            }),
          ),
        );
      }),
    ),
  ),
);

// Unlisted: listed commands must each be named in upstream's feedback subjects (FeedbackReport.ts).
export const scratchOwnersCommand = Command.make("scratch-owners").pipe(
  Command.unlisted,
  Command.withDescription("Repair this machine's No project ownership."),
  Command.withSubcommands([repairCommand]),
);
