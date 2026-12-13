// oxlint-disable effecttsgo/global-fetch-in-effect -- a real HTTP relay (the fake) behind a streaming forwarder.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import examplePlugins from "../../../../../docs/banneret/relay-v1/examples/capabilities-workspace-plugins.json" with { type: "json" };
import { readSavedOwnership, companySources } from "../sources/ownership.ts";
import type { FakeRelay, FakeRelayOptions } from "@t3tools/banneret-relay-fake";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  CAPABILITIES_PATH,
  type ChannelAction,
  type ApprovalRequestAction,
  type BanneretFeature,
  type BanneretFeedState,
  type BanneretFeedTodayRead,
  EnvironmentId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { signOutThroughRelay } from "../sources/tokens.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { Features } from "../Features.ts";
import requestExample from "../../../../../docs/banneret/relay-v1/examples/approval-request.json" with { type: "json" };
import { putRelayDesignation } from "./Designations.ts";
import * as Enrolment from "./Enrolment.ts";
import * as Facts from "./Facts.ts";
import * as RelayFeed from "./RelayFeed.ts";
import { focus, type Forwarder, withFake } from "./relayHarness.testkit.ts";

const ENVIRONMENT_ID = "env-feed-1";
// The fake ages its event log by this clock only; the 24-hour reset moves it forward.
const FIXED_EPOCH_MS = 1_795_687_200_000;

const feedLayer = (baseDir: string) =>
  RelayFeed.layerWith({ retryMs: 30, maxRetryMs: 200, idleMs: 5000, connectMs: 2000 }).pipe(
    Layer.provideMerge(
      Enrolment.layerWith({
        pollFloorMs: 20,
        healthIntervalMs: 150,
        maxBackoffMs: 100,
        counterSaveMs: 0,
      }),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        ServerSecretStore.layer,
        // Machine facts only; Facts.test.ts covers what the heartbeat reports.
        Facts.layerFromInputs({
          environmentId: ENVIRONMENT_ID,
          workspaces: Effect.succeed([]),
          projects: Effect.succeed([]),
          threads: () => Effect.succeed([]),
          providers: Effect.succeed([]),
          policyFingerprint: Effect.succeed(null),
        }),
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make(ENVIRONMENT_ID)),
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const makeBaseDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "banneret-feed-" }));
}).pipe(Effect.provide(NodeServices.layer));

/** One Hub over `baseDir`; providing it again over the same directory is a restart. */
const onHub =
  (baseDir: string, disabled: BanneretFeature | null = null) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provide(
      effect,
      feedLayer(baseDir).pipe(
        Layer.provide(
          Layer.succeed(Features, {
            set: () => Effect.void,
            watch: Stream.make({ choices: [] }),
            changes: Stream.never,
            enabled: (feature: BanneretFeature) => Effect.succeed(feature !== disabled),
            toolPolicy: () => Effect.undefined,
            memoryPolicy: () => Effect.undefined,
            hostAllows: () => Effect.succeed(false),
          }),
        ),
      ),
    );

const onFreshHub = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  disabled: BanneretFeature | null = null,
) => Effect.flatMap(makeBaseDir, (baseDir) => onHub(baseDir, disabled)(effect));

/** The fake behind the shared recording forwarder, with a movable event-log clock. */
const withFakeClock = <A, E, R>(
  body: (fake: FakeRelay, relay: Forwarder, clock: { offsetMs: number }) => Effect.Effect<A, E, R>,
) => {
  const clock = { offsetMs: 0 };
  return withFake((fake, relay) => body(fake, relay, clock), {
    eventClock: () => FIXED_EPOCH_MS + clock.offsetMs,
  });
};

