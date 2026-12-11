// Banneret Hub: Default has no relay to keep a person's orchestrators, so their linked machines tell each
// other. A project orchestrator's role travels with its thread as a statement the sending Hub signs with its
// link key. A main orchestrator is read from the machine that holds it, over this machine's links; nothing
// takes it over unasked. Both ends need Linked environments (Settings → Labs) and a full-access link.
import {
  EnvironmentId,
  TASK_LEASE_WS_METHODS,
  ThreadId,
  type HandoffRoleStatement,
  type OrchestratorDesignations,
  type OrchestratorElsewhere,
  type OrchestratorSelection,
  type ProjectId,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as NodePath from "@effect/platform-node/NodePath";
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
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { linkedDefaultMainPath } from "./httpDispatchCatalog.ts";
import { signHandoffRole, verifyHandoffRole } from "./linkedOrchestratorProof.ts";
import { slotOfProject } from "./OrchestratorRelay.ts";
import { PERSONAL_KEY } from "./OrchestratorScope.ts";
import { isActiveThread, readDesignations } from "./OrchestratorState.ts";
import { verifiedKeysOfSession } from "./peerLinkEnvironment.ts";

// A move signs as it sends, so a statement is only ever as old as one upload.
const STATEMENT_LIFETIME_MS = 5 * 60_000;
const PEER_TIMEOUT = "3 seconds";
const noStore = { "cache-control": "no-store" };
const denied = HttpServerResponse.empty({ status: 403, headers: noStore });

const Claims = Schema.fromJsonString(
  Schema.Struct({
    from: EnvironmentId,
    to: EnvironmentId,
    threadId: ThreadId,
    /** The project's repository, as a company's relay names a project role. */
    slot: Schema.String,
    expiresAt: Schema.Int,
  }),
);
const encodeClaims = Schema.encodeEffect(Claims);
const decodeClaims = Schema.decodeUnknownOption(Claims);

/**
 * The statement that goes with a thread leaving for `destination`, when it is the Default orchestrator of
 * its project here. A machine that cannot say so sends the thread without it.
 */
export const departingProjectRole = Effect.fn("Banneret.departingProjectRole")(
  function* (
    thread: { readonly id: ThreadId; readonly projectId: ProjectId },
    destination: EnvironmentId,
  ) {
    const config = yield* Effect.serviceOption(ServerConfig);
    const files = yield* Effect.serviceOption(FileSystem.FileSystem);
    const projects = yield* Effect.serviceOption(ProjectService);
    const secrets = yield* Effect.serviceOption(ServerSecretStore);
    const environment = yield* Effect.serviceOption(ServerEnvironment);
    if (
      Option.isNone(config) ||
      Option.isNone(files) ||
      Option.isNone(projects) ||
      Option.isNone(secrets) ||
      Option.isNone(environment)
    )
      return undefined;
    return yield* Effect.gen(function* () {
      const roles = (yield* readDesignations)[PERSONAL_KEY];
      if (roles?.projects[thread.projectId] !== thread.id) return undefined;
      const slot = yield* slotOfProject(thread.projectId);
      if (slot === undefined) return undefined;
      const claims = yield* encodeClaims({
        from: yield* environment.value.getEnvironmentId,
        to: destination,
        threadId: thread.id,
        slot,
        expiresAt: (yield* Clock.currentTimeMillis) + STATEMENT_LIFETIME_MS,
      });
      return { claims, signature: yield* signHandoffRole(claims) } satisfies HandoffRoleStatement;
    }).pipe(
      Effect.provideService(ServerConfig, config.value),
      Effect.provideService(FileSystem.FileSystem, files.value),
      Effect.provideService(ProjectService, projects.value),
      Effect.provideService(ServerSecretStore, secrets.value),
      Effect.provide(NodePath.layer),
    );
  },
  Effect.catch((error) =>
    Effect.as(
      Effect.logWarning("Could not state this thread's orchestrator role", error),
      undefined,
    ),
  ),
);

/**
 * The repository slot a move's statement names, when the sending machine signed it with a key this exact
 * link proved, for this thread and this machine. Anything else carries no role.
 */
export const statedDefaultRole = Effect.fn("Banneret.statedDefaultRole")(
  function* (
    source: {
      readonly threadId: ThreadId;
      readonly defaultProjectRole?: HandoffRoleStatement | undefined;
    },
    sessionId: string,
    sender: EnvironmentId,
    here: EnvironmentId,
  ) {
    const statement = source.defaultProjectRole;
    if (statement === undefined) return undefined;
    const claims = Option.getOrUndefined(decodeClaims(statement.claims));
    if (
      claims === undefined ||
      claims.from !== sender ||
      claims.to !== here ||
      claims.threadId !== source.threadId ||
      claims.expiresAt <= (yield* Clock.currentTimeMillis)
    )
      return undefined;
    const keys = yield* verifiedKeysOfSession(sessionId);
    return keys.some((key) => verifyHandoffRole(statement.claims, statement.signature, key))
      ? claims.slot
      : undefined;
  },
  Effect.orElseSucceed(() => undefined),
);

const Reply = Schema.Struct({ main: Schema.NullOr(ThreadId) });
const decodeReply = Schema.decodeUnknownEffect(Reply);

/** This machine's Default main orchestrator, while its thread can still hold the role. */
const liveDefaultMain = Effect.gen(function* () {
  const main = (yield* readDesignations)[PERSONAL_KEY]?.main;
  if (!main) return null;
  const thread = yield* (yield* ThreadManagementService).getThreadShell(main);
  return thread && isActiveThread(thread) ? main : null;
});

/** What a linked machine reads: one thread id, for a full-access link only. */
export const linkedDefaultMainRoute = HttpRouter.add(
  "GET",
  linkedDefaultMainPath,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return denied;
    const settings = yield* ServerSettingsService;
    if (!(yield* settings.getSettings).linkedEnvironmentsEnabled) return denied;
    const caller = yield* (yield* EnvironmentAuth).authenticateMcpClient(request);
    if (!caller.peerLink || caller.access !== "full-access") return denied;
    return HttpServerResponse.jsonUnsafe({ main: yield* liveDefaultMain }, { headers: noStore });
  }).pipe(Effect.orElseSucceed(() => denied)),
);

