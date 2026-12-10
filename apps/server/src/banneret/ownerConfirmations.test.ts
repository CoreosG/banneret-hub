import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  personDeviceIdentityUrl,
  AuthAccessWriteScope,
  BANNERET_RELAY_FEED_WS_METHODS,
  CROSS_WORKSPACE_WS_METHODS,
  ThreadId,
  EnvironmentId,
  type AuthSessionId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { makeDpopKey } from "../auth/dpop.testkit.ts";
import { bindDeviceIdentity } from "./personDeviceIdentity.ts";
import { EnvironmentAuth, layerRuntime } from "../auth/EnvironmentAuth.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { ServerConfig, layerTest } from "../config.ts";
import { ServerEnvironment, ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { layerTest as settingsLayer } from "../serverSettings.ts";
import { pairingRedirect } from "./linkedOrchestratorProof.ts";
import {
  LinkedAgentActivity,
  linkedAgentActivityHandlers,
  linkedAgentActivityRoute,
  makeLinkedAgentActivity,
} from "./linkedAgentActivity.ts";
import { ownerConfirmationsRoute, syncOwnerConfirmations } from "./ownerConfirmations.ts";
import { bindPeerLinkEnvironment } from "./peerLinkEnvironment.ts";
import { readPersonDevices } from "./personDeviceStore.ts";
import { personDevicesHandler } from "./personSession.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  deviceConfirmation: true,
  crossWorkspaceGrants: true,
}));

const scopes = [AuthAccessReadScope, AuthAccessWriteScope];
const host = Effect.fnUntraced(function* (name: string) {
  const descriptor = descriptorOf(name, name);
  const id = descriptor.environmentId;
  const context = yield* Layer.build(
    layerRuntime.pipe(
      Layer.provideMerge(settingsLayer({ linkedEnvironmentsEnabled: true })),
      Layer.provideMerge(layerTest(process.cwd(), { prefix: `owner-${name}-` })),
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(NodeCrypto.layer),
    ),
  );
  const auth = Context.get(context, EnvironmentAuth);
  const sessions = Context.get(context, SessionStore);
  const owner = yield* sessions.issue({ subject: "desktop-bootstrap", scopes });
  const redirectUri = yield* pairingRedirect(
    "http://127.0.0.1/t3code-peer-link",
    {
      getDescriptor: Effect.succeed(descriptor),
    },
    Context.get(context, ServerSecretStore),
    Effect.fail,
  );
  const links = new Map<
    string,
    { origin: string; token: string; access: "full-access" | "read-only" }
  >();
  const peer = (environmentId: EnvironmentId) => {
    const link = links.get(environmentId);
    return link
      ? {
          environmentId,
          urls: [link.origin],
          label: environmentId,
          access: link.access,
          linkedAt: DateTime.makeUnsafe(0),
          expiresAt: DateTime.makeUnsafe("2999-01-01"),
          lastReachedAt: null,
          lastError: null,
        }
      : undefined;
  };
  const peers = Layer.mock(PeerLinks)({
    enabled: Effect.succeed(true),
    names: Effect.sync(() =>
      Array.from(links.keys(), (key) => ({
        environmentId: EnvironmentId.make(key),
        label: key,
      })),
    ),
    recordExpiry: () => Effect.void,
    get: (environmentId) => Effect.succeed(Option.fromNullishOr(peer(environmentId))),
    resolve: (environmentId) =>
      Effect.sync(() => ({
        link: peer(environmentId)!,
        url: links.get(environmentId)!.origin,
        token: links.get(environmentId)!.token,
        capabilities: descriptor.capabilities,
      })),
  });
  const services = yield* Layer.build(
    peers.pipe(Layer.provideMerge(Layer.succeedContext(context))),
  );
  const here = { getEnvironmentId: Effect.succeed(id) };
  const runtime = Context.add(
    Context.add(services, ServerEnvironmentIdentity, here),
    ServerEnvironment,
    {
      ...here,
      getDescriptor: Effect.succeed(descriptor),
    },
  );
  const named = ThreadId.make("release-planning");
  const shell = { ...liveThreadShell(named), title: "Plan the release" };
  const readers = yield* Layer.build(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(threadId === named ? shell : null),
      listActiveShellIndex: () =>
        Effect.succeed([
          {
            id: named,
            projectId: shell.projectId,
            lineage: shell.lineage,
            settledOverride: null,
            settledAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            snoozedUntil: null,
            mayBeLive: true,
            hasRemoteTasks: false,
          },
        ]),
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: [shell],
          archivedThreads: [],
        }),
    }),
  );
  const routeServices = Context.merge(runtime, readers);
  const route = yield* HttpRouter.toHttpEffect(
    Layer.merge(ownerConfirmationsRoute, linkedAgentActivityRoute),
  ).pipe(Effect.provideContext(routeServices));
  const requestServices = Context.omit(PeerLinks)(routeServices);
  return {
    id,
    origin: `http://${name}.invalid`,
    context: routeServices,
    links,
    sessions,
    handler: route.pipe(Effect.provideContext(requestServices)),
    issueLink: (from: string) =>
      Effect.gen(function* () {
        const issued = yield* auth.issueMcpClientSession({
          label: from,
          access: "full-access",
          peerLink: true,
          client: { deviceType: "bot" },
        });
        return issued;
      }),
    bindLink: (sessionId: string, remote: string) =>
      bindPeerLinkEnvironment(sessionId, { peerLink: true, redirectUri: remote }).pipe(
        Effect.provideContext(context),
      ),
    redirectUri,
    pairDevice: (thumbprint?: string) =>
      sessions.issue({
        subject: "one-time-token",
        scopes,
        ...(thumbprint && { proofKeyThumbprint: thumbprint }),
      }),
    list: personDevicesHandler(
      { sessionId: owner.sessionId, scopes },
      auth,
    )({ action: "list" }).pipe(Effect.provideContext(routeServices)),
    confirm: (sessionId: AuthSessionId, confirmed = true) =>
      personDevicesHandler(
        { sessionId: owner.sessionId, scopes },
        auth,
      )({ action: "confirm", sessionId, confirmed }).pipe(Effect.provideContext(routeServices)),
    record: readPersonDevices.pipe(
      Effect.provideService(ServerConfig, Context.get(context, ServerConfig)),
    ),
  };
});
type Host = Effect.Success<ReturnType<typeof host>>;

