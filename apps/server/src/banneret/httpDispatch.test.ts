// @effect-diagnostics nodeBuiltinImport:off -- Watch the server's runtime state with synchronous registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayWriteScope,
  AuthSessionId,
  EnvironmentHttpApi,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ProjectId,
  type AuthClientSession,
  type Project,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import {
  Etag,
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { vi } from "vite-plus/test";
import {
  EnvironmentAuth,
  ServerAuthInvalidCredentialError,
  type AuthenticatedSession,
} from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { CloudLink } from "../cloud/CloudLink.ts";
import { ConnectReachability } from "../cloud/ConnectReachability.ts";
import * as CloudHttp from "../cloud/http.ts";
import * as DeviceHubProxy from "../device/DeviceHubProxy.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as OrchestrationHttp from "../orchestration-v2/http.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { encodeThreadHistoryCursor } from "../orchestration-v2/threadHistoryPaging.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as PairingHttp from "../peer/http.ts";
import { PeerClientPairingIssuer } from "../peer/PeerClientPairing.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import { layerMemory } from "../persistence/Sqlite.ts";
import * as ProjectHttp from "../project/http.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { runServer } from "../server.ts";
import { httpDispatchLayer, HttpDispatchRoutes } from "./httpDispatch.ts";
import { httpRoutes } from "./routes.ts";
import { peerPairingApprovalPath, peerPairingPath } from "./httpDispatchCatalog.ts";
import { peerApprovalHeader, PeerWriteProof } from "./peerApproval.ts";
import { pairingTransport } from "./peerPairingDispatch.ts";
import { knownDispatch } from "./sensitiveActions.ts";
import { registerSensitiveCards, type SensitiveCard } from "./sensitiveCards.ts";

const RawHttpRegistrations = Context.Reference<string[] | null>(
  "banneret/test/RawHttpRegistrations",
  { defaultValue: () => null },
);

const observeUnderlyingRouter = Layer.effect(
  HttpRouter.HttpRouter,
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const mounted = yield* RawHttpRegistrations;
    if (!mounted) return router;
    const qualified = (path: string, prefix: string) =>
      prefix ? HttpRouter.prefixPath(path, prefix) : path;
    const observe = (target: HttpRouter.HttpRouter, prefix = ""): HttpRouter.HttpRouter => ({
      ...target,
      prefixed: (path) => observe(target.prefixed(path), qualified(path, prefix)),
      add: (method, path, handler, options) =>
        target
          .add(method, path, handler, options)
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => mounted.push(`${method} ${qualified(path, prefix)}`)),
            ),
          ),
      addAll: (routes) =>
        target.addAll(routes).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              for (const { method, path } of routes)
                mounted.push(`${method} ${qualified(path, prefix)}`);
            }),
          ),
        ),
    });
    return observe(router);
  }),
);

vi.mock(import("effect/http"), async (load) => {
  const actual = await load();
  const serve: typeof actual.HttpRouter.serve = <A, E, R, HE, HR>(
    app: Layer.Layer<A, E, R>,
    options?: Parameters<typeof actual.HttpRouter.serve<A, E, R, HE, HR>>[1],
  ) => {
    const observedApp = app.pipe(Layer.provide(observeUnderlyingRouter));
    return actual.HttpRouter.serve<A, E, R | HttpRouter.HttpRouter, HE, HR>(observedApp, options);
  };
  return { ...actual, HttpRouter: { ...actual.HttpRouter, serve } };
});

const here = EnvironmentId.make("fixture-local");
const decodeProof = Schema.decodeUnknownEffect(PeerWriteProof);
const initialProject: Project = {
  id: ProjectId.make("designated"),
  title: "Project",
  workspaceRoot: "/old/repo",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
};
const api = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.projects)
  .add(EnvironmentHttpApi.groups.peerLink)
  .add(EnvironmentHttpApi.groups.connect)
  .add(EnvironmentHttpApi.groups.orchestration)
  .annotateMerge(EnvironmentHttpApi.annotations);

