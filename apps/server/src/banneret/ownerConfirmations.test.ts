import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  ownerConfirmationUrl,
  personDeviceIdentityUrl,
  type SignedOwnerConfirmation,
  AuthAccessWriteScope,
  BANNERET_RELAY_FEED_WS_METHODS,
  CROSS_WORKSPACE_WS_METHODS,
  ThreadId,
  EnvironmentId,
  type AuthSessionId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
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
import { proveDeviceIdentity } from "./personDeviceIdentity.ts";
import { EnvironmentAuth, layerRuntime } from "../auth/EnvironmentAuth.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { ServerConfig, layerTest } from "../config.ts";
import { ServerEnvironment, ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { seededGrant, testAuthority } from "./grantAuthority.testkit.ts";
import { crossWorkspaceRpcHandlers } from "./crossWorkspacePeers.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { layerTest as settingsLayer } from "../serverSettings.ts";
import {
  ownerShellKey,
  pairingRedirect,
  signOwnerConfirmation,
} from "./linkedOrchestratorProof.ts";
import {
  LinkedAgentActivity,
  linkedAgentActivityHandlers,
  linkedAgentActivityRoute,
  makeLinkedAgentActivity,
} from "./linkedAgentActivity.ts";
import { ownerConfirmationsRoute, syncOwnerConfirmations } from "./ownerConfirmations.ts";
import {
  bindPeerLinkEnvironment,
  hasVerifiedPeerKey,
  linkedOrchestratorDevices,
} from "./peerLinkEnvironment.ts";
import { OwnerGossip, makeOwnerGossip } from "./ownerDecisionGossip.ts";
import { readPersonDevices, updatePersonDevices } from "./personDeviceStore.ts";
import { personDevicesHandler, wasConfirmedPeer } from "./personSession.ts";

import { applyOwnerConfirmations, confirmationIdentities } from "./ownerConfirmationState.ts";
import { applyDeviceRevocation } from "./deviceRevocation.ts";
import { deviceFingerprint } from "./firstDevice.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  deviceConfirmation: true,
  crossWorkspaceGrants: true,
}));

const scopes = [AuthAccessReadScope, AuthAccessWriteScope];
const host = Effect.fnUntraced(function* (name: string, ownerKey?: string) {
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
  const owner = yield* sessions.issue({
    subject: "desktop-bootstrap",
    scopes,
    ...(ownerKey && { proofKeyThumbprint: ownerKey }),
  });
  const signPairing = Effect.fnUntraced(function* (origin: string, audience: EnvironmentId) {
    const proof = yield* pairingRedirect(
      "http://127.0.0.1/t3code-peer-link",
      { getDescriptor: Effect.succeed(descriptor) },
      Context.get(context, ServerSecretStore),
      Effect.fail,
    )(origin, audience);
    const challenge = Base64Url.encode(
      yield* Context.get(context, Digest.Digest)
        .digest(Digest.sha256, new TextEncoder().encode(proof.verifier))
        .pipe(Effect.orDie),
    );
    return { ...proof, challenge };
  });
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
            mayBeStuck: false,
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
  const routeServices = Context.add(
    Context.merge(runtime, readers),
    OwnerGossip,
    makeOwnerGossip(),
  );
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
    auth,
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
    bindLink: (
      sessionId: string,
      redirectUri: string,
      resource: string,
      codeChallenge: string,
      verifier: string,
    ) =>
      bindPeerLinkEnvironment(
        sessionId,
        { peerLink: true, redirectUri, resource, codeChallenge },
        { verifier, audience: id },
      ).pipe(Effect.provideContext(context)),
    signPairing,
    shellKey: ownerShellKey.pipe(Effect.provideContext(context)),
    signedShellProof: (payload: string) =>
      signOwnerConfirmation(ownerConfirmationUrl(payload)).pipe(Effect.provideContext(context)),
    apply: (decision: SignedOwnerConfirmation) =>
      personDevicesHandler(
        { sessionId: owner.sessionId, scopes },
        auth,
      )({ action: "apply-confirmation", decision }).pipe(Effect.provideContext(routeServices)),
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
    confirm: (sessionId: AuthSessionId, confirmed = true, decision?: SignedOwnerConfirmation) =>
      personDevicesHandler(
        { sessionId: owner.sessionId, scopes },
        auth,
      )({ action: "confirm", sessionId, confirmed, ...(decision && { decision }) }).pipe(
        Effect.provideContext(routeServices),
      ),
    record: readPersonDevices.pipe(
      Effect.provideService(ServerConfig, Context.get(context, ServerConfig)),
    ),
  };
});
type Host = Effect.Success<ReturnType<typeof host>>;

