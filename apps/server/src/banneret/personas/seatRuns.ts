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
  readonly read: (runId: string) => Effect.Effect<SeatRunState, E>;
  readonly stop: (runId: string) => Effect.Effect<void, E>;
  /** True while the company shows that person holding the persona's duty. */
  readonly held: (run: SeatRunStart) => Effect.Effect<boolean, E>;
}

/** A holder that has not asked about its run for this long is gone, and so is the run. */
const SILENT_HOLDER_MILLIS = 5 * 60_000;

export function makeSeatRuns<E>(machine: SeatMachine<E>) {
  // The runs started here that are still followed, each by the one link that started it. No other
  // link reads or stops a run, and no other thread is reached at all. A restart forgets them.
  const followed = new Map<
    string,
    { readonly link: string; readonly input: SeatRunStart; readonly heardAt: number }
  >();
  const starting = Semaphore.makeUnsafe(1);
  const end = Effect.fn("BanneretSeatRuns.end")(function* (runId: string) {
    yield* machine.stop(runId);
    followed.delete(runId);
  });
  return {
    start: (link: string, input: SeatRunStart) =>
      starting.withPermits(1)(
        Effect.gen(function* () {
          // A key repeats an answer only to the same link asking for the same thing.
          for (const [runId, run] of followed)
            if (
              run.link === link &&
              run.input.key === input.key &&
              run.input.relayOrigin === input.relayOrigin &&
              run.input.personaId === input.personaId &&
              run.input.operatorId === input.operatorId
            )
              return runId;
          const runId = yield* machine.open(input);
          followed.set(runId, { link, input, heardAt: yield* Clock.currentTimeMillis });
          return runId;
        }),
      ),
    /** Null for a run this link did not start. */
    state: Effect.fn("BanneretSeatRuns.state")(function* (link: string, runId: string) {
      const run = followed.get(runId);
      if (run?.link !== link) return null;
      followed.set(runId, { ...run, heardAt: yield* Clock.currentTimeMillis });
      return yield* machine.read(runId);
    }),
    /** False for a run this link did not start. */
    stop: Effect.fn("BanneretSeatRuns.stop")(function* (link: string, runId: string) {
      if (followed.get(runId)?.link !== link) return false;
      yield* end(runId);
      return true;
    }),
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
            yield* end(runId);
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
  readonly start: (link: string, input: SeatRunStart) => Effect.Effect<string, unknown>;
  readonly state: (link: string, runId: string) => Effect.Effect<SeatRunState | null, unknown>;
  readonly stop: (link: string, runId: string) => Effect.Effect<boolean, unknown>;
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
  const { sessionId, linkExpiresAt } = client.value;
  return { runs: seatRuns, link: sessionId, linkExpiresAt };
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
    return yield* admitted.runs.start(admitted.link, input.value).pipe(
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
    const state = yield* admitted.runs.state(admitted.link, run).pipe(Effect.option);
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
    const stopped = yield* admitted.runs.stop(admitted.link, input.value.run).pipe(Effect.option);
    if (Option.isNone(stopped)) return refusal(500, "run_stop_failed");
    return stopped.value ? answer({}, admitted.linkExpiresAt) : refusal(404, "run_not_found");
  }),
);

/** What a shared machine serves to the environments linked to it. */
export const layer = Layer.mergeAll(startRoute, stateRoute, stopRoute);
