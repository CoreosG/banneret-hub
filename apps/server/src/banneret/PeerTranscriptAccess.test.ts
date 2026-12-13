import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import {
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
  ThreadId,
  TurnItemId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpRouter } from "effect/http";
import { TestClock } from "effect/testing";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as PeerThreadRelay from "../peer/PeerThreadRelay.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { seededGrant, testAuthority } from "./grantAuthority.testkit.ts";
import { PeerSenderKeys } from "./peerSenderIdentity.ts";
import * as LinkThreadHttp from "./peerTranscriptHttp.ts";
import { installPeerTranscriptViewer } from "./peerTranscriptViewer.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { updatePersonDevices } from "./personDeviceStore.ts";
import { ServerConfig } from "../config.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  crossWorkspaceGrants: true,
  deviceConfirmation: true,
}));

const box = descriptorOf("remote-box", "Box", { linkThreadStream: true });
const laptop = descriptorOf("local-laptop", "Laptop");
const target = ThreadId.make("target-thread");
const sender = ThreadId.make("granted-sender");
const privateTarget = ThreadId.make("recipe-setup-private");
const credential = Buffer.alloc(32, 7).toString("base64url");
const claim = { "t3-sender-thread": `${laptop.environmentId}/${sender}/Plan` };
const proof = { ...claim, "x-api-key": credential };
const input = { environmentId: box.environmentId, threadId: target };
const itemId = TurnItemId.make("fixture-item");

const fixture = Effect.fnUntraced(function* (access: "full-access" | "read-only" = "full-access") {
  const owner = yield* Ref.make<string | undefined>(undefined);
  const served = yield* Ref.make(0);
  const disableNextRead = yield* Ref.make(0);
  const incoming: Array<{ sessionId: string; threadId: ThreadId; digest: string }> = [];
  const transcript = (threadId: ThreadId) =>
    Ref.get(owner).pipe(
      Effect.map((sessionId) => ({
        ...liveThreadShell(threadId, { activeRunId: null }),
        ...(sessionId === undefined ? {} : { linkOrigin: { sessionId, label: "Laptop" } }),
      })),
    );
  const threads = Layer.mock(ThreadManagementService)({
    getThreadShell: (threadId) =>
      threadId === target || threadId === privateTarget
        ? transcript(threadId)
        : Effect.succeed(null),
    ensureLegacyTranscript: () => Effect.void,
    getThreadSnapshotWindow: () =>
      transcript(target).pipe(
        Effect.tap(() => Ref.update(served, (count) => count + 1)),
        Effect.map(
          (shell) => ({ snapshotSequence: 7, projection: idleThreadProjection(shell) }) as never,
        ),
      ),
    streamStoredEventsFrom: () => Stream.never,
    getThreadHistoryPage: (_threadId, cursor) =>
      Ref.update(served, (count) => count + 1).pipe(
        Effect.as({ snapshotSequence: 7, items: [], hasMoreHistory: false, nextCursor: cursor }),
      ),
    getTurnItem: () => Ref.update(served, (count) => count + 1).pipe(Effect.as({ item: null })),
  });
  const storage = yield* Layer.build(Layer.merge(Sqlite.layerMemory, testAuthority));
  const grants = yield* crossWorkspaceGrants.pipe(Effect.provideContext(storage));
  yield* grants.ready;
  const peer = yield* servePeer(
    box,
    Layer.empty,
    LinkThreadHttp.layer.pipe(
      Layer.provide(
        HttpRouter.middleware<{ provides: ServerSettingsService }>()(
          Effect.map(
            ServerSettingsService,
            (settings) => (handler) =>
              Effect.flatMap(
                Ref.getAndUpdate(disableNextRead, (left) => Math.max(0, left - 1)),
                (left) =>
                  Effect.provideService(
                    handler,
                    ServerSettingsService,
                    left > 0
                      ? {
                          ...settings,
                          managedPolicy: {
                            organization: "Test",
                            lockedSettings: [],
                            limits: { linkedEnvironments: false },
                          },
                        }
                      : settings,
                  ),
              ),
          ),
          { global: true },
        ),
      ),
    ),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeedContext(storage),
        threads,
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
      ),
    ),
    Effect.provideService(PeerSenderKeys, { incoming, outgoing: [] }),
  );
  const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
  const links = Context.get(linking, PeerLinks);
  yield* linkTo(links, peer, access);
  const { sessionId } = (yield* peer.linkedSessions)[0]!;
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)),
  ).pipe(Effect.map((value) => Buffer.from(value).toString("base64url")));
  incoming.push({ sessionId, threadId: sender, digest });
  const { token } = yield* links.resolve(box.environmentId);
  // The person confirmed the linked machine on the box; `unconfirm` takes that back.
  const setConfirmed = (confirmed: ReadonlyArray<string>) =>
    updatePersonDevices((state) =>
      Effect.succeed({ next: { ...state, confirmed }, value: undefined }),
    ).pipe(Effect.provideService(ServerConfig, peer.config));
  yield* setConfirmed([sessionId]);

  const unconfirm = setConfirmed([]);

  return { peer, linking, token, sessionId, grants, owner, served, disableNextRead, unconfirm };
});