const connect = Effect.fnUntraced(function* (from: Host, to: Host) {
  const session = yield* to.issueLink(from.id);
  const resource = `${to.origin}/mcp`;
  const proof = yield* from.signPairing(to.origin, to.id);
  yield* to.bindLink(
    session.sessionId,
    proof.redirectUri,
    resource,
    proof.challenge,
    proof.verifier,
  );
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

const decisionFor = (
  from: Host,
  signer: ReturnType<typeof makeDpopKey>,
  identity: string,
  confirmed: boolean,
  at: number,
): SignedOwnerConfirmation => {
  const payload = JSON.stringify({ origin: from.id, host: from.id, identity, confirmed, at });
  return {
    payload,
    signer: "device",
    signature: signer.sign({
      method: "POST",
      url: ownerConfirmationUrl(payload),
      token: "unused",
      iat: Math.floor(at / 1000),
    }),
  };
};

const now = DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));

const ingest = (target: Host, records: ReadonlyArray<SignedOwnerConfirmation>) =>
  updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* confirmationIdentities();
      const result = yield* applyOwnerConfirmations(state, rows, records);
      return { next: result.state, value: result.accepted };
    }),
  ).pipe(Effect.provideContext(target.context));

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

it.live("relays exact owner decisions through a host with no matching pairing", () =>
  Effect.gen(function* () {
    const owner = makeDpopKey();
    const a = yield* host("relay-host", owner.thumbprint);
    const b = yield* host("origin-host", owner.thumbprint);
    const c = yield* host("destination-host", owner.thumbprint);
    const hosts = [a, b, c];
    const aOnB = yield* connect(a, b);
    yield* a.confirm(yield* connect(b, a));
    yield* b.confirm(aOnB);
    yield* a.confirm(yield* connect(c, a));
    yield* c.confirm(yield* connect(a, c));
    const onB = yield* b.pairDevice("same-pairing-key");
    const onC = yield* c.pairDevice("same-pairing-key");
    const identity = "device:same-pairing-key";
    const grant = decisionFor(b, owner, identity, true, yield* now);
    yield* b.confirm(onB.sessionId, true, grant);
    yield* sync(a, hosts);
    yield* sync(c, hosts);
    expect((yield* a.record)?.ownerDecisions ?? []).not.toContainEqual(grant);
    expect((yield* c.record)?.ownerDecisions).toContainEqual(grant);
    expect(
      (yield* c.list).devices.find((row) => row.sessionId === onC.sessionId)?.confirmedOn,
    ).toBe(b.id);

    const access = yield* Effect.gen(function* () {
      const grants = yield* crossWorkspaceGrants;
      yield* grants.ready;
      const sender = ThreadId.make("release-planning");
      yield* grants.grant(sender, aOnB, seededGrant(sender, aOnB));
      return (yield* crossWorkspaceRpcHandlers(Effect.succeed(true)))[
        CROSS_WORKSPACE_WS_METHODS.list
      ];
    }).pipe(Effect.provide(Layer.merge(Layer.succeedContext(b.context), testAuthority)));
    const listed = access().pipe(
      Effect.provide(transport(hosts)),
      Effect.provideContext(b.context),
    );
    expect((yield* listed).grants).toEqual([
      expect.objectContaining({ title: "Plan the release", linkId: aOnB }),
    ]);
    const withdrawal = decisionFor(b, owner, identity, false, yield* now);
    yield* b.confirm(onB.sessionId, false, withdrawal);
    yield* sync(a, hosts);
    yield* sync(c, hosts);
    expect((yield* c.record)?.ownerDecisions).toContainEqual(withdrawal);
    expect((yield* c.record)?.confirmed).not.toContain(onC.sessionId);
  }).pipe(withCompanyPolicy),
);