const readPeer = Effect.fn("Banneret.readLinkedDefaultMain")(function* (
  peers: PeerLinks["Service"],
  http: HttpClient.HttpClient,
  environmentId: EnvironmentId,
) {
  const destination = yield* peers.resolve(environmentId);
  const reply = yield* http
    .execute(
      HttpClientRequest.get(new URL(linkedDefaultMainPath, destination.url)).pipe(
        HttpClientRequest.bearerToken(destination.token),
      ),
    )
    .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
  // An older version has no such route, and a link below full access is refused.
  if (reply.status !== 200) return null;
  return (yield* reply.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(1)),
    Effect.flatMap(decodeReply),
  )).main;
});

/** Each linked machine's last answer, so one that stops answering still shows, as offline. */
const lastSeen = new WeakMap<PeerLinks["Service"], Map<EnvironmentId, ThreadId>>();

/** The Default main orchestrators the machines this one links to hold. */
const readLinkedMains = Effect.fn("Banneret.readLinkedDefaultMains")(
  function* (peers: PeerLinks["Service"], http: HttpClient.HttpClient) {
    if (!(yield* peers.enabled)) return [];
    const seen = lastSeen.get(peers) ?? new Map<EnvironmentId, ThreadId>();
    lastSeen.set(peers, seen);
    const found = yield* Effect.forEach(
      yield* peers.names,
      ({ environmentId, label }) =>
        readPeer(peers, http, environmentId).pipe(
          Effect.timeout(PEER_TIMEOUT),
          Effect.tap((main) =>
            Effect.sync(() => (main ? seen.set(environmentId, main) : seen.delete(environmentId))),
          ),
          Effect.map((main) => ({ main, online: true })),
          Effect.orElseSucceed(() => ({ main: seen.get(environmentId) ?? null, online: false })),
          Effect.map(({ main, online }): ReadonlyArray<OrchestratorElsewhere> =>
            main
              ? [
                  {
                    role: "main",
                    slot: "main",
                    environmentId,
                    threadId: main,
                    // A linked machine is known by its environment; there is no relay's machine id.
                    machineId: environmentId,
                    machine: label,
                    online,
                  },
                ]
              : [],
          ),
        ),
      // All at once, so any number of silent machines costs one timeout.
      { concurrency: "unbounded" },
    );
    return found.flat();
  },
  Effect.orElseSucceed((): ReadonlyArray<OrchestratorElsewhere> => []),
);

/**
 * Adds the linked machines' main to Default's `get` while this machine has none. Asking them uses this
 * machine's link credentials, so only a person may.
 */
export const defaultMainHandlers = Effect.fn("Banneret.defaultMainHandlers")(function* <E, R>(
  person: Effect.Effect<boolean>,
  orchestrator: (input: OrchestratorSelection) => Effect.Effect<OrchestratorDesignations, E, R>,
) {
  const peers = Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks));
  const http = Option.getOrUndefined(yield* Effect.serviceOption(HttpClient.HttpClient));
  return {
    [TASK_LEASE_WS_METHODS.orchestrator]: Effect.fn("Banneret.defaultOrchestrator")(function* (
      input: OrchestratorSelection,
    ) {
      const result = yield* orchestrator(input);
      if (
        !peers ||
        !http ||
        input.action !== "get" ||
        input.relayOrigin !== undefined ||
        result.main !== null ||
        result.mainOffline ||
        !(yield* person)
      )
        return result;
      const elsewhere = yield* readLinkedMains(peers, http);
      return elsewhere.length > 0 ? { ...result, elsewhere } : result;
    }),
  };
});
