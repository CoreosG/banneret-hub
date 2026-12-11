// Banneret Hub: duty runs a shared machine takes from a linked environment. The person on duty keeps
// the duty on their own machine, which sends one run here and reads the answer back; this machine has
// the company admit every turn itself, and stops a run nobody is following. Off unless this is a
// shared machine with the duty loop on. States: docs/hub/map/orchestrators.md, "The duty loop".
import { PersonaHubModel } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { linkedPersonaRunPath } from "../httpDispatchCatalog.ts";

export const SeatRunStart = Schema.Struct({
  relayOrigin: Schema.String,
  personaId: Schema.String,
  /** The person on duty, as the company names them. It has to be who this machine is joined as. */
  operatorId: Schema.String,
  model: PersonaHubModel,
  title: Schema.String.check(Schema.isMaxLength(200)),
  prompt: Schema.String.check(Schema.isMaxLength(100_000)),
  /** The same key gets the same run, so a start whose answer was lost is not made twice. */
  key: Schema.String.check(Schema.isMaxLength(500)),
});
export type SeatRunStart = typeof SeatRunStart.Type;

export const SeatRunStarted = Schema.Struct({ run: Schema.String });

export const SeatRunState = Schema.Struct({
  ended: Schema.Boolean,
  turn: Schema.optional(Schema.String),
  reply: Schema.optional(Schema.String),
});
export type SeatRunState = typeof SeatRunState.Type;

/** What the shared machine's threads and its company supply. */
interface SeatMachine<E> {
  /** Starts a run, or fails when the company does not admit it. */
  readonly open: (input: SeatRunStart) => Effect.Effect<string, E>;
  /** Null when the id is not a run that was sent here, so no other thread is read or stopped. */
  readonly read: (runId: string) => Effect.Effect<SeatRunState | null, E>;
  readonly stop: (runId: string) => Effect.Effect<void, E>;
  /** True while the company shows that person holding the persona's duty. */
  readonly held: (run: SeatRunStart) => Effect.Effect<boolean, E>;
}

/** A holder that has not asked about its run for this long is gone, and so is the run. */
const SILENT_HOLDER_MILLIS = 5 * 60_000;

export function makeSeatRuns<E>(machine: SeatMachine<E>) {
  // The runs started here that their holder is still following. A restart ends their agents.
  const followed = new Map<string, { readonly input: SeatRunStart; readonly heardAt: number }>();
  const starting = Semaphore.makeUnsafe(1);
  const stop = Effect.fn("BanneretSeatRuns.stop")(function* (runId: string) {
    if ((yield* machine.read(runId)) === null) return;
    yield* machine.stop(runId);
    followed.delete(runId);
  });
  return {
    start: (input: SeatRunStart) =>
      starting.withPermits(1)(
        Effect.gen(function* () {
          for (const [runId, run] of followed) if (run.input.key === input.key) return runId;
          const runId = yield* machine.open(input);
          followed.set(runId, { input, heardAt: yield* Clock.currentTimeMillis });
          return runId;
        }),
      ),
    state: Effect.fn("BanneretSeatRuns.state")(function* (runId: string) {
      const run = followed.get(runId);
      if (run) followed.set(runId, { ...run, heardAt: yield* Clock.currentTimeMillis });
      return yield* machine.read(runId);
    }),
    stop,
    /** Stops every run whose holder went quiet or no longer holds the duty. */
    sweep: Effect.suspend(() =>
      Effect.forEach(
        [...followed],
        ([runId, { input, heardAt }]) =>
          Effect.gen(function* () {
            const silent = (yield* Clock.currentTimeMillis) - heardAt >= SILENT_HOLDER_MILLIS;
            // A company that cannot be reached says nothing; silence from the holder still does.
            if (!silent && (yield* machine.held(input).pipe(Effect.orElseSucceed(() => true))))
              return;
            yield* stop(runId);
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not stop a duty run sent to this machine", cause),
            ),
          ),
        { discard: true },
      ),
    ),
  };
}

interface SeatRuns {
  readonly start: (input: SeatRunStart) => Effect.Effect<string, unknown>;
  readonly state: (runId: string) => Effect.Effect<SeatRunState | null, unknown>;
  readonly stop: (runId: string) => Effect.Effect<void, unknown>;
}

// Set only on a shared machine with the duty loop on; everywhere else the routes refuse.
let seatRuns: SeatRuns | undefined;

export const installSeatRuns = (next: SeatRuns) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      seatRuns = next;
    }),
    () =>
      Effect.sync(() => {
        if (seatRuns === next) seatRuns = undefined;
      }),
  );

const NO_STORE = { "cache-control": "no-store" };
const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * A link that may only read cannot start anything here, and one that may do more could already start
 * a thread of its own, so a run adds nothing to what the link allows.
 */
const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  // Verifying renews the link's session, as each `/mcp` call does.
  const client = yield* (yield* EnvironmentAuth).authenticateMcpClient(request).pipe(Effect.option);
  if (Option.isNone(client)) return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  const linksEnabled = yield* (yield* ServerSettingsService).getSettings.pipe(
    Effect.map((current) => current.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );
  if (!linksEnabled) return refusal(403, "linked_environments_off");
  if (client.value.access === "read-only") return refusal(403, "read_only_link");
  if (!seatRuns) return refusal(403, "not_a_seat");
  return { runs: seatRuns, linkExpiresAt: client.value.linkExpiresAt };
});

const answer = (body: unknown, linkExpiresAt: DateTime.Utc | undefined) => {
  const response = HttpServerResponse.jsonUnsafe(body, { headers: NO_STORE });
  return linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );
};

const decodeStart = Schema.decodeUnknownEffect(SeatRunStart);
const decodeStop = Schema.decodeUnknownEffect(SeatRunStarted);

const startRoute = HttpRouter.add(
  "POST",
  `${linkedPersonaRunPath}/start`,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const input = yield* request.json.pipe(Effect.flatMap(decodeStart), Effect.option);
    if (Option.isNone(input)) return refusal(400, "invalid_request");
    return yield* admitted.runs.start(input.value).pipe(
      Effect.map((run) => answer({ run }, admitted.linkExpiresAt)),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("Did not take a duty run for a linked environment", error),
          refusal(409, "not_admitted"),
        ),
      ),
    );
  }),
);

const stateRoute = HttpRouter.add(
  "GET",
  `${linkedPersonaRunPath}/state`,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const run = new URLSearchParams(request.url.split("?", 2)[1] ?? "").get("run");
    if (!run) return refusal(400, "invalid_request");
    const state = yield* admitted.runs.state(run).pipe(Effect.option);
    if (Option.isNone(state)) return refusal(500, "run_read_failed");
    return state.value === null
      ? refusal(404, "run_not_found")
      : answer(state.value, admitted.linkExpiresAt);
  }),
);

const stopRoute = HttpRouter.add(
  "POST",
  `${linkedPersonaRunPath}/stop`,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const input = yield* request.json.pipe(Effect.flatMap(decodeStop), Effect.option);
    if (Option.isNone(input)) return refusal(400, "invalid_request");
    const stopped = yield* admitted.runs.stop(input.value.run).pipe(Effect.option);
    return Option.isNone(stopped)
      ? refusal(500, "run_stop_failed")
      : answer({}, admitted.linkExpiresAt);
  }),
);

/** What a shared machine serves to the environments linked to it. */
export const layer = Layer.mergeAll(startRoute, stateRoute, stopRoute);