it.live("requires the original owner proof even for a confirmed peer signature", () =>
  Effect.gen(function* () {
    const owner = makeDpopKey();
    const peer = yield* host("peer", owner.thumbprint);
    const receiver = yield* host("receiver", owner.thumbprint);
    yield* receiver.confirm(yield* connect(peer, receiver));
    const pairing = yield* receiver.pairDevice("target-key");
    const grant = decisionFor(peer, owner, "device:target-key", true, yield* now);
    const forged = { ...grant, signature: yield* peer.signedShellProof(grant.payload) };
    const altered = { ...grant, payload: grant.payload.replace("target-key", "other-key") };
    expect(yield* ingest(receiver, [forged, altered])).toEqual([]);
    expect((yield* receiver.record)?.confirmed).not.toContain(pairing.sessionId);
    expect(yield* ingest(receiver, [grant])).toEqual([grant]);
    expect((yield* receiver.record)?.confirmed).toContain(pairing.sessionId);
  }).pipe(withCompanyPolicy),
);

it.live(
  "a presentation of a known host key without the pairing challenge proves no ownership",
  () =>
    Effect.gen(function* () {
      const sender = yield* host("sender");
      const receiver = yield* host("receiver");
      const genuine = yield* connect(sender, receiver);
      yield* receiver.confirm(genuine);
      const fake = yield* receiver.issueLink(sender.id);
      const resource = `${receiver.origin}/mcp`;
      const copied = yield* sender.signPairing(receiver.origin, receiver.id);
      yield* receiver.bindLink(
        fake.sessionId,
        copied.redirectUri,
        resource,
        "different-challenge",
        copied.verifier,
      );
      expect(
        yield* hasVerifiedPeerKey(fake.sessionId).pipe(Effect.provideContext(receiver.context)),
      ).toBe(false);
      expect((yield* receiver.record)?.confirmed).not.toContain(fake.sessionId);
      yield* receiver.confirm(fake.sessionId);
      expect(
        yield* wasConfirmedPeer(fake.sessionId).pipe(Effect.provideContext(receiver.context)),
      ).toBe(false);
      expect(yield* wasConfirmedPeer(genuine).pipe(Effect.provideContext(receiver.context))).toBe(
        true,
      );
    }).pipe(withCompanyPolicy),
);

it.live("a pairing proof made for one host proves nothing to another it is replayed to", () =>
  Effect.gen(function* () {
    const sender = yield* host("sender");
    const first = yield* host("first");
    const second = yield* host("second");
    // `first` receives the whole proof, then replays it to `second` under its own address, which
    // is the one `second` reads from a request that names it.
    const proof = yield* sender.signPairing(first.origin, first.id);
    const present = (receiver: typeof first) =>
      Effect.gen(function* () {
        const session = yield* receiver.issueLink(sender.id);
        yield* receiver.bindLink(
          session.sessionId,
          proof.redirectUri,
          `${first.origin}/mcp`,
          proof.challenge,
          proof.verifier,
        );
        return yield* hasVerifiedPeerKey(session.sessionId).pipe(
          Effect.provideContext(receiver.context),
        );
      });
    expect(yield* present(second)).toBe(false);
    expect(yield* present(first)).toBe(true);
  }).pipe(withCompanyPolicy),
);

it.live("withdraws a signing key before checking the next record in the batch", () =>
  Effect.gen(function* () {
    const owner = makeDpopKey();
    const other = makeDpopKey();
    const receiver = yield* host("receiver", owner.thumbprint);
    const signerPairing = yield* receiver.pairDevice(other.thumbprint);
    yield* receiver.confirm(signerPairing.sessionId);
    const target = yield* receiver.pairDevice("target-key");
    const at = yield* now;
    const withdrawal = decisionFor(receiver, owner, `device:${other.thumbprint}`, false, at);
    const grant = decisionFor(receiver, other, "device:target-key", true, at - 1);
    expect(yield* ingest(receiver, [withdrawal, grant])).toEqual([withdrawal]);
    expect((yield* receiver.record)?.confirmed).not.toContain(target.sessionId);
  }).pipe(withCompanyPolicy),
);