const paths = [
  PEER_LINK_THREAD_STREAM_ROUTE,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
];
const codes = (
  url: string,
  token: string,
  headers: Readonly<Record<string, string>>,
  thread = target,
  routes: ReadonlyArray<string> = paths,
) =>
  Effect.forEach(routes, (route) =>
    Effect.scoped(
      Effect.flatMap(HttpClient.HttpClient, (client) =>
        HttpClient.withScope(client)
          .get(
            `${url}${route}?${new URLSearchParams({ thread, cursor: "cursor", item: itemId })}`,
            {
              headers: { authorization: `Bearer ${token}`, ...headers },
            },
          )
          .pipe(
            Effect.flatMap((response) =>
              response.status === 404
                ? response.json.pipe(
                    Effect.tap((body) =>
                      Effect.sync(() => expect(body).toEqual({ error: "thread_not_found" })),
                    ),
                    Effect.as(response.status),
                  )
                : Effect.succeed(response.status),
            ),
          ),
      ),
    ),
  );

it.live.each([
  { access: "full-access", status: 200 },
  { access: "read-only", status: 404 },
] as const)("checks $access transcript reach without a workspace policy", ({ access, status }) =>
  Effect.gen(function* () {
    const { peer, token, sessionId, grants, owner } = yield* fixture(access);
    const routes = [PEER_LINK_THREAD_HISTORY_ROUTE, PEER_LINK_THREAD_ITEM_ROUTE];
    expect(yield* grants.hasLink(sessionId, sender)).toBe(false);
    expect(yield* codes(peer.url, token, {}, target, routes)).toEqual([status, status]);
    expect(yield* codes(peer.url, token, {}, privateTarget, routes)).toEqual([404, 404]);
    yield* Ref.set(owner, sessionId);
    expect(yield* codes(peer.url, token, {}, target, routes)).toEqual([200, 200]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer)),
  ),
);

it.effect(
  "uses the same 404 for an unknown thread, no grant, a forged sender, and a revoked grant on all transcript routes",
  () =>
    Effect.gen(function* () {
      const { peer, token, sessionId, grants, owner, served, disableNextRead } = yield* fixture();
      const denied = [404, 404, 404];
      expect(yield* codes(peer.url, "invalid", {})).toEqual([401, 401, 401]);
      expect(yield* codes(peer.url, token, {})).toEqual(denied);
      // A retry inside the route would see links enabled again.
      yield* Ref.set(disableNextRead, 1);
      expect(yield* codes(peer.url, token, proof)).toEqual([403, 404, 404]);
      expect(yield* codes(peer.url, token, proof)).toEqual(denied);
      expect(yield* codes(peer.url, token, proof, ThreadId.make("missing"))).toEqual(denied);
      yield* grants.grant(sender, sessionId, seededGrant(sender, sessionId));
      expect(yield* codes(peer.url, token, claim)).toEqual(denied);
      expect(yield* codes(peer.url, token, { ...proof, "x-api-key": "invalid" })).toEqual(denied);
      expect(yield* Ref.get(served)).toBe(0);
      expect(yield* codes(peer.url, token, proof)).toEqual([200, 200, 200]);
      yield* grants.revoke({ id: "transcript-revoke", threadId: sender, linkId: sessionId });
      expect(yield* codes(peer.url, token, proof)).toEqual(denied);
      yield* Ref.set(owner, sessionId);
      expect(yield* codes(peer.url, token, {})).toEqual([200, 200, 200]);
      yield* Ref.set(disableNextRead, 3);
      expect(yield* codes(peer.url, token, {})).toEqual([403, 403, 403]);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer)),
      withCompanyPolicy,
    ),
);

it.effect("serves a linked machine nobody confirmed no company transcript", () =>
  Effect.gen(function* () {
    const { peer, token, sessionId, owner, served, unconfirm } = yield* fixture();
    yield* Ref.set(owner, sessionId);
    yield* unconfirm;
    expect(yield* codes(peer.url, token, {})).toEqual([403, 403, 403]);
    expect(yield* Ref.get(served)).toBe(0);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer)),
    withCompanyPolicy,
  ),
);

it.effect("a Read only link can read transcripts only for threads it started", () =>
  Effect.gen(function* () {
    const { peer, token, sessionId, grants, owner, served } = yield* fixture("read-only");
    yield* grants.grant(sender, sessionId, seededGrant(sender, sessionId));
    yield* Ref.set(owner, "other-pairing");
    expect(yield* codes(peer.url, token, proof)).toEqual([404, 404, 404]);
    expect(yield* Ref.get(served)).toBe(0);
    yield* Ref.set(owner, sessionId);
    expect(yield* codes(peer.url, token, {})).toEqual([200, 200, 200]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer)),
  ),
);

