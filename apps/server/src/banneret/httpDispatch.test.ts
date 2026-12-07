import { expect, it } from "@effect/vitest";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  EnvironmentHttpApi,
  EnvironmentId,
  ProjectId,
  type AuthClientSession,
  type Project,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import {
  Etag,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as AuthHttp from "../auth/http.ts";
import {
  EnvironmentAuth,
  ServerAuthInvalidCredentialError,
  type AuthenticatedSession,
} from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PairingHttp from "../peer/http.ts";
import { PeerClientPairingIssuer } from "../peer/PeerClientPairing.ts";
import * as ProjectHttp from "../project/http.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { httpDispatchLayer } from "./httpDispatch.ts";
import { peerPairingApprovalPath, peerPairingPath } from "./httpDispatchCatalog.ts";
import { peerApprovalHeader, PeerWriteProof } from "./peerApproval.ts";
import { pairingTransport } from "./peerPairingDispatch.ts";
import { knownDispatch } from "./sensitiveActions.ts";
import { registerSensitiveCards, type SensitiveCard } from "./sensitiveCards.ts";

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
  .annotateMerge(EnvironmentHttpApi.annotations);

const testServices = Layer.mergeAll(
  Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(here) }),
  ServerSettingsService.layerTest({ linkedEnvironmentsEnabled: true }),
  ServerConfig.layerTest(process.cwd(), { prefix: "http-dispatch-" }),
  Layer.succeed(HttpRouter.RouterConfig, { caseSensitive: false }),
  NodeHttpPlatform.layer,
  Etag.layerWeak,
).pipe(Layer.provideMerge(NodeServices.layer));

it("classifies every endpoint in the registered environment API", () => {
  const endpoints = Object.values(EnvironmentHttpApi.groups).flatMap((group) =>
    Object.values(group.endpoints),
  );
  const missing = endpoints
    .map(({ method, path }) => `${method} ${path}`)
    .filter((route) => !knownDispatch("http", route));
  expect(missing).toEqual([]);
});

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

it.live("the actual project and peer routes enforce HTTP dispatch before writes", () =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const pairing = { clientLabel: "Other client's app", scopes: [AuthOrchestrationOperateScope] };
    const currentProject = { ...initialProject };
    let updated = 0;
    let issued = 0;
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
          scopes: [AuthOrchestrationOperateScope],
        };
      });
    });
    const auth = Layer.mock(EnvironmentAuth)({
      authenticateHttpRequest,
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
    const routes = HttpApiBuilder.layer(api).pipe(
      Layer.provide(Layer.mergeAll(ProjectHttp.layer, PairingHttp.layer)),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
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
    const handler = yield* HttpRouter.toHttpEffect(
      routes.pipe(Layer.provide(httpDispatchLayer)),
    ).pipe(Effect.provide(auth));
    const post = (path: string, data: unknown, token = "unconfirmed", proof?: string) =>
      handler.pipe(
        Effect.provide(auth),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(`https://fixture.example${path}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: token === "invalid-proof" ? `DPoP ${token}` : `Bearer ${token}`,
                ...(proof ? { [peerApprovalHeader]: proof } : {}),
              },
              body: JSON.stringify(data),
            }),
          ),
        ),
      );
    const project = { type: "project.update", commandId: "fixture", projectId: initialProject.id };
    const rootChange = { ...project, workspaceRoot: "/new/repo" };
    expect((yield* post("/API/Projects/Mutate", rootChange)).status).toBe(403);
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