it.live("a withdrawal is terminal even when the owner signs a newer grant", () =>
  Effect.gen(function* () {
    const owner = makeDpopKey();
    const receiver = yield* host("receiver", owner.thumbprint);
    const pairing = yield* receiver.pairDevice("target-key");
    const at = yield* now;
    const withdrawal = decisionFor(receiver, owner, "device:target-key", false, at);
    const grant = decisionFor(receiver, owner, "device:target-key", true, at + 86_400_000);
    expect(yield* ingest(receiver, [withdrawal, grant])).toEqual([withdrawal]);
    expect(yield* Effect.flip(receiver.confirm(pairing.sessionId))).toMatchObject({
      code: "withdrawn",
    });
    expect((yield* receiver.record)?.confirmed).not.toContain(pairing.sessionId);
  }).pipe(withCompanyPolicy),
);

it.live("a withdrawal reaches a pairing that only later says which device it is", () =>
  Effect.gen(function* () {
    const owner = makeDpopKey();
    const phone = makeDpopKey();
    const receiver = yield* host("receiver", owner.thumbprint);
    const pairing = yield* receiver.pairDevice();
    yield* receiver.confirm(pairing.sessionId);
    const at = yield* now;
    const identity = `device:${phone.thumbprint}`;
    const grant = decisionFor(receiver, owner, identity, true, at);
    const withdrawal = decisionFor(receiver, owner, identity, false, at);
    expect(yield* ingest(receiver, [withdrawal])).toEqual([withdrawal]);
    expect((yield* receiver.record)?.confirmed).toContain(pairing.sessionId);

    yield* personDevicesHandler(
      { sessionId: pairing.sessionId, scopes },
      receiver.auth,
    )({
      action: "identify",
      proof: phone.sign({
        method: "POST",
        url: personDeviceIdentityUrl(receiver.id, pairing.sessionId),
        token: "unused",
        iat: Math.floor(at / 1000),
      }),
    }).pipe(Effect.provideContext(receiver.context));
    expect((yield* receiver.record)?.confirmed).not.toContain(pairing.sessionId);

    // The older grant, replayed by any route, brings nothing back.
    yield* receiver.apply(grant);
    expect(yield* ingest(receiver, [grant])).toEqual([]);
    expect(yield* Effect.flip(receiver.confirm(pairing.sessionId))).toMatchObject({
      code: "withdrawn",
    });
    expect((yield* receiver.record)?.confirmed).not.toContain(pairing.sessionId);
  }).pipe(withCompanyPolicy),
);

it("hands a decision store larger than the request limit to a peer in pages that fit it", () => {
  const gossip = makeOwnerGossip();
  // The largest record the schema takes, with characters that double when the envelope escapes them.
  const records = Array.from({ length: 300 }, (_, index): SignedOwnerConfirmation => ({
    payload: `${index}`.padEnd(2048, '"'),
    signature: "s".repeat(4096),
    signer: "device",
  }));
  gossip.refresh(records, []);
  const received: SignedOwnerConfirmation[] = [];
  let page = gossip.page();
  while (page.decisions.length > 0) {
    expect(JSON.stringify(JSON.stringify(page)).length).toBeLessThan(1024 * 1024);
    received.push(...page.decisions);
    page = gossip.page(page.cursor);
  }
  expect(received).toEqual(records);
});