it.effect("authorizes the target on mixed-case and percent-encoded peer paths", () =>
  Effect.gen(function* () {
    const { peer, token, sessionId, grants, owner, served } = yield* fixture();
    const mixedCase = paths.map((path) => path.replace("/thread/", "/ThReAd/"));
    const encoded = paths.map((path) => path.replace("/thread/", "/%74%68read/"));
    for (const routes of [mixedCase, encoded]) {
      expect(yield* codes(peer.url, token, proof, target, routes)).toEqual([404, 404, 404]);
    }
    expect(yield* Ref.get(served)).toBe(0);
    yield* grants.grant(sender, sessionId, seededGrant(sender, sessionId));
    for (const routes of [mixedCase, encoded]) {
      expect(yield* codes(peer.url, token, proof, target, routes)).toEqual([200, 200, 200]);
    }
    yield* Ref.set(owner, sessionId);
    const duplicateSlashes = paths.map((path) => path.replaceAll("/", "//"));
    expect(yield* codes(peer.url, token, proof, target, duplicateSlashes)).toEqual([200, 200, 200]);
    expect(yield* codes(peer.url, token, proof, privateTarget, duplicateSlashes)).toEqual([
      404, 404, 404,
    ]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer)),
    withCompanyPolicy,
  ),
);

it.effect.each(["grant revoked", "re-paired as Read only"] as const)(
  "ends an open, idle transcript stream when %s",
  (change) =>
    Effect.gen(function* () {
      const { peer, linking, token, sessionId, grants, owner } = yield* fixture();
      yield* Ref.set(owner, "other-pairing");
      yield* grants.grant(sender, sessionId, seededGrant(sender, sessionId));
      const firstItem = yield* Deferred.make<void>();
      const response = yield* HttpClient.get(
        `${peer.url}${PEER_LINK_THREAD_STREAM_ROUTE}?${new URLSearchParams({ thread: target })}`,
        { headers: { authorization: `Bearer ${token}`, ...proof } },
      );
      expect(response.status).toBe(200);
      const reader = yield* response.stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.filter((line) => line.startsWith("data: ")),
        Stream.tap(() => Deferred.succeed(firstItem, undefined)),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(firstItem);
      expect(reader.pollUnsafe()).toBeUndefined();
      if (change === "grant revoked") {
        yield* grants.revoke({ id: "transcript-revoke", threadId: sender, linkId: sessionId });
      } else {
        const links = Context.get(linking, PeerLinks);
        yield* linkTo(links, peer, "read-only");
        const sessions = yield* peer.linkedSessions;
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.sessionId).not.toBe(sessionId);
        const replacement = yield* links.resolve(box.environmentId);
        expect(replacement.link.access).toBe("read-only");
        expect(yield* codes(peer.url, replacement.token, {})).toEqual([404, 404, 404]);
      }
      yield* TestClock.adjust("30 seconds");
      const items = yield* Fiber.join(reader);
      expect(items).toHaveLength(1);
      expect(items[0]).toContain(target);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer)),
      withCompanyPolicy,
    ),
);

it.effect("only the verified viewer relays its configured sending identity", () =>
  Effect.gen(function* () {
    const { linking, sessionId, grants } = yield* fixture();
    yield* grants.grant(sender, sessionId, seededGrant(sender, sessionId));
    const relay = Context.get(
      yield* Layer.build(
        PeerThreadRelay.layer.pipe(
          Layer.provide(Layer.succeedContext(linking)),
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
      PeerThreadRelay.PeerThreadRelay,
    );
    const handlers = {
      [WS_METHODS.peerLinksSubscribeThread]: relay.subscribe,
      [WS_METHODS.peerLinksThreadHistoryPage]: relay.historyPage,
      [WS_METHODS.peerLinksThreadItem]: relay.item,
    };
    const person = yield* Ref.make(true);
    yield* installPeerTranscriptViewer(handlers, Ref.get(person), (environmentId, caller) =>
      environmentId === box.environmentId && caller.threadId === sender
        ? { "x-api-key": credential }
        : {},
    ).pipe(
      Effect.provideContext(linking),
      Effect.provideService(ServerEnvironment, {
        getEnvironmentId: Effect.succeed(laptop.environmentId),
        getDescriptor: Effect.succeed(laptop),
      }),
      Effect.provide(
        Layer.mock(ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed(id === sender ? liveThreadShell(id) : null),
        }),
      ),
      Effect.provideService(PeerSenderKeys, {
        incoming: [],
        outgoing: [{ environmentId: box.environmentId, threadId: sender, credential }],
      }),
    );
    expect(
      Option.getOrUndefined(
        yield* handlers[WS_METHODS.peerLinksSubscribeThread](input).pipe(Stream.runHead),
      ),
    ).toMatchObject({ kind: "snapshot", projection: { thread: { id: target } } });
    expect(
      yield* handlers[WS_METHODS.peerLinksThreadHistoryPage]({ ...input, cursor: "cursor" }),
    ).toMatchObject({ nextCursor: "cursor" });
    expect(yield* handlers[WS_METHODS.peerLinksThreadItem]({ ...input, itemId })).toEqual({
      item: null,
    });
    yield* Ref.set(person, false);
    expect(
      yield* handlers[WS_METHODS.peerLinksThreadItem]({ ...input, itemId }).pipe(Effect.flip),
    ).toMatchObject({ reason: "thread_not_found" });
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest), withCompanyPolicy),
);