const connect = Effect.fnUntraced(function* (from: Host, to: Host) {
  const session = yield* to.issueLink(from.id);
  yield* to.bindLink(session.sessionId, from.redirectUri);
  from.links.set(to.id, { origin: to.origin, token: session.token, access: "full-access" });
  return session.sessionId;
});

const transport = (hosts: ReadonlyArray<Host>) => {
  return Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      const destination = hosts.find((entry) => entry.origin === url.origin);
      if (!destination) return Effect.die("Unexpected owner confirmation destination");
      if (request.method === "POST" && request.body._tag !== "Uint8Array")
        return Effect.die("Expected a JSON body");
      const incoming = HttpServerRequest.fromWeb(
        new Request(url, {
          method: request.method,
          headers: request.headers,
          ...(request.body._tag === "Uint8Array" && {
            body: new TextDecoder().decode(request.body.body),
          }),
        }),
      );
      return destination.handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, incoming),
        Effect.map((response) =>
          HttpClientResponse.fromWeb(request, HttpServerResponse.toWeb(response)),
        ),
        Effect.orDie,
        Effect.scoped,
      );
    }),
  );
};

const sync = (target: Host, hosts: ReadonlyArray<Host>) =>
  syncOwnerConfirmations().pipe(
    Effect.provide(transport(hosts)),
    Effect.provideContext(target.context),
  );

it.live("reads a one-way linked host's live threads only after the host confirms the pairing", () =>
  Effect.gen(function* () {
    const source = yield* host("source");
    const builder = yield* host("builder");
    const paired = yield* connect(source, builder);
    const read = Effect.gen(function* () {
      const shared = yield* makeLinkedAgentActivity;
      const handlers = yield* linkedAgentActivityHandlers(Effect.succeed(true)).pipe(
        Effect.provideService(LinkedAgentActivity, shared),
      );
      return (yield* Stream.runHead(handlers[BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity]()))
        .valueOrUndefined;
    }).pipe(
      Effect.scoped,
      Effect.provide(transport([builder])),
      Effect.provideContext(source.context),
    );

    expect(yield* read).toEqual([{ environmentId: builder.id, label: builder.id, threads: [] }]);
    yield* builder.confirm(paired);
    expect(yield* read).toEqual([
      {
        environmentId: builder.id,
        label: builder.id,
        threads: [
          { threadId: "release-planning", title: "Plan the release", state: "working", issues: [] },
        ],
      },
    ]);
    yield* builder.confirm(paired, false);
    expect(yield* read).toEqual([{ environmentId: builder.id, label: builder.id, threads: [] }]);
  }).pipe(withCompanyPolicy),
);

