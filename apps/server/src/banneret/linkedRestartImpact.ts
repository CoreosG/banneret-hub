import { managedCapabilityDenial } from "@t3tools/contracts";
// Banneret Hub: the restart counts of linked machines, and the HTTP reads of this machine's own.
// Each machine counts its own processes and sends numbers only. One that does not answer in time is
// unknown and holds nothing else up.
import {
  AuthOrchestrationReadScope,
  BANNERET_RESTART_IMPACT_WS_METHOD,
  BanneretRestartImpact,
  BanneretRestartKind,
  type BanneretRestartImpactResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { linkedRestartImpactPath, restartImpactPath } from "./httpDispatchCatalog.ts";
import { RestartImpact } from "./restartImpact.ts";

const PEER_TIMEOUT = "3 seconds";
// The command line waits 10 s, part of which it spends signing in.
const LOCAL_COUNT_TIMEOUT = "7 seconds";
const noStore = { "cache-control": "no-store" };
const denied = HttpServerResponse.empty({ status: 403, headers: noStore });
export const RestartImpactReply = Schema.Struct({
  impact: Schema.NullOr(BanneretRestartImpact),
  /** Why there is no count. Only the local read sends it. */
  reason: Schema.optional(Schema.String),
});
const decodeReply = Schema.decodeUnknownEffect(RestartImpactReply);
const decodeKind = Schema.decodeUnknownOption(BanneretRestartKind);

// Thread titles stay in the app.
const countsOnly = (here: BanneretRestartImpactResult["here"]) =>
  here && {
    replies: here.replies,
    terminalCommands: here.terminalCommands,
    otherProcesses: here.otherProcesses,
    threads: here.threads,
    keptJobs: here.keptJobs,
  };

/** What `service restart` and `update` read from the server they are about to restart. */
export const restartImpactRoute = Layer.unwrap(
  Effect.gen(function* () {
    const counter = yield* RestartImpact;
    return HttpRouter.add(
      "GET",
      restartImpactPath,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* (yield* EnvironmentAuth).authenticateHttpRequest(request);
        if (!session.scopes.includes(AuthOrchestrationReadScope)) return denied;
        let reason: string | undefined;
        const impact = countsOnly(
          yield* counter.here("restart", {
            within: LOCAL_COUNT_TIMEOUT,
            onUnknown: (why) => {
              reason = why;
            },
          }),
        );
        return HttpServerResponse.jsonUnsafe({ impact, reason }, { headers: noStore });
      }).pipe(Effect.orElseSucceed(() => denied)),
    );
  }),
);

export const linkedRestartImpactRoute = Layer.unwrap(
  Effect.gen(function* () {
    const counter = yield* RestartImpact;
    return HttpRouter.add(
      "GET",
      linkedRestartImpactPath,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers.origin !== undefined) return denied;
        const settings = yield* ServerSettingsService;
        if (managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments") !== undefined)
          return denied;
        const caller = yield* (yield* EnvironmentAuth).authenticateMcpClient(request);
        if (!caller.peerLink) return denied;
        const restart = decodeKind(
          new URL(request.url, "http://localhost").searchParams.get("restart"),
        );
        if (Option.isNone(restart)) {
          return HttpServerResponse.empty({ status: 400, headers: noStore });
        }
        const impact = countsOnly(yield* counter.here(restart.value));
        return HttpServerResponse.jsonUnsafe({ impact }, { headers: noStore });
      }).pipe(Effect.orElseSucceed(() => denied)),
    );
  }),
);

const readPeer = Effect.fn("BanneretRestartImpact.readPeer")(function* (
  peers: PeerLinks["Service"],
  http: HttpClient.HttpClient,
  environmentId: EnvironmentId,
  restart: BanneretRestartKind,
) {
  const destination = yield* peers.resolve(environmentId);
  const url = new URL(linkedRestartImpactPath, destination.url);
  url.searchParams.set("restart", restart);
  const reply = yield* http
    .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(destination.token)))
    .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
  // A machine on an older version has no such route.
  if (reply.status !== 200) return null;
  return (yield* reply.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(16)),
    Effect.flatMap(decodeReply),
  )).impact;
});

export const readLinkedRestartImpact = Effect.fn("BanneretRestartImpact.linked")(
  function* (
    peers: PeerLinks["Service"],
    http: HttpClient.HttpClient,
    restart: BanneretRestartKind,
  ) {
    if (peers.disabled !== undefined) return [];
    return yield* Effect.forEach(
      yield* peers.names,
      ({ environmentId, label }) =>
        readPeer(peers, http, environmentId, restart).pipe(
          Effect.timeout(PEER_TIMEOUT),
          Effect.orElseSucceed(() => null),
          Effect.map((impact) => ({ environmentId, label, impact })),
        ),
      // All at once, so any number of silent machines costs one timeout.
      { concurrency: "unbounded" },
    );
  },
  Effect.orElseSucceed(() => []),
);

export const restartImpactHandlers = Effect.fnUntraced(function* (person: Effect.Effect<boolean>) {
  const counter = yield* RestartImpact;
  const peers = Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks));
  const http = Option.getOrUndefined(yield* Effect.serviceOption(HttpClient.HttpClient));
  return {
    [BANNERET_RESTART_IMPACT_WS_METHOD]: (input: {
      readonly restart: BanneretRestartKind;
      readonly linked?: boolean;
    }) =>
      Effect.all(
        {
          here: counter.here(input.restart),
          // Asking linked machines uses this machine's link credentials, so only a person may.
          linked:
            input.linked === false || !peers || !http
              ? Effect.succeed([])
              : Effect.flatMap(person, (verified) =>
                  verified
                    ? readLinkedRestartImpact(peers, http, input.restart)
                    : Effect.succeed([]),
                ),
        },
        { concurrency: "unbounded" },
      ),
  };
});
