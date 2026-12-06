// Banneret Hub: `thread scratch-owners repair`. It shows, from the running server, what is wrong with the No
// project ownership file and which threads wait for an owner. Anyone who can run a shell can run it, so it
// changes nothing: the repair is the person's, in the app. No MCP tool exists for it either.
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
import { Command, GlobalFlag } from "effect/cli";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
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

/** Asks the running server for the preview. With no server running there is nothing to show. */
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
        client: { deviceType: "bot" },
      }),
      (session) => auth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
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

const repairCommand = Command.make("repair", { ...projectLocationFlags }).pipe(
  Command.withDescription(
    "Show what is wrong with this machine's No project ownership and which threads wait for an owner. The repair is made in the app.",
  ),
  Command.withHandler((flags) =>
    callServer(flags, (call) =>
      Effect.gen(function* () {
        const preview = yield* call({});
        yield* Console.log(describeScratchOwnersRepair(preview));
        if (preview.state === "readable") return;
        yield* Console.log(
          "\nThis command changes nothing. A person repairs it in the app, where the Hub offers Repair for this machine.",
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