/** The fake's test-only control surface. */
const control = (fake: FakeRelay, path: string, body: unknown) =>
  Effect.promise(async () => {
    const response = await fetch(`${fake.url}/conformance/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as Record<string, unknown>;
  });

const waitForState = (state: string, origin = focus.origin) =>
  Effect.gen(function* () {
    const enrolment = yield* Enrolment.BanneretEnrolment;
    for (;;) {
      const changed = yield* enrolment.nextChange;
      if ((yield* enrolment.status(origin)).state === state) return;
      yield* changed;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: 5000,
      orElse: () => Effect.die(new Error(`timed out waiting for ${state}`)),
    }),
  );

/** The feed of the relay under test (the one `withFake` started last). */
const focusedFeed = Effect.map(RelayFeed.BanneretRelayFeed, (service) => ({
  today: (since?: string) => service.today(focus.origin, since),
  needs: (cursor: string | undefined) => service.needs(focus.origin, cursor),
  feedPage: (cursor: string) => service.feedPage(focus.origin, cursor),
  graveyardPage: (cursor: string) => service.graveyardPage(focus.origin, cursor),
  task: (taskId: string) => service.task(focus.origin, taskId),
  events: Stream.suspend(() => service.events(focus.origin)),
}));

const feed = focusedFeed;

const join = (fake: FakeRelay, relay: Forwarder) =>
  Effect.gen(function* () {
    const enrolment = yield* Enrolment.BanneretEnrolment;
    const view = yield* enrolment.start({
      origin: relay.origin,
      label: "Ada laptop",
      kind: "laptop",
    });
    fake.approve(view.confirmCode!, { login: "ada-example", role: "founder" });
    yield* waitForState("configured", relay.origin);
    return (yield* enrolment.status(relay.origin)).machineId!;
  });

/** A client of one relay's feed: every event it receives, and a way to wait for one. */
const subscribeTo = Effect.fn("subscribeTo")(function* (origin: string) {
  const queue = yield* Queue.unbounded<BanneretFeedState>();
  const service = yield* RelayFeed.BanneretRelayFeed;
  yield* service.events(origin).pipe(
    Stream.runForEach((event) => Queue.offer(queue, event)),
    Effect.forkScoped,
  );
  const next = (predicate: (event: BanneretFeedState) => boolean, label: string) =>
    Effect.gen(function* () {
      for (;;) {
        const event = yield* Queue.take(queue);
        if (predicate(event)) return event;
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: 5000,
        orElse: () => Effect.die(new Error(`timed out waiting for ${label}`)),
      }),
    );
  return { next };
});
const subscribe = Effect.suspend(() => subscribeTo(focus.origin));

const isLive = (event: BanneretFeedState) => event.live;
const isDown = (event: BanneretFeedState) => event.joined && !event.live;

const eventsRequests = (relay: Forwarder) =>
  relay.requests.filter((request) => request.url === "/relay/v1/events");

it.effect(
  "only verified people can read or decide drafts on a Hub without local recipe runs",
  () => {
    const calls: ChannelAction[] = [];
    const draft = {
      id: "draft-elsewhere",
      state: "draft",
      answer: { text: "Private recipe draft" },
    };
    const answered = { id: "answered", state: "answered", answer: { text: "Shared answer" } };
    const moves: ChannelAction[] = [
      { kind: "ownerAsks", state: "draft" },
      { kind: "officeAsks", state: "draft" },
      { kind: "askConfirm", id: draft.id, confirm: { post: true } },
      { kind: "askConfirm", id: draft.id, confirm: { post: true, text: "Edited" } },
      { kind: "askConfirm", id: draft.id, confirm: { post: false } },
      { kind: "answer", id: draft.id, answer: { text: "A direct answer" } },
    ];
    return Effect.gen(function* () {
      const m = BANNERET_RELAY_FEED_WS_METHODS.chat;
      const origin = "https://relay.example.test";
      const agent = RelayFeed.sessionRpcHandlers(Effect.succeed(false))[m];
      const person = RelayFeed.sessionRpcHandlers(Effect.succeed(true))[m];
      for (const action of moves) {
        expect(yield* agent({ relayOrigin: origin, action })).toMatchObject({
          ok: false,
          code: "person_required",
        });
      }
      expect(calls).toEqual([]);

      for (const action of [
        { kind: "reviewAsks" },
        { kind: "ownerAsks", state: "waiting_owner" },
        { kind: "officeAsks", state: "open" },
      ] as const) {
        expect(yield* agent({ relayOrigin: origin, action })).toEqual({
          ok: true,
          value: { items: [answered], nextCursor: "next" },
        });
      }

      expect(yield* person({ relayOrigin: origin, action: moves[0]! })).toMatchObject({
        ok: true,
        value: { items: [draft, { answer: draft.answer }, answered] },
      });
      for (const action of moves.slice(1, 5)) {
        expect(yield* person({ relayOrigin: origin, action })).toMatchObject({ ok: true });
      }
      expect(
        yield* person({
          relayOrigin: origin,
          action: { kind: "answer", id: draft.id, answer: { text: "Bypass", asHandle: "recipe" } },
        }),
      ).toMatchObject({ ok: false, code: "invalid" });
      expect(calls).toHaveLength(8);
    }).pipe(
      Effect.provide(
        Layer.mock(RelayFeed.BanneretRelayFeed)({
          chat: (_origin, action) =>
            Effect.sync(() => {
              calls.push(action);
              return {
                ok: true,
                value: { items: [draft, { answer: draft.answer }, answered], nextCursor: "next" },
              };
            }),
        }),
      ),
    );
  },
);

it.effect("only verified people can change thread chat settings", () => {
  const calls: ChannelAction[] = [];
  return Effect.gen(function* () {
    const method = BANNERET_RELAY_FEED_WS_METHODS.chat;
    const agent = RelayFeed.sessionRpcHandlers(Effect.succeed(false))[method];
    const person = RelayFeed.sessionRpcHandlers(Effect.succeed(true))[method];
    const relayOrigin = "https://relay.example.test";
    const read = { kind: "threadChat", thread: "main" } as const;
    const update = { ...read, settings: { name: "chief", wake: "everyone" } } as const;

    expect(yield* agent({ relayOrigin, action: update })).toMatchObject({
      ok: false,
      code: "person_required",
    });
    expect(calls).toEqual([]);
    expect(yield* agent({ relayOrigin, action: read })).toMatchObject({ ok: true });
    expect(yield* person({ relayOrigin, action: update })).toMatchObject({ ok: true });
    expect(calls).toEqual([read, update]);
  }).pipe(
    Effect.provide(
      Layer.mock(RelayFeed.BanneretRelayFeed)({
        chat: (_origin, action) =>
          Effect.sync(() => {
            calls.push(action);
            return { ok: true, value: null };
          }),
      }),
    ),
  );
});

describe("BanneretRelayFeed", () => {
  it.live("retains verified role and pool availability on a tampered refresh", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          const client = yield* subscribe;
          yield* join(fake, relay);
          const before = yield* client.next(
            (event) => event.live && event.sectionsKnown,
            "capabilities",
          );
          expect(before.sections).toContain("roles");
          expect(before.sections).not.toContain("pool");

          relay.rewrite = (request, body) => {
            if (request.url !== CAPABILITIES_PATH || !request.headers.authorization) return body;
            const caps = JSON.parse(body);
            return JSON.stringify({
              ...caps,
              pool: { sandboxes: { required: "on" } },
              sections: [{ id: "pool", kind: "pool", version: 1, flags: [] }],
            });
          };
          const enrolment = yield* Enrolment.BanneretEnrolment;
          fake.bumpCapabilities();
          yield* Effect.gen(function* () {
            for (;;) {
              const changed = yield* enrolment.nextChange;
              if ((yield* enrolment.status(relay.origin)).health === "invalid_capabilities") return;
              yield* changed;
            }
          }).pipe(Effect.timeout("5 seconds"));

          const feed = yield* RelayFeed.BanneretRelayFeed;
          const state = yield* feed.events(relay.origin).pipe(Stream.runHead);
          expect(state).toMatchObject({ _tag: "Some", value: { sections: before.sections } });
          expect(state).not.toHaveProperty("value.pool");
        }),
      ),
    ),
  );

  it.live("keeps a verified pool requirement through a restart whose first refresh fails", () =>
    withFake((fake, relay) =>
      Effect.gen(function* () {
        const baseDir = yield* makeBaseDir;
        relay.rewriteSignedCapabilities = (body) =>
          JSON.stringify({ ...JSON.parse(body), pool: { sandboxes: { required: "on" } } });
        yield* Effect.gen(function* () {
          const client = yield* subscribe;
          yield* join(fake, relay);
          yield* client.next((event) => event.pool !== undefined, "verified pool rule");
        }).pipe(onHub(baseDir));

        const refused = yield* Deferred.make<void>();
        relay.intercept = (request) => {
          if (request.url !== CAPABILITIES_PATH || !request.headers.authorization) return;
          Deferred.doneUnsafe(refused, Effect.void);
          return {
            status: 503,
            body: JSON.stringify({
              error: { code: "unavailable", message: "No.", retryable: true },
            }),
          };
        };
        yield* Effect.gen(function* () {
          const client = yield* subscribe;
          yield* client.next((event) => event.joined, "joined after restart");
          yield* Deferred.await(refused);
          const state = yield* (yield* feed).events.pipe(Stream.runHead);
          expect(state).toMatchObject({
            _tag: "Some",
            value: { pool: { sandboxes: { required: "on" } } },
          });
        }).pipe(onHub(baseDir));
      }),
    ),
  );

  it.live("keeps the first approval receipt and handles stale or refused decisions", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const feed = yield* RelayFeed.BanneretRelayFeed;
            const client = yield* subscribe;
            yield* join(fake, relay);
            const live = yield* client.next(
              (event) => event.live && event.approvalRequests === true,
              "approval requests",
            );
            yield* control(fake, "/capabilities/bump", {});
            yield* client.next(
              (event) => event.revision > live.revision,
              "refresh approval reads after capabilities change",
            );
            const { decision, ...original } = requestExample;
            const path = "/relay/v1/approval-requests/" + original.id;
            const decide = {
              kind: "decide",
              id: original.id,
              decision: {
                outcome: "approved",
                fingerprint: original.fingerprint,
              },
            } as const;
            const run = (action: ApprovalRequestAction) =>
              feed.approvalRequests(relay.origin, action);
            let mode: "waiting" | "stale" | "denied" = "waiting";
            let recorded = false;
            const reply = (status: number, body: unknown) => ({
              status,
              body: JSON.stringify(body),
            });
            relay.intercept = (request) => {
              if (request.url === path)
                return reply(200, {
                  ...original,
                  canDecide: mode === "waiting" && !recorded,
                  ...(recorded && { decision }),
                });
              if (request.url === "/relay/v1/repositories?limit=100")
                return reply(200, {
                  items: [{ projectKey: original.projectKey, name: "tools/desktop" }],
                  nextCursor: null,
                });
              if (request.url !== path + "/decide") return undefined;
              expect(request.method).toBe("POST");
              expect(request.headers["x-banneret-signature"]).toBeTruthy();
              if (mode === "stale") return reply(409, { error: { code: "approval_head_changed" } });
              if (mode === "denied")
                return reply(403, { error: { code: "role_permission_missing" } });
              if (recorded)
                return reply(409, {
                  error: {
                    code: "approval_already_decided",
                    details: {
                      decider: decision.decider,
                      outcome: decision.outcome,
                    },
                  },
                });
              expect(JSON.parse(request.body)).toEqual(decide.decision);
              recorded = true;
              return reply(200, { ...original, decision });
            };
            expect(yield* run({ kind: "read", id: original.id })).toMatchObject({
              kind: "request",
              value: { repository: "tools/desktop", request: { canDecide: true } },
            });
            expect(yield* run(decide)).toMatchObject({
              kind: "request",
              value: { request: { decision } },
            });
            expect(
              yield* run({ ...decide, decision: { ...decide.decision, outcome: "declined" } }),
            ).toEqual({
              kind: "alreadyDecided",
              decider: decision.decider,
              outcome: "approved",
            });
            mode = "stale";
            expect(yield* run(decide)).toEqual({ kind: "headChanged" });
            mode = "denied";
            expect(yield* run(decide)).toEqual({ kind: "readOnly" });
          }),
        ),
      { approvalRequests: { enabled: true } },
    ),
  );

  it.live("offers personas only while the relay advertises them", () =>
    Effect.forEach([true, false], (advertised) =>
      withFake(
        (fake, relay) =>
          onFreshHub(
            Effect.gen(function* () {
              const feed = yield* RelayFeed.BanneretRelayFeed;
              const client = yield* subscribe;
              yield* join(fake, relay);
              const state = yield* client.next(
                (event) => event.live && event.sectionsKnown,
                "relay live",
              );
              const catalog = yield* feed.personas(relay.origin, { kind: "catalog" });
              if (advertised) {
                // The founder template holds no persona permission, so the screens are view-only.
                expect(state.personas).toEqual({ dutyTimeoutSeconds: 60, permissions: [] });
                expect(catalog).toEqual({ kind: "catalog", items: [] });
              } else {
                expect(state.personas).toBeUndefined();
                expect(catalog).toEqual({ kind: "off" });
                expect(relay.requests.some(({ url }) => url.includes("/personas"))).toBe(false);
              }
            }),
          ),
        advertised ? { personas: {} } : {},
      ),
    ),
  );

  it.live("skips approval requests when the relay flag or a workspace switch is off", () =>
    Effect.forEach([null, "asks", "reviewRequests", "providerIntegrations"] as const, (disabled) =>
      withFake(
        (fake, relay) =>
          onFreshHub(
            Effect.gen(function* () {
              const feed = yield* RelayFeed.BanneretRelayFeed;
              const client = yield* subscribe;
              yield* join(fake, relay);
              const state = yield* client.next(isLive, "relay live");
              expect(state.approvalRequests).toBeUndefined();
              const id = requestExample.id;
              const run = (action: ApprovalRequestAction) =>
                feed.approvalRequests(relay.origin, action);
              expect(yield* run({ kind: "read", id })).toEqual({ kind: "off" });
              expect(yield* run({ kind: "list", taskId: requestExample.taskId })).toEqual({
                kind: "off",
              });
              expect(
                yield* run({
                  kind: "decide",
                  id,
                  decision: { outcome: "approved", fingerprint: id },
                }),
              ).toEqual({ kind: "off" });
              expect(
                relay.requests.some((request) => request.url.includes("/approval-requests")),
              ).toBe(false);
            }),
            disabled,
          ),
        { approvalRequests: { enabled: disabled !== null } },
      ),
    ),
  );

  it.live("recovers channel messages written while the event stream is disconnected", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const feed = yield* RelayFeed.BanneretRelayFeed;
            const client = yield* subscribe;
            yield* join(fake, relay);
            yield* client.next(isLive, "chat live");
            expect(yield* feed.chat(relay.origin, { kind: "join", id: "c_general" })).toMatchObject(
              { ok: true },
            );
            relay.intercept = (r) => (r.url === "/relay/v1/events" ? { status: 503 } : undefined);
            yield* Effect.promise(() => relay.close());
            yield* client.next(isDown, "chat down");
            yield* Effect.promise(() => relay.reopen());
            for (const text of ["First missed post", "Second missed post"]) {
              expect(
                yield* feed.chat(relay.origin, {
                  kind: "post",
                  id: "c_general",
                  text,
                  key: text.replaceAll(" ", "-"),
                }),
              ).toMatchObject({ ok: true });
            }
            const recovered: string[] = [];
            relay.rewrite = (req, body) => {
              if (req.url.startsWith("/relay/v1/chat/changes?"))
                for (const change of JSON.parse(body).items) {
                  if (change.kind === "message.created") recovered.push(change.message.text);
                }
              return body;
            };
            relay.intercept = undefined;
            yield* client.next(isLive, "chat reconnected");
            expect(recovered).toEqual(["First missed post", "Second missed post"]);
            expect(
              yield* feed.chat(relay.origin, { kind: "messages", id: "c_general" }),
            ).toMatchObject({
              ok: true,
              value: { items: [{ text: "Second missed post" }, { text: "First missed post" }] },
            });
          }),
        ),
      { chat: true },
    ),
  );

  it.live("pins through the relay and passes on the channels it says to suggest", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const feed = yield* RelayFeed.BanneretRelayFeed;
            const client = yield* subscribe;
            yield* join(fake, relay);
            const state = yield* client.next(
              (event) => event.chatFlags?.includes("pins") === true,
              "pins offered",
            );
            expect(state.chatPinSuggestions).toEqual(["general"]);
            const list = () => feed.chat(relay.origin, { kind: "list" });
            expect(yield* feed.chat(relay.origin, { kind: "pin", id: "c_general" })).toMatchObject({
              ok: true,
            });
            expect(yield* list()).toMatchObject({
              value: { items: [{ id: "c_general", me: { pin: 1 } }] },
            });
            expect(
              yield* feed.chat(relay.origin, { kind: "unpin", id: "c_general" }),
            ).toMatchObject({ ok: true });
            expect(JSON.stringify(yield* list())).not.toContain('"pin"');
          }),
        ),
      { chat: { pinSuggestions: ["general"] } },
    ),
  );

  it.live.each([
    ["https://example.test/report", "https://example.test/report"],
    ["", ""],
    ["http://example.test/report", ""],
  ])("passes on the relay's feedback address %j as %j", ([url, shown]) =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const client = yield* subscribe;
            yield* join(fake, relay);
            const state = yield* client.next((event) => event.sectionsKnown, "capabilities");
            expect(state.feedbackUrl).toBe(shown);
          }),
        ),
      { feedback: { url: url! } },
    ),
  );

  it.live("keeps a board whose channel this person cannot find, with no name", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const client = yield* subscribe;
            yield* join(fake, relay);
            const state = yield* client.next(
              (event) => event.boardChannels?.platform !== undefined,
              "board channels",
            );
            // `launch` is not made yet, which reads like a private channel. `general` is public.
            expect(state.boardChannels).toEqual({ platform: null, ops: "general" });
          }),
        ),
      {
        chat: {
          boards: [
            { board: "platform", channel: "launch" },
            { board: "ops", channel: "general" },
          ],
        },
      },
    ),
  );

  it.live("makes no relay call while the environment has not joined, nor after Leave", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          const client = yield* subscribe;
          const first = yield* client.next(() => true, "snapshot");
          expect(first).toMatchObject({ joined: false, live: false });
          expect(yield* (yield* feed).today()).toEqual({
            joined: false,
            value: null,
            fetchedAt: null,
          });
          expect((yield* (yield* feed).needs(undefined)).joined).toBe(false);
          expect(relay.requests).toEqual([]);

          yield* join(fake, relay);
          yield* client.next(isLive, "live");
          const enrolment = yield* Enrolment.BanneretEnrolment;
          yield* enrolment.leave(focus.origin, "revoke");
          yield* client.next((event) => !event.joined, "not joined after leave");
          relay.requests.length = 0;
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- proving silence needs a window; no event marks "no request was sent".
          yield* Effect.sleep(500);
          expect(relay.requests).toEqual([]);
          expect((yield* (yield* feed).today()).joined).toBe(false);
          expect(relay.requests).toEqual([]);
        }),
      ),
    ),
  );

  it.live("proxies Today and pages Needs you in the relay's order", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          const machineId = yield* join(fake, relay);
          yield* control(fake, "/needs", { machineId, count: 2, kind: "mention" });
          yield* control(fake, "/needs", { machineId, count: 1, kind: "zz_new_kind" });
          yield* control(fake, "/needs", { machineId, count: 55, kind: "thread_question" });

          const today = yield* (yield* feed).today();
          expect(today.joined).toBe(true);
          expect(today.value?.needsYou.items).toHaveLength(20);
          expect(today.value?.needsYou.nextCursor).not.toBeNull();
          expect(today.value?.needsYou.items[0]).toMatchObject({
            kind: "thread_question",
            deepLink: {
              environmentId: ENVIRONMENT_ID,
              threadId: "th_seeded",
              machineLabel: "Ada laptop",
            },
          });
          expect(today.value?.shipped.notMeasured[0]).toMatchObject({ reason: "not_configured" });

          const first = yield* (yield* feed).needs(undefined);
          expect(first.value?.items).toHaveLength(50);
          expect(first.value?.nextCursor).toEqual(expect.any(String));
          const second = yield* (yield* feed).needs(first.value!.nextCursor!);
          const kinds = [...first.value!.items, ...second.value!.items].map((item) => item.kind);
          expect(kinds).toEqual([
            ...Array.from({ length: 55 }, () => "thread_question"),
            "mention",
            "mention",
            "zz_new_kind",
          ]);
          expect(second.value?.nextCursor).toBeNull();
          // The token never reaches a reply.
          expect(JSON.stringify([today, first, second])).not.toMatch(/Bearer|token/i);
        }),
      ),
    ),
  );

  it.live("forwards the device cutoff only as a since query", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          yield* join(fake, relay);
          const service = yield* feed;
          yield* service.today();
          yield* service.today("2026-11-26T10:00:00Z");
          const todayTargets = relay.requests
            .map((request) => request.url)
            .filter((url) => url.startsWith("/relay/v1/today"));
          expect(todayTargets).toEqual([
            "/relay/v1/today",
            "/relay/v1/today?since=2026-11-26T10%3A00%3A00Z",
          ]);
        }),
      ),
    ),
  );

  it.live(
    "delivers relay events to a client, resumes with Last-Event-ID and refetches on reset",
    () =>
      withFakeClock((fake, relay, clock) =>
        onFreshHub(
          Effect.gen(function* () {
            const client = yield* subscribe;
            const machineId = yield* join(fake, relay);
            const live = yield* client.next(isLive, "live");
            expect(live).toMatchObject({
              joined: true,
              sections: expect.arrayContaining(["today", "needs"]),
            });

            yield* control(fake, "/needs", { machineId, count: 2, kind: "thread_question" });
            const changed = yield* client.next(
              (event) => event.revision > live.revision,
              "needs.changed",
            );
            expect(changed.needsCount).toBe(2);

            // The stream drops; an event lands while it is down and is replayed on resume.
            yield* Effect.promise(() => relay.close());
            yield* client.next(isDown, "down");
            yield* control(fake, "/needs", { machineId, count: 1, kind: "mention" });
            yield* Effect.promise(() => relay.reopen());
            yield* client.next(isLive, "live again");
            const resumed = eventsRequests(relay).at(-1)!;
            expect(resumed.headers["last-event-id"]).toEqual(expect.stringMatching(/^[0-9]+$/));
            const replayed = yield* client.next(
              (event) => event.needsCount === 3,
              "replayed needs.changed",
            );
            expect(replayed.revision).toBeGreaterThan(changed.revision);

            // Events the relay no longer holds: it sends reset, and the feed rereads capabilities.
            yield* Effect.promise(() => relay.close());
            yield* client.next(isDown, "down again");
            yield* control(fake, "/needs", { machineId, count: 1 });
            clock.offsetMs = 25 * 60 * 60 * 1000;
            relay.requests.length = 0;
            yield* Effect.promise(() => relay.reopen());
            // A snapshot can clear the count while the reset's capability reread is pending.
            yield* client.next(
              (event) =>
                event.live &&
                event.needsCount === null &&
                event.revision > replayed.revision &&
                relay.requests.some((request) => request.url === "/relay/v1/capabilities"),
              "state after reset and capability reread",
            );
            // A capabilities change: the feed rereads them and sends the new state.
            relay.requests.length = 0;
            yield* control(fake, "/capabilities/bump", {});
            yield* client.next(
              (event) =>
                event.sectionsKnown &&
                relay.requests.some((request) => request.url === "/relay/v1/capabilities"),
              "state after capabilities.changed",
            );
          }),
        ),
      ),
  );

  it.live("reports a timeout when the relay accepts the Today request without replying", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          yield* join(fake, relay);
          const service = yield* feed;
          const response = Promise.withResolvers<{ status: number }>();
          relay.intercept = (request) =>
            request.url === "/relay/v1/today" ? response.promise : undefined;
          const failed = yield* service
            .today()
            .pipe(Effect.ensuring(Effect.sync(() => response.resolve({ status: 503 }))));
          expect(failed.problem?.message).toBe("Example Company did not reply in time.");
          expect(failed.problem?.retryAt).toBeUndefined();
        }),
      ),
    ),
  );

  it.live("reports HTTP 429 and carries the retry deadline through the feed", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          yield* join(fake, relay);
          const service = yield* feed;
          const client = yield* subscribe;
          yield* client.next(isLive, "live relay feed");
          relay.intercept = (request) =>
            request.url === "/relay/v1/today" || request.url === "/relay/v1/snapshot/head"
              ? { status: 429, headers: { "Retry-After": "7" } }
              : undefined;
          const failed = yield* service.today();
          expect(failed.problem?.message).toBe(
            "Example Company is limiting requests. Try again shortly.",
          );
          expect(failed.problem?.retryAt).toBe(
            DateTime.toEpochMillis(DateTime.makeUnsafe(failed.problem!.since)) + 7000,
          );
          const relayFeed = yield* RelayFeed.BanneretRelayFeed;
          const retry = yield* relayFeed.retrySnapshot(relay.origin);
          expect(retry.refreshed).toBe(false);
          const state = yield* client.next(
            (event) => event.snapshotRetryAt === retry.retryAt && retry.retryAt !== undefined,
            "snapshot retry deadline",
          );
          expect(state.snapshotRetryAt).toBe(retry.retryAt);
          expect(retry.retryAt).toBeGreaterThanOrEqual(failed.problem!.retryAt!);
        }),
      ),
    ),
  );

  it.live("shows why the relay refused one item, or says it is not allowed", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          yield* join(fake, relay);
          const service = yield* feed;
          const refused = (error: Record<string, string>) => {
            relay.intercept = (request) =>
              request.url === "/relay/v1/tasks/task-1"
                ? { status: 403, body: JSON.stringify({ error }) }
                : undefined;
            return Effect.map(service.task("task-1"), (read) => read.problem?.message);
          };
          expect(
            yield* refused({ code: "forbidden", message: "This task is in another project." }),
          ).toBe("This task is in another project. Relay account: ada-example.");
          expect(yield* refused({ code: "forbidden" })).toBe(
            "Example Company does not allow this.",
          );
        }),
      ),
    ),
  );

  it.live("fetches the head on explicit Retry in a Today-only workspace", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          relay.rewriteSignedCapabilities = (body) =>
            JSON.stringify({
              ...JSON.parse(body),
              sections: [{ id: "today", kind: "today", version: 1, flags: [] }],
            });
          const client = yield* subscribe;
          yield* join(fake, relay);
          const ready = yield* client.next(isLive, "live Today-only feed");
          expect(ready.sections).toEqual(["today"]);
          const headRequests = () =>
            relay.requests.filter(({ url }) => url === "/relay/v1/snapshot/head");
          expect(headRequests()).toHaveLength(0);
          const relayFeed = yield* RelayFeed.BanneretRelayFeed;
          expect(yield* relayFeed.retrySnapshot(relay.origin)).toEqual({ refreshed: true });
          expect(headRequests()).toHaveLength(1);
          expect(headRequests()[0]?.headers["if-none-match"]).toBeUndefined();
        }),
      ),
    ),
  );

  it.live("keeps the last good answer, with its age, while the relay is away", () =>
    withFake((fake, relay) =>
      onFreshHub(
        Effect.gen(function* () {
          const machineId = yield* join(fake, relay);
          yield* control(fake, "/needs", { machineId, count: 3 });
          const service = yield* feed;
          const good = yield* service.today();
          const goodNeeds = yield* service.needs(undefined);
          yield* Effect.promise(() => relay.close());
          const away = yield* service.today();
          expect(away.value).toEqual(good.value);
          expect(away.fetchedAt).toBe(good.fetchedAt);
          expect(away.problem?.message).toBe("Cannot reach Example Company.");
          const awayNeeds = yield* service.needs(undefined);
          expect(awayNeeds.value).toEqual(goodNeeds.value);
          expect(awayNeeds.problem).toBeDefined();
        }),
      ),
    ),
  );
});

describe("reshapeToday health", () => {
  const generatedAt = "2026-11-26T10:00:00Z";
  const reshape = (body: object) =>
    RelayFeed.reshapeToday({ generatedAt, ...body }, () => undefined)?.health;
  it("keeps the first 100 alarms from the relay", () => {
    const alarms = Array.from({ length: 101 }, (_, i) => ({
      id: String(i),
      sourceId: "monitor",
      severity: "info",
      title: "Notice",
      firedAt: generatedAt,
    }));
    expect(reshape({ health: { alarms } })?.alarms).toEqual(alarms.slice(0, 100));
  });

  it("retains check provenance and only active alarms", () => {
    const item = {
      id: "ping",
      source: "service",
      kind: "custom_metric",
      label: "Queue",
      state: "warning",
      observedAt: generatedAt,
    };
    const alarm = {
      id: "full",
      sourceId: "monitor",
      severity: "critical",
      title: "Queue full",
      firedAt: generatedAt,
    };
    expect(reshape({})).toBeUndefined();
    expect(
      reshape({
        health: {
          state: "ok",
          items: [item, { ...item, source: null }],
          alarms: [alarm, { ...alarm, resolvedAt: generatedAt }],
          notMeasured: [],
        },
      }),
    ).toEqual({ state: "ok", items: [item], alarms: [alarm], notMeasured: [] });
  });
});

describe("reshapeToday data gaps", () => {
  const reshape = (body: Record<string, unknown>) =>
    RelayFeed.reshapeToday({ generatedAt: "2026-11-26T10:00:00Z", ...body }, () => undefined);

  it("keeps a working row's since, and the stuck cutoff only when it is a whole number above zero", () => {
    const person = { id: "p_1", login: "ada-example" };
    const since = "2026-11-26T09:51:00Z";
    expect(
      reshape({ working: { state: "ok", items: [{ person, state: "working", since }] } })?.working
        .items,
    ).toEqual([{ person: { login: "ada-example" }, state: "working", since }]);
    const fold = (foldAfterSeconds: unknown) =>
      reshape({ stuck: { state: "ok", items: [], foldAfterSeconds } })?.stuck;
    expect(fold(604800)).toMatchObject({ foldAfterSeconds: 604800 });
    expect(fold(31_536_001)).toMatchObject({ foldAfterSeconds: 31_536_000 });
    for (const bad of [0, -5, 1.5, "7d", null])
      expect(fold(bad)).not.toHaveProperty("foldAfterSeconds");
  });

  it("keeps a source's name on its alarms and not-measured lines, cut at 80 characters", () => {
    const alarm = {
      id: "queue",
      sourceId: "alerts",
      sourceLabel: "Build alerts",
      severity: "info",
      title: "Queue",
      firedAt: "2026-11-26T10:00:00Z",
    };
    const line = {
      source: "uptime",
      kind: "http_check",
      label: "Uptime probe",
      reason: "unreachable",
      since: "2026-11-26T10:00:00Z",
    };
    const health = reshape({
      health: { state: "ok", items: [], alarms: [alarm], notMeasured: [line] },
    })?.health;
    expect(health?.alarms).toEqual([alarm]);
    expect(health?.notMeasured).toEqual([line]);
    const long = "x".repeat(81);
    const cut = reshape({
      health: {
        state: "ok",
        items: [],
        alarms: [{ ...alarm, sourceLabel: long }],
        notMeasured: [{ ...line, label: long }],
      },
    })?.health;
    expect(cut?.alarms[0]?.sourceLabel).toBe("x".repeat(80));
    expect(cut?.notMeasured[0]?.label).toBe("x".repeat(80));
  });
});

describe("reshapeToday stuck subject", () => {
  const today = (item: unknown) =>
    RelayFeed.reshapeToday(
      { generatedAt: "2026-11-26T10:00:00Z", stuck: { state: "ok", items: [item] } },
      () => undefined,
    )?.stuck.items;
  const base = { rules: ["dev_red"], since: "2026-11-26T08:00:00Z" };
  const subject = {
    repo: "example-org/example-app",
    run: { name: "ci / test", url: "https://github.com/example-org/example-app/actions/runs/9" },
  };

  it("keeps a subject, with or without its run", () => {
    expect(today({ ...base, subject })).toEqual([{ ...base, subject }]);
    expect(today({ ...base, subject: { repo: "example-org/example-app" } })).toEqual([
      { ...base, subject: { repo: "example-org/example-app" } },
    ]);
  });

  it("keeps a job-only subject, with or without its url", () => {
    const job = { name: "nightly-backup", url: "https://jobs.example.com/nightly-backup" };
    expect(today({ ...base, subject: { job } })).toEqual([{ ...base, subject: { job } }]);
    expect(today({ ...base, subject: { job: { name: "nightly-backup" } } })).toEqual([
      { ...base, subject: { job: { name: "nightly-backup" } } },
    ]);
  });

  it("drops a subject without a repo or job, and a subject next to a task", () => {
    expect(today({ ...base, subject: { run: subject.run } })).toEqual([base]);
    const task = { id: "t_1", title: "Profile blocks" };
    expect(today({ ...base, task, subject })).toEqual([
      { ...base, task: { id: "t_1", title: "Profile blocks" } },
    ]);
  });
});

describe("reshapeToday shipped", () => {
  const shipped = (item: unknown) =>
    RelayFeed.reshapeToday(
      { generatedAt: "2026-11-26T10:00:00Z", shipped: { state: "ok", items: [item] } },
      () => undefined,
    )?.shipped.items;
  const pr = {
    number: 41,
    url: "https://github.com/example-org/example-app/pull/41",
    repo: "example-org/example-app",
  };
  const ref = {
    tracker: "github",
    host: "github.com",
    scope: "example-org/example-app",
    key: "37",
    url: "https://github.com/example-org/example-app/issues/37",
  };
  const base = {
    task: { id: "t_1", title: "Guild roster page" },
    summary: "Guild roster page merged.",
    mergedAt: "2026-11-26T07:00:00Z",
    live: "live",
  };
  const kept = {
    task: { id: "t_1", title: "Guild roster page" },
    summary: base.summary,
    mergedAt: base.mergedAt,
    live: base.live,
  };

  it("keeps the item's own pull request and the task's ref", () => {
    expect(shipped({ ...base, pr, ref })).toEqual([{ ...kept, pr, ref }]);
    expect(shipped({ ...base, pr })).toEqual([{ ...kept, pr }]);
  });

  it("drops an item without a whole pull request, and a ref missing its url", () => {
    expect(shipped(base)).toEqual([]);
    expect(shipped({ ...base, pr: { number: 41, url: pr.url } })).toEqual([]);
    expect(shipped({ ...base, pr, ref: { ...ref, url: undefined } })).toEqual([{ ...kept, pr }]);
  });

  it.live(
    "provisions the same reviewed source IDs independently across connections, restart and removal",
    () => {
      const options = (name: string): FakeRelayOptions => ({
        ...(examplePlugins as FakeRelayOptions),
        healthSources: [{ id: "ci-watch", kind: "check" }],
        sources: (examplePlugins as FakeRelayOptions).sources!.map((s) =>
          s.id === "library" ? { ...s, url: "https://" + name + ".example.test/mcp" } : s,
        ),
      });
      return withFake(
        (a, first) =>
          withFake(
            (b, second) =>
              Effect.gen(function* () {
                const base = yield* makeBaseDir;
                const check = Effect.fn("Test.catalog")(function* (relay: Forwarder, name: string) {
                  const client = yield* subscribeTo(relay.origin);
                  const live = yield* client.next(
                    (event) =>
                      isLive(event) && event.workspacePlugins?.length === 4 && !event.pluginsStale,
                    name + " catalog",
                  );
                  expect(live.workspacePlugins).toHaveLength(4);
                  const saved = yield* readSavedOwnership(relay.origin);
                  expect(
                    saved &&
                      companySources(saved)
                        .map((s) => s.url)
                        .toSorted(),
                  ).toEqual(
                    [
                      "https://" + name + ".example.test/mcp",
                      "https://mcp.example.test/jira",
                    ].toSorted(),
                  );
                  return client;
                });
                yield* onHub(base)(
                  Effect.gen(function* () {
                    yield* join(a, first);
                    yield* check(first, "first");
                    yield* join(b, second);
                    yield* check(second, "second");
                  }),
                );
                yield* onHub(base)(
                  Effect.gen(function* () {
                    const client = yield* check(first, "first");
                    yield* check(second, "second");
                    a.setOwnership({
                      owners: {
                        ...options("first").owners!,
                        tasks: { owner: "banneret", leases: "banneret" },
                      },
                      sources: [],
                      workspacePlugins: [],
                    });
                    yield* client.next(
                      (event) => event.workspacePlugins?.length === 0 && !event.pluginsStale,
                      "withdrawn by heartbeat",
                    );
                    expect(companySources((yield* readSavedOwnership(first.origin))!)).toHaveLength(
                      0,
                    );
                    expect(
                      companySources((yield* readSavedOwnership(second.origin))!),
                    ).toHaveLength(2);
                  }),
                );
              }),
            options("second"),
          ),
        options("first"),
      );
    },
  );

  it.live("follows each joined relay on its own: two companies' data never mix", () =>
    withFake((fakeA, relayA) =>
      withFake((fakeB, relayB) =>
        onFreshHub(
          Effect.gen(function* () {
            const unknown = yield* subscribeTo(relayB.origin);
            yield* unknown.next((event) => !event.joined, "not joined before the join");
            const machineA = yield* join(fakeA, relayA);
            const machineB = yield* join(fakeB, relayB);
            yield* control(fakeA, "/needs", { machineId: machineA, count: 2, kind: "mention" });
            yield* control(fakeB, "/needs", {
              machineId: machineB,
              count: 3,
              kind: "thread_question",
            });
            const clientA = yield* subscribeTo(relayA.origin);
            yield* clientA.next(isLive, "A live");
            // A subscription opened before its relay was joined follows it once joined.
            yield* unknown.next(isLive, "B live");

            const service = yield* RelayFeed.BanneretRelayFeed;
            const kindsOf = (read: { readonly value: BanneretFeedTodayRead["value"] }) =>
              read.value?.needsYou.items.map((item) => item.kind);
            expect(kindsOf(yield* service.today(relayA.origin))).toEqual(["mention", "mention"]);
            expect(kindsOf(yield* service.today(relayB.origin))).toEqual([
              "thread_question",
              "thread_question",
              "thread_question",
            ]);
            relayA.requests.length = 0;
            yield* service.needs(relayB.origin, undefined);
            expect(
              relayA.requests.some((request) => request.url.startsWith("/relay/v1/needs")),
            ).toBe(false);

            // Leaving one company stops only its feed.
            const enrolment = yield* Enrolment.BanneretEnrolment;
            yield* enrolment.leave(relayA.origin, "revoke");
            yield* clientA.next((event) => !event.joined, "A not joined after leave");
            expect((yield* service.today(relayA.origin)).joined).toBe(false);
            expect((yield* service.today(relayB.origin)).joined).toBe(true);
            // A relay this machine never tried answers as not joined.
            expect((yield* service.today("https://unknown.example")).joined).toBe(false);
          }),
        ),
      ),
    ),
  );

  it.live("asks for a source token as a signed machine, and rereads capabilities on a 404", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            yield* join(fake, relay);
            yield* (yield* subscribe).next(isLive, "live");
            const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
            const { body } = yield* device.signedSourceToken("issued", "POST");
            const { token } = body as { token: string };
            expect(fake.introspectSource("issued", token)).toMatchObject({ active: true });
            expect((yield* device.signedSourceToken("issued", "DELETE")).status).toBe(204);
            expect(fake.introspectSource("issued", token)).toEqual({ active: false });

            const reread = yield* Deferred.make<void>();
            relay.intercept = (request) => {
              if (request.url === CAPABILITIES_PATH) Deferred.doneUnsafe(reread, Effect.void);
              return undefined;
            };
            const unknown = yield* device.signedSourceToken("unknown", "POST").pipe(Effect.flip);
            expect(unknown.code).toBe("not_found");
            // The fake's capabilities did not change, so only the 404 can cause this read.
            yield* Deferred.await(reread).pipe(Effect.timeout("5 seconds"));
          }),
        ),
      {
        sources: [
          {
            id: "issued",
            title: "Example server",
            url: "https://mcp.example.test/issued",
            provides: ["search"],
            auth: { kind: "bearer_per_person", issuer: "relay" },
          },
        ],
      },
    ),
  );

  it.live("sends a sign-out the relay missed after a later heartbeat, once Retry-After ends", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            yield* join(fake, relay);
            yield* (yield* subscribe).next(isLive, "live");
            const device = (yield* (yield* Enrolment.BanneretEnrolment).relay(relay.origin))!;
            const { body } = yield* device.signedSourceToken("issued", "POST");
            const { token } = body as { token: string };
            const deletes = () => relay.requests.filter((request) => request.method === "DELETE");

            relay.intercept = (request) =>
              request.method === "DELETE"
                ? {
                    status: 429,
                    headers: { "retry-after": "1" },
                    body: JSON.stringify({
                      error: { code: "rate_limited", message: "Wait.", retryable: true },
                    }),
                  }
                : undefined;
            yield* signOutThroughRelay(relay.origin, {
              id: "issued",
              url: "https://mcp.example.test/issued",
              auth: "bearer_per_person",
              issuer: "relay",
            });
            expect(fake.introspectSource("issued", token)).toMatchObject({ active: true });

            relay.intercept = undefined;
            yield* Effect.promise(() =>
              expect
                .poll(() => fake.introspectSource("issued", token).active, { timeout: 8000 })
                .toBe(false),
            );
            // Heartbeats run every 150 ms here: only one retry means the wait was kept.
            expect(deletes()).toHaveLength(2);
          }),
        ),
      {
        owners: {
          tasks: { owner: "banneret", leases: "banneret" },
          skills: { owner: "banneret" },
          memory: { owner: "banneret" },
          search: { owner: "external", source: "issued" },
          chat: { owner: "off" },
          health: { owner: "off" },
          changes: { owner: "banneret" },
          identity: { owner: "banneret" },
          repoAccess: { owner: "banneret" },
        },
        sources: [
          {
            id: "issued",
            title: "Example server",
            url: "https://mcp.example.test/issued",
            provides: ["search"],
            auth: { kind: "bearer_per_person", issuer: "relay" },
          },
        ],
      },
    ),
  );
});

describe("Team person panel", () => {
  /** Registers `thread-main` as the joined person's chat agent and main orchestrator. */
  const nameOrchestrator = (machineId: string) =>
    Effect.gen(function* () {
      const enrolment = yield* Enrolment.BanneretEnrolment;
      const relay = (yield* enrolment.relay(focus.origin))!;
      yield* relay.signedChat("PUT", "handles/h_main", {
        threadRef: "thread-main",
        provider: "claude",
        machineId,
        wake: "everyone",
      });
      yield* putRelayDesignation(relay, "main", null, "thread-main");
      return (yield* enrolment.status(focus.origin)).me!.id;
    });
  const ready = Effect.gen(function* () {
    const client = yield* subscribe;
    yield* client.next((event) => event.live && event.sectionsKnown, "capabilities");
  });

  it.live("wakes a main orchestrator through a direct message when the relay offers it", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const machineId = yield* join(fake, relay);
            yield* ready;
            const personId = yield* nameOrchestrator(machineId);
            const service = yield* RelayFeed.BanneretRelayFeed;

            expect(
              yield* service.teamPerson(focus.origin, { kind: "read", personId }),
            ).toMatchObject({ kind: "controls", canWake: true });
            expect(
              yield* service.teamPerson(focus.origin, { kind: "wake", personId, key: "wake_1" }),
            ).toEqual({ kind: "sent" });
            expect(relay.requests.map((request) => request.url)).toContain(
              "/relay/v1/chat/messages",
            );
          }),
        ),
      { chat: true, teamFeatures: ["wake", "usage"] },
    ),
  );

  it.live("offers Wake on a relay that advertises direct messages but no agent_dms flag", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const machineId = yield* join(fake, relay);
            yield* ready;
            const personId = yield* nameOrchestrator(machineId);
            const service = yield* RelayFeed.BanneretRelayFeed;

            expect(
              yield* service.teamPerson(focus.origin, { kind: "read", personId }),
            ).toMatchObject({ kind: "controls", canWake: true });
            expect(
              yield* service.teamPerson(focus.origin, { kind: "wake", personId, key: "wake_1" }),
            ).toEqual({ kind: "sent" });
          }),
        ),
      { chat: true, teamFeatures: ["wake", "usage"], agentDMFlags: false },
    ),
  );

  it.live("offers nothing and asks nothing on a relay without the flags", () =>
    withFake(
      (fake, relay) =>
        onFreshHub(
          Effect.gen(function* () {
            const machineId = yield* join(fake, relay);
            yield* ready;
            const personId = yield* nameOrchestrator(machineId);
            const service = yield* RelayFeed.BanneretRelayFeed;

            expect(yield* service.teamPerson(focus.origin, { kind: "read", personId })).toEqual({
              kind: "controls",
              canWake: false,
            });
            expect(
              yield* service.teamPerson(focus.origin, { kind: "wake", personId, key: "wake_1" }),
            ).toMatchObject({ kind: "refused", code: "wake_unavailable" });
            expect(
              relay.requests.filter((request) => request.url?.startsWith("/relay/v1/team/people/")),
            ).toEqual([]);
          }),
        ),
      { chat: true },
    ),
  );
});
