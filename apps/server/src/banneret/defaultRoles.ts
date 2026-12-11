// Banneret Hub: Default has no relay, so a person's linked machines tell each other about orchestrators.
// A role travels with its thread in a statement the sending Hub signs (the main role only on a person's
// move), and a machine with no main reads a linked one's. Nothing replaces a main unasked. Both ends need
// Linked environments (Settings → Labs) and a full-access link.
import {
  EnvironmentId,
  TASK_LEASE_WS_METHODS,
  ThreadId,
  type HandoffRoleStatement,
  type OrchestrationProjectShell,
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
import { inCompany, slotOfProject } from "./OrchestratorRelay.ts";
import { loadScopes, PERSONAL_KEY } from "./OrchestratorScope.ts";
import {
  designationLock,
  emptyDesignations,
  isActiveThread,
  readDesignations,
  saveDesignations,
} from "./OrchestratorState.ts";
import { verifiedKeysOfSession } from "./peerLinkEnvironment.ts";
import { raiseSensitiveCard, sensitiveCardKey } from "./sensitiveCards.ts";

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
    /** The thread is the sender's main orchestrator, and a person started this move. */
    main: Schema.optionalKey(Schema.Boolean),
    /** The project's repository, as a company's relay names a project role. */
    project: Schema.optionalKey(Schema.String),
    expiresAt: Schema.Int,
  }),
);
const encodeClaims = Schema.encodeEffect(Claims);
const decodeClaims = Schema.decodeUnknownOption(Claims);

// The moves a person started, by thread. A move can wait for a turn to end before it is sent, so the fact
// is kept here; after a restart nobody's is known, and the main role stays behind.
const personMoves = new Map<ThreadId, EnvironmentId>();

/** Records who started a move: only a person's takes the main orchestrator role along. */
export const recordMoveAuthor = (threadId: ThreadId, destination: EnvironmentId, person: boolean) =>
  Effect.sync(() => {
    if (person) personMoves.set(threadId, destination);
    else personMoves.delete(threadId);
  });

/**
 * The statement that goes with a thread leaving for `destination`, when it is a Default orchestrator
 * here. A machine that cannot say so sends the thread without it.
 */
export const departingDefaultRoles = Effect.fn("Banneret.departingDefaultRoles")(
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
      const main = roles?.main === thread.id && personMoves.get(thread.id) === destination;
      const project =
        roles?.projects[thread.projectId] === thread.id
          ? yield* slotOfProject(thread.projectId)
          : undefined;
      if (!main && project === undefined) return undefined;
      const claims = yield* encodeClaims({
        from: yield* environment.value.getEnvironmentId,
        to: destination,
        threadId: thread.id,
        ...(main && { main }),
        ...(project !== undefined && { project }),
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
 * The roles a move's statement names, when the sending machine signed it with a key this exact link
 * proved, for this thread and this machine. Anything else carries no role.
 */
export const statedDefaultRoles = Effect.fn("Banneret.statedDefaultRoles")(
  function* (
    source: {
      readonly threadId: ThreadId;
      readonly defaultRoles?: HandoffRoleStatement | undefined;
    },
    sessionId: string,
    sender: EnvironmentId,
    here: EnvironmentId,
  ) {
    const statement = source.defaultRoles;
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
      ? { main: claims.main === true, project: claims.project }
      : undefined;
  },
  Effect.orElseSucceed(() => undefined),
);

/**
 * Gives a Default main orchestrator that moved here its role. Where this machine already has one, a
 * person picks which stays main: the card asks even where no safeguard does, and saying no leaves the
 * thread that arrived an ordinary one.
 */
export const followDefaultMain = Effect.fn("Banneret.followDefaultMain")(function* (
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
  arrived: ThreadId,
  source: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  scratchWorkspace: string | null,
) {
  const scope = (yield* loadScopes()).find((candidate) => candidate.key === PERSONAL_KEY);
  if (!scope || !inCompany(scope, project, scratchWorkspace)) return;
  const threads = yield* ThreadManagementService;
  const here = yield* (yield* ServerEnvironment).getEnvironmentId;
  const held = (yield* readDesignations)[PERSONAL_KEY]?.main ?? null;
  if (held === arrived) return;
  const holder = held === null ? null : yield* threads.getThreadShell(held);
  // A role still naming the thread this one was moved from is the same role on its way back.
  const free =
    held === null ||
    (holder?.handoff?.state === "departed" &&
      holder.handoff.environmentId === source.environmentId &&
      holder.handoff.threadId === source.threadId);
  const context = yield* Effect.context<Effect.Services<typeof readDesignations>>();
  const unchanged = readDesignations.pipe(
    Effect.map((all) => (all[PERSONAL_KEY]?.main ?? null) === held),
    Effect.provideContext(context),
    Effect.orElseSucceed(() => false),
  );
  const approve = designationLock
    .withPermits(1)(
      Effect.gen(function* () {
        const stored = (yield* readDesignations)[PERSONAL_KEY] ?? emptyDesignations;
        const thread = yield* threads.getThreadShell(arrived);
        if (stored.main !== held || !thread || !isActiveThread(thread)) return false;
        yield* saveDesignations(PERSONAL_KEY, { ...stored, main: arrived });
        return true;
      }),
    )
    .pipe(
      Effect.provideContext(context),
      Effect.orElseSucceed(() => false),
    );
  yield* raiseSensitiveCard(here, {
    key: sensitiveCardKey("follow-main", arrived, held ?? ""),
    name: "orchestrator.handoff",
    tool: { tool: "banneret_thread_move" },
    threadId: arrived,
    target: {
      workspace: PERSONAL_KEY,
      role: "main",
      threadId: arrived,
      source: source.environmentId,
      ...(!free && { replaces: holder?.title ?? held }),
    },
    ...(!free && { always: true as const, stillCurrent: unchanged }),
    approve,
  });
});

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

/**
 * A main orchestrator that moved away is given up here once the machine it went to names it as its own.
 * Until then it shows as offline here, and nothing takes its place unasked.
 */
export const releaseMovedDefaultMain = Effect.gen(function* () {
  const peers = Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks));
  const http = Option.getOrUndefined(yield* Effect.serviceOption(HttpClient.HttpClient));
  if (!peers || !http) return;
  const main = (yield* readDesignations)[PERSONAL_KEY]?.main;
  if (!main) return;
  const handoff = (yield* (yield* ThreadManagementService).getThreadShell(main))?.handoff;
  if (handoff?.state !== "departed" || !(yield* peers.enabled)) return;
  const there = yield* readPeer(peers, http, handoff.environmentId).pipe(
    Effect.timeout(PEER_TIMEOUT),
  );
  if (there !== handoff.threadId) return;
  yield* designationLock.withPermits(1)(
    Effect.gen(function* () {
      const stored = (yield* readDesignations)[PERSONAL_KEY];
      if (stored?.main === main) yield* saveDesignations(PERSONAL_KEY, { ...stored, main: null });
    }),
  );
}).pipe(
  Effect.catch((error) => Effect.logWarning("Could not hand over the main orchestrator", error)),
  Effect.withSpan("Banneret.releaseMovedDefaultMain"),
);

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