it.live(
  "imports owner devices and incoming link identities, preserves local revocation, and seeds a newly linked host",
  () =>
    Effect.gen(function* () {
      const a = yield* host("laptop");
      const b = yield* host("server");
      const c = yield* host("new-host");
      const hosts = [a, b, c];
      const aOnB = yield* connect(a, b);
      const bOnA = yield* connect(b, a);
      yield* b.confirm(aOnB);
      yield* a.confirm(bOnA);
      const phoneOnA = yield* a.pairDevice("phone-proof-key");
      const phoneOnB = yield* b.pairDevice("phone-proof-key");
      const sameName = yield* b.pairDevice("different-key");
      yield* a.confirm(phoneOnA.sessionId);

      const cOnA = yield* connect(c, a);
      const cOnB = yield* connect(c, b);
      const bOnC = yield* connect(b, c);
      yield* a.confirm(cOnA);
      yield* c.confirm(bOnC);
      yield* sync(b, hosts);
      expect((yield* b.record)?.confirmed).toEqual(
        expect.arrayContaining([phoneOnB.sessionId, cOnB]),
      );
      expect((yield* b.record)?.confirmed).not.toContain(sameName.sessionId);
      expect(
        (yield* b.list).devices.find((row) => row.sessionId === phoneOnB.sessionId)?.confirmedOn,
      ).toBe("laptop");
      const phoneOnC = yield* c.pairDevice("phone-proof-key");
      yield* sync(c, hosts);
      expect(
        (yield* c.list).devices.find((row) => row.sessionId === phoneOnC.sessionId)?.confirmedOn,
      ).toBe("laptop");
      yield* b.confirm(phoneOnB.sessionId, false);
      yield* sync(b, hosts);
      expect((yield* b.record)?.confirmed).not.toContain(phoneOnB.sessionId);
      expect((yield* a.record)?.confirmed).toContain(phoneOnA.sessionId);

      const tabletOnA = yield* a.pairDevice("tablet-proof-key");
      const tabletOnC = yield* c.pairDevice("tablet-proof-key");
      yield* a.confirm(tabletOnA.sessionId);
      const aOnC = yield* connect(a, c);
      yield* sync(c, hosts);
      expect((yield* c.record)?.confirmed).not.toContain(tabletOnC.sessionId);
      yield* c.confirm(aOnC);
      const outgoing = c.links.get(a.id)!;
      c.links.set(a.id, { ...outgoing, access: "read-only" });
      yield* sync(c, hosts);
      expect((yield* c.record)?.confirmed).not.toContain(tabletOnC.sessionId);
      c.links.set(a.id, outgoing);
      yield* sync(c, hosts);
      expect((yield* c.record)?.confirmed).toContain(tabletOnC.sessionId);

      const access = yield* Effect.gen(function* () {
        const grants = yield* crossWorkspaceGrants;
        yield* grants.ready;
        yield* grants.grant(ThreadId.make("release-planning"), aOnB);
        return (yield* crossWorkspaceRpcHandlers(Effect.succeed(true)))[
          CROSS_WORKSPACE_WS_METHODS.list
        ];
      }).pipe(Effect.provideContext(b.context));
      const listed = access().pipe(
        Effect.provide(transport(hosts)),
        Effect.provideContext(Context.omit(PeerLinks)(b.context)),
      );
      expect((yield* listed).grants).toEqual([
        expect.objectContaining({ title: "Plan the release", linkId: aOnB }),
      ]);
      yield* b.sessions.revoke(aOnB);
      expect((yield* listed).grants).toEqual([
        expect.objectContaining({
          title: "Plan the release",
          linkId: aOnB,
          environmentLabel: expect.any(String),
        }),
      ]);
    }).pipe(withCompanyPolicy),
);

it.live(
  "a bearer identity proof for one host cannot bind a session on another or replace its key",
  () =>
    Effect.gen(function* () {
      const a = yield* host("laptop");
      const b = yield* host("server");
      const pairing = yield* b.pairDevice();
      const key = makeDpopKey();
      const iat = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000);
      const proof = (host: Host, signer = key) =>
        signer.sign({
          method: "POST",
          url: personDeviceIdentityUrl(host.id, pairing.sessionId),
          token: "unused",
          iat,
        });
      const bind = (attestation: string) =>
        bindDeviceIdentity(pairing.sessionId, attestation).pipe(Effect.provideContext(b.context));
      expect(yield* bind(proof(a))).toBe(false);
      expect(yield* bind(proof(b))).toBe(true);
      expect(yield* bind(proof(b, makeDpopKey()))).toBe(false);
    }).pipe(withCompanyPolicy),
);