it.live(
  "carries shell withdrawals in both directions over a one-way link after owner authorization",
  () =>
    Effect.gen(function* () {
      const owner = makeDpopKey();
      const a = yield* host("caller", owner.thumbprint);
      const b = yield* host("recipient", owner.thumbprint);
      const aOnB = yield* connect(a, b);
      const phoneOnA = yield* a.pairDevice("phone");
      const phoneOnB = yield* b.pairDevice("phone");
      const tabletOnA = yield* a.pairDevice("tablet");
      const tabletOnB = yield* b.pairDevice("tablet");
      yield* a.confirm(phoneOnA.sessionId);
      yield* b.confirm(phoneOnB.sessionId);
      yield* a.confirm(tabletOnA.sessionId);
      yield* b.confirm(tabletOnB.sessionId);
      const at = yield* now;
      yield* a.apply(decisionFor(a, owner, `shell:${yield* a.shellKey}`, true, at));
      yield* b.apply(decisionFor(b, owner, `shell:${yield* b.shellKey}`, true, at));
      yield* a.confirm(phoneOnA.sessionId, false);
      yield* b.confirm(tabletOnB.sessionId, false);
      yield* sync(a, [a, b]);
      expect((yield* b.record)?.confirmed).toContain(phoneOnB.sessionId);
      expect((yield* a.record)?.confirmed).toContain(tabletOnA.sessionId);
      yield* b.confirm(aOnB);
      yield* sync(a, [a, b]);
      expect((yield* b.record)?.confirmed).not.toContain(phoneOnB.sessionId);
      expect((yield* a.record)?.confirmed).not.toContain(tabletOnA.sessionId);
      const [withdrawal] =
        (yield* b.record)?.ownerDecisions?.filter(
          (record) => record.signer === "shell" && record.payload.includes("tablet"),
        ) ?? [];
      expect(withdrawal).toBeDefined();
      expect((yield* a.record)?.ownerDecisions).toContainEqual(withdrawal);
    }).pipe(withCompanyPolicy),
);

it.live("persists one signed withdrawal before ending a credential, including on retry", () =>
  Effect.gen(function* () {
    const owner = makeDpopKey();
    const target = yield* host("owner-host", owner.thumbprint);
    const device = yield* target.pairDevice("device-key");
    yield* target.confirm(device.sessionId);
    const revoke = applyDeviceRevocation(
      { kind: "device", fingerprint: deviceFingerprint(device.sessionId) },
      [device.sessionId],
    );
    let saved: SignedOwnerConfirmation | undefined;
    const auth = {
      ...target.auth,
      revokeClient: () =>
        Effect.gen(function* () {
          const [record] = (yield* target.record)?.ownerDecisions ?? [];
          expect(record?.signer).toBe("shell");
          saved = record;
          return yield* Effect.die("credential store interrupted");
        }),
    };
    const first = yield* revoke.pipe(
      Effect.provideContext(Context.add(target.context, EnvironmentAuth, auth)),
      Effect.exit,
    );
    expect(first._tag).toBe("Failure");
    expect(yield* revoke.pipe(Effect.provideContext(target.context))).toBe(1);
    expect((yield* target.record)?.ownerDecisions).toEqual([saved]);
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
        proveDeviceIdentity(pairing.sessionId, attestation).pipe(
          Effect.flatMap((identity) =>
            identity ? identity.adopt.pipe(Effect.as(true)) : Effect.succeed(false),
          ),
          Effect.provideContext(b.context),
        );
      expect(yield* bind(proof(a))).toBe(false);
      expect(yield* bind(proof(b))).toBe(true);
      expect(yield* bind(proof(b, makeDpopKey()))).toBe(false);
    }).pipe(withCompanyPolicy),
);

it.live("asks for proof of a pairing's key only where device confirmation is on", () =>
  Effect.gen(function* () {
    const sender = yield* host("sender");
    const receiver = yield* host("receiver");
    const unproven = yield* receiver.issueLink(sender.id);
    const pairing = yield* sender.signPairing(receiver.origin, receiver.id);
    // An older host names its key but signs no challenge.
    yield* receiver.bindLink(
      unproven.sessionId,
      pairing.redirectUri,
      `${receiver.origin}/mcp`,
      "a-challenge-nothing-signed",
      "not-a-proof",
    );
    const key = linkedOrchestratorDevices(unproven.sessionId).pipe(
      Effect.map(([device]) => device?.publicKey),
      Effect.provideContext(receiver.context),
    );
    expect(yield* key).toBe(yield* sender.shellKey);
    expect(yield* key.pipe(withCompanyPolicy)).toBeNull();
  }),
);