const testServices = Layer.mergeAll(
  Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(here) }),
  Layer.succeed(HostProcess.Hostname, "Fixture Mac"),
  ServerSettingsService.layerTest({ linkedEnvironmentsEnabled: true }),
  ServerConfig.layerTest(process.cwd(), { prefix: "http-dispatch-" }),
  Layer.succeed(HttpRouter.RouterConfig, { caseSensitive: false }),
  NodeHttpPlatform.layer,
  NodeCrypto.layer,
  Net.layer,
  Etag.layerWeak,
).pipe(Layer.provideMerge(NodeServices.layer));

it.live("classifies the HTTP, peer and plugin routes assembled by the server", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const console = yield* Console.Console;
    const hostEnvironment = yield* HostProcess.Environment;
    const path = yield* Path.Path;
    const ready = yield* Deferred.make<void>();
    const stateFile = path.basename(config.serverRuntimeStatePath);
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeFS.watch(path.dirname(config.serverRuntimeStatePath), (_event, fileName) => {
          if (fileName !== stateFile) return;
          Deferred.doneUnsafe(ready, Effect.void);
        }),
      ),
      (watcher) => Effect.sync(() => watcher.close()),
    );
    const mounted: string[] = [];
    const guarded: string[] = [];
    const server = yield* runServer.pipe(
      Effect.provideService(ServerConfig.ServerConfig, {
        ...config,
        host: "127.0.0.1",
        noBrowser: true,
        shellEnvironmentPrepared: true,
      }),
      Effect.provideService(Console.Console, { ...console, log: () => {} }),
      Effect.provideService(HostProcess.Environment, {
        HOME: config.baseDir,
        PATH: hostEnvironment.PATH,
      }),
      Effect.provideService(RawHttpRegistrations, mounted),
      Effect.provideService(HttpDispatchRoutes, (route) => {
        guarded.push(route);
      }),
      Effect.forkScoped,
    );
    yield* Deferred.await(ready).pipe(
      Effect.raceFirst(Fiber.join(server)),
      Effect.timeout("15 seconds"),
    );
    expect(mounted.toSorted()).toEqual(guarded.toSorted());
    expect(mounted.filter((route) => !knownDispatch("http", route))).toEqual([]);
    expect(mounted).toEqual(
      expect.arrayContaining([
        "GET *",
        "POST /api/attachments/upload/*",
        "POST /api/workspace-files/upload/*",
      ]),
    );
    const peer = mounted.filter((route) => / \/api\/(links|peer-link)\//.test(route));
    expect(peer).toContain(`POST ${peerPairingPath}`);
    expect(peer).toContain(`POST ${peerPairingApprovalPath}`);
    expect(peer.filter((route) => !knownDispatch("peer", route))).toEqual([]);
    const plugin = mounted.filter((route) => route.includes(" /banneret/"));
    expect(plugin).toContain("* /banneret/plugins/:source");
    expect(plugin.filter((route) => !knownDispatch("plugin", route))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(testServices)),
);

it.effect("sees registrations outside the dispatch guard", () =>
  Effect.gen(function* () {
    const mounted: string[] = [];
    const guarded: string[] = [];
    const app = Layer.merge(
      HttpRouter.add("GET", "/api/projects", HttpServerResponse.empty()).pipe(
        Layer.provide(httpDispatchLayer),
      ),
      HttpRouter.use((router) =>
        router.prefixed("/fixture").add("POST", "/unguarded", HttpServerResponse.empty()),
      ),
    ).pipe(Layer.provide(observeUnderlyingRouter));
    yield* HttpRouter.toHttpEffect(app).pipe(
      Effect.provide(Layer.mock(EnvironmentAuth)({})),
      Effect.provideService(RawHttpRegistrations, mounted),
      Effect.provideService(HttpDispatchRoutes, (route) => {
        guarded.push(route);
      }),
      Effect.asVoid,
    );
    expect(guarded).toContain("GET /api/projects");
    expect(mounted.filter((route) => !guarded.includes(route))).toEqual([
      "POST /fixture/unguarded",
    ]);
  }).pipe(Effect.provide(testServices)),
);

