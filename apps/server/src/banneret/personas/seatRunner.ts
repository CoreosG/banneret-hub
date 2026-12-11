// Banneret Hub: the holder's side of a duty run on a shared machine. The linked environments are
// asked in turn until one takes the run; the duty, and everything written to the company, stay here.
import type { EnvironmentId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type { PeerLinks } from "../../peer/PeerLinks.ts";
import { linkedPersonaRunPath } from "../httpDispatchCatalog.ts";
import { dutyTitle, type DutyRunner, type DutyTask } from "./dutyLoop.ts";
import { SeatRunStarted, SeatRunState } from "./seatRuns.ts";

/** Starting makes a thread and asks the company, so it gets longer than a read. */
const START_TIMEOUT = "1 minute";
const CALL_TIMEOUT = "15 seconds";
/** A shared machine silent for this long is not coming back with an answer. */
const GIVE_UP_MILLIS = 10 * 60_000;

export class SeatRunError extends Schema.TaggedError<SeatRunError>()("SeatRunError", {
  reason: Schema.String,
}) {}

const decodeStarted = Schema.decodeUnknownEffect(SeatRunStarted);
const decodeState = Schema.decodeUnknownEffect(SeatRunState);

/** A run's id here names the machine it is on. */
const idOf = (environmentId: string, run: string) => `${environmentId} ${run}`;
const partsOf = (id: string) => {
  const [environmentId, run] = id.split(" ", 2);
  return { environmentId: environmentId as EnvironmentId, run: run! };
};

export function makeSeatRunner(input: {
  readonly links: PeerLinks["Service"];
  readonly http: HttpClient.HttpClient;
  readonly relayOrigin: string;
  /** Who this machine holds a persona's duty as. */
  readonly operator: (personaId: string) => string | undefined;
}): DutyRunner<SeatRunError, never> {
  const { links, http } = input;
  // When each run's machine last answered about it.
  const heard = new Map<string, number>();

  const send = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    request: (url: string) => HttpClientRequest.HttpClientRequest,
  ) {
    const peer = yield* links.resolve(environmentId);
    const response = yield* http.execute(
      request(`${peer.url}${linkedPersonaRunPath}`).pipe(
        HttpClientRequest.setHeaders({ authorization: `Bearer ${peer.token}` }),
      ),
    );
    // A peer renews a link each time it is used, and says when it now ends.
    const renewed = Option.flatMap(
      Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
      DateTime.make,
    );
    if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
    return { status: response.status, body: yield* response.json };
  });
  const call = Effect.fn("BanneretSeatRunner.call")(function* (
    environmentId: EnvironmentId,
    request: (url: string) => HttpClientRequest.HttpClientRequest,
    timeout: typeof START_TIMEOUT | typeof CALL_TIMEOUT,
  ) {
    return yield* send(environmentId, request).pipe(Effect.timeout(timeout));
  });

  /** Null when no linked environment takes it: none linked, none a shared machine, or all refused. */
  const start = Effect.fn("BanneretSeatRunner.start")(function* (task: DutyTask) {
    const operatorId = input.operator(task.personaId);
    if (!operatorId || !(yield* links.enabled)) return null;
    const body = {
      relayOrigin: input.relayOrigin,
      personaId: task.personaId,
      operatorId,
      model: task.model,
      title: dutyTitle(task),
      prompt: task.prompt,
      key: `${task.session}:${task.phase}:${task.request?.id ?? ""}`,
    };
    const names = yield* links.names.pipe(Effect.orElseSucceed(() => []));
    for (const { environmentId } of names) {
      const started = yield* call(
        environmentId,
        (url) =>
          HttpClientRequest.post(`${url}/start`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
        START_TIMEOUT,
      ).pipe(
        // Any other answer, such as an older version's "not found", means ask the next one.
        Effect.filterOrFail(
          ({ status }) => status === 200,
          ({ status }) => new SeatRunError({ reason: `HTTP ${status}` }),
        ),
        Effect.flatMap((reply) => decodeStarted(reply.body)),
        Effect.option,
      );
      if (Option.isNone(started)) continue;
      const id = idOf(environmentId, started.value.run);
      heard.set(id, yield* Clock.currentTimeMillis);
      return id;
    }
    return null;
  });

  const read = Effect.fn("BanneretSeatRunner.read")(function* (id: string) {
    const { environmentId, run } = partsOf(id);
    const reply = yield* call(
      environmentId,
      (url) => HttpClientRequest.get(`${url}/state?${new URLSearchParams({ run })}`),
      CALL_TIMEOUT,
    ).pipe(Effect.option);
    const now = yield* Clock.currentTimeMillis;
    if (Option.isSome(reply)) {
      // The machine no longer knows the run, so it will never answer.
      if (reply.value.status === 404) return { ended: true };
      if (reply.value.status === 200) {
        const state = yield* decodeState(reply.value.body).pipe(Effect.option);
        if (Option.isSome(state)) {
          heard.set(id, now);
          return state.value;
        }
      }
    }
    if (now - (heard.get(id) ?? now) >= GIVE_UP_MILLIS) return { ended: true };
    return yield* new SeatRunError({ reason: "The shared machine did not answer." });
  });

  return {
    start,
    read,
    // Asked once: a machine that misses it stops the run itself when it sees the duty has ended.
    stop: (id) => {
      const { environmentId, run } = partsOf(id);
      heard.delete(id);
      return call(
        environmentId,
        (url) =>
          HttpClientRequest.post(`${url}/stop`).pipe(HttpClientRequest.bodyJsonUnsafe({ run })),
        CALL_TIMEOUT,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not stop a duty run on a shared machine", cause),
        ),
        Effect.asVoid,
      );
    },
  };
}