it.effect("an unclassified route fails the live router coverage check", () =>
  Effect.gen(function* () {
    const app = HttpRouter.add("POST", "/api/fixture/missing", HttpServerResponse.empty());
    const failed = yield* HttpRouter.toHttpEffect(app.pipe(Layer.provide(httpDispatchLayer))).pipe(
      Effect.provide(Layer.mock(EnvironmentAuth)({})),
      Effect.exit,
    );
    expect(failed._tag).toBe("Failure");
    expect(String(failed)).toContain("POST /api/fixture/missing");
  }).pipe(Effect.provide(testServices)),
);

it.live("the actual routes preserve their authorization after HTTP dispatch", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const pairing = { clientLabel: "Other client's app", scopes: [AuthOrchestrationOperateScope] };
    const currentProject = { ...initialProject };
    let updated = 0;
    let issued = 0;
    let liveActivities = false;
    let historyReads = 0;
    let mediaAuthentications = 0;
    let authentications = 0;
    const authenticateHttpRequest = Effect.fnUntraced(function* (
      request: HttpServerRequest.HttpServerRequest,
    ) {
      if (request.headers.authorization === "DPoP invalid-proof")
        return yield* new ServerAuthInvalidCredentialError({});
      return yield* Effect.sync((): AuthenticatedSession => {
        authentications++;
        const owner = request.headers.authorization === "Bearer person";
        return {
          sessionId: AuthSessionId.make(owner ? "person" : "unconfirmed"),
          subject: owner ? "desktop-bootstrap" : "one-time-token",
          method: "bearer-access-token",
          scopes:
            request.headers.authorization === "Bearer viewer"
              ? [AuthOrchestrationReadScope]
              : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthRelayWriteScope],
        };
      });
    });
    const auth = Layer.mock(EnvironmentAuth)({
      authenticateHttpRequest,
      authenticateWebSocketUpgrade: (request, use) =>
        Effect.sync(() => {
          expect(use).toBe("media");
          mediaAuthentications++;
          const owner = request.headers.authorization?.startsWith("Bearer person");
          return {
            sessionId: AuthSessionId.make(owner ? "person" : "unconfirmed"),
            subject: owner ? "desktop-bootstrap" : "one-time-token",
            method: "bearer-access-token",
            scopes: request.headers.authorization?.endsWith("-viewer")
              ? [AuthOrchestrationReadScope]
              : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          } satisfies AuthenticatedSession;
        }),
      listClientSessions: (current) =>
        Effect.succeed([
          {
            sessionId: AuthSessionId.make(current),
            current: true,
            subject: current === "person" ? "desktop-bootstrap" : "one-time-token",
            client: { deviceType: "desktop" },
            issuedAt: DateTime.makeUnsafe(0),
            lastConnectedAt: null,
            connected: true,
          } as AuthClientSession,
        ]),
      authenticateMcpClient: (request) =>
        Effect.succeed({
          sessionId: AuthSessionId.make(request.headers.authorization ?? "link"),
          label: "Other Hub",
          access: "full-access",
          peerLink: true,
        }),
    });
    const apiRoutes = HttpApiBuilder.layer(api).pipe(
      Layer.provide(
        Layer.mergeAll(
          ProjectHttp.layer,
          PairingHttp.layer,
          CloudHttp.layer,
          OrchestrationHttp.layer,
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectService)({
            update: ({ workspaceRoot, title }) =>
              Effect.sync(() => {
                updated++;
                if (workspaceRoot) currentProject.workspaceRoot = workspaceRoot;
                if (title) currentProject.title = title;
                return currentProject;
              }),
          }),
          Layer.mock(ProjectCloneTracker)({}),
          Layer.mock(CloudLink)({
            updateLiveActivityPreference: (enabled) =>
              Effect.sync(() => {
                liveActivities = enabled;
                return { ok: true };
              }),
          }),
          Layer.mock(ConnectReachability)({}),
          layerMemory,
          Layer.mock(OrchestrationEventStore)({}),
          Layer.mock(ProjectStoreV2)({}),
          Layer.mock(ProjectEnrichmentService)({}),
          Layer.mock(ThreadManagementService)({
            getThreadHistoryPage: () =>
              Effect.sync(() => ({
                snapshotSequence: ++historyReads,
                items: [],
                nextCursor: null,
                hasMoreHistory: false,
              })),
          }),
          Layer.mock(ServerRuntimeStartup)({ enqueueCommand: (operation) => operation }),
          Layer.succeed(PeerClientPairingIssuer, {
            issue: () =>
              Effect.sync(() => {
                issued++;
                return {
                  credential: "fixture-one-time-credential",
                  expiresAt: DateTime.makeUnsafe(0),
                };
              }),
          }),
        ),
      ),
    );
    const routes = Layer.merge(apiRoutes, DeviceHubProxy.layer);
    const handler = yield* HttpRouter.toHttpEffect(routes.pipe(Layer.provide(httpRoutes))).pipe(
      Effect.provide(auth),
    );
    const request = (path: string, init?: RequestInit) =>
      handler.pipe(
        Effect.catch((error) =>
          HttpServerRespondable.toResponseOrElse(error, HttpServerResponse.empty({ status: 500 })),
        ),
        Effect.provide(
          Layer.mergeAll(
            auth,
            FetchHttpClient.layer,
            Layer.mock(DeviceService)({ currentReadiness: () => Effect.succeed(null) }),
            Layer.mock(SessionStore)({
              cookieName: "test",
              legacyCookieName: undefined,
              awaitInvalidation: () => Effect.never,
            }),
          ),
        ),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(new Request(`https://fixture.example${path}`, init)),
        ),
      );
    const post = (path: string, data: unknown, token = "unconfirmed", proof?: string) =>
      request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: token === "invalid-proof" ? `DPoP ${token}` : `Bearer ${token}`,
          ...(proof ? { [peerApprovalHeader]: proof } : {}),
        },
        body: JSON.stringify(data),
      });
    const project = { type: "project.update", commandId: "fixture", projectId: initialProject.id };
    const rootChange = { ...project, workspaceRoot: "/new/repo" };
    const unconfirmed = yield* post("/API/Projects/Mutate", rootChange);
    expect(unconfirmed.status).toBe(403);
    expect(yield* Effect.promise(() => HttpServerResponse.toWeb(unconfirmed).json())).toEqual({
      code: "device_unconfirmed",
      message: expect.stringMatching(
        /Fixture Mac.*Settings → Sharing & access → Paired devices to confirm/,
      ),
    });
    const script = {
      id: "fixture",
      name: "Fixture",
      command: "true",
      icon: "play",
      runOnWorktreeCreate: true,
    };
    expect((yield* post("/api/projects/mutate", { ...project, scripts: [script] })).status).toBe(
      403,
    );
    const invalid = yield* post("/api/projects/mutate", rootChange, "invalid-proof");
    expect(invalid.status).toBe(401);
    expect(invalid.headers["www-authenticate"]).toBe("DPoP");
    expect(updated).toBe(0);
    expect((yield* post("/api/projects/mutate", { ...project, title: "Renamed" })).status).toBe(
      200,
    );
    const before = authentications;
    expect((yield* post("/api/projects/mutate", rootChange, "person")).status).toBe(200);
    expect(authentications - before).toBe(1);
    expect(currentProject.workspaceRoot).toBe("/new/repo");

    const activityPath = "/api/connect/live-activity-preference";
    const activity = { liveActivitiesEnabled: true };
    expect((yield* post(activityPath, activity)).status).toBe(403);
    expect(liveActivities).toBe(false);
    expect((yield* post(activityPath, activity, "person")).status).toBe(200);
    expect(liveActivities).toBe(true);

    const setupThread = "recipe-setup-private";
    const cursor = encodeThreadHistoryCursor({
      snapshotSequence: 1,
      sourceThreadId: setupThread,
      sourceItemId: "fixture-item",
      position: 0,
    });
    const history = `/api/orchestration/threads/${setupThread}/history?cursor=${cursor}`;
    const protocol = { [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT };
    const privateHistory = yield* request(history, {
      headers: { ...protocol, authorization: "Bearer viewer" },
    });
    expect(privateHistory.status).toBe(404);
    expect(yield* Effect.promise(() => HttpServerResponse.toWeb(privateHistory).json())).toEqual({
      reason: "thread_not_found",
    });
    expect(historyReads).toBe(0);
    expect(
      (yield* request(history, { headers: { ...protocol, authorization: "Bearer person" } }))
        .status,
    ).toBe(200);
    expect(historyReads).toBe(1);

    const fold = "/api/device-hub/vendor/serve-emu/api/fold";
    expect((yield* request(fold, { method: "POST" })).status).toBe(403);
    const inputSocket = "/api/device-hub/vendor/serve-sim/helper/ws";
    expect((yield* request(inputSocket, { headers: { upgrade: "websocket" } })).status).toBe(403);
    const mediaBefore = mediaAuthentications;
    expect(
      (yield* request(fold, { method: "POST", headers: { authorization: "Bearer person" } }))
        .status,
    ).toBe(503);
    expect(mediaAuthentications - mediaBefore).toBe(1);
    expect(
      (yield* request(fold, { method: "POST", headers: { authorization: "Bearer person-viewer" } }))
        .status,
    ).toBe(403);
    const snapshot = "/api/device-hub/vendor/serve-sim/api/screenshot";
    expect((yield* request(snapshot)).status).toBe(503);
    expect((yield* request(snapshot, { method: "POST" })).status).toBe(403);

    expect((yield* post(peerPairingPath, pairing, "link-a")).status).toBe(403);
    const pending = yield* post(peerPairingApprovalPath, pairing, "link-a").pipe(Effect.forkScoped);
    const card = yield* Queue.take(cards).pipe(Effect.timeout("5 seconds"));
    expect(card.target.pairing).toEqual(pairing);
    expect(issued).toBe(0);
    yield* card.approve;
    const approval = yield* Fiber.join(pending).pipe(Effect.timeout("5 seconds"));
    const body = yield* Effect.promise(() => HttpServerResponse.toWeb(approval).json());
    const { proof } = yield* decodeProof(body);
    expect(
      (yield* post(peerPairingPath, { ...pairing, clientLabel: "Changed" }, "link-a", proof))
        .status,
    ).toBe(403);
    expect((yield* post(peerPairingPath, pairing, "link-b", proof)).status).toBe(403);
    expect((yield* post(peerPairingPath, pairing, "link-a", proof)).status).toBe(200);
    expect((yield* post(peerPairingPath, pairing, "link-a", proof)).status).toBe(403);
    expect(issued).toBe(1);
  }).pipe(Effect.provide(testServices)),
);

it.effect("the pairing client refuses an older peer without sending a mint request", () =>
  Effect.gen(function* () {
    const paths: string[] = [];
    const olderPeer = HttpClient.make((request) =>
      Effect.sync(() => {
        paths.push(new URL(request.url).pathname);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
      }),
    );
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`https://fixture.example${peerPairingPath}`).pipe(
        HttpClientRequest.bearerToken("link"),
        HttpClientRequest.bodyJsonUnsafe({
          clientLabel: "Fixture",
          scopes: [AuthOrchestrationOperateScope],
        }),
      ),
    ).pipe(
      Effect.provide(
        pairingTransport.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, olderPeer))),
      ),
    );
    expect(response.status).toBe(404);
    expect(paths).toEqual([peerPairingApprovalPath]);
  }),
);
