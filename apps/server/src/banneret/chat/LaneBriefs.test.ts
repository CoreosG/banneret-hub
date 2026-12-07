import { expect, it } from "@effect/vitest";
import type { ChannelAction } from "@t3tools/contracts";
import { BANNERET_LANE_WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { BanneretEnrolment, type RelayEnrolment } from "../relay/Enrolment.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import { channelAction } from "../relay/ChatSync.ts";
import {
  guardLaneChat,
  laneBriefRpcHandlers,
  makeLaneBriefs,
  type LaneAccess,
} from "./LaneBriefs.ts";

const origin = "https://relay.example.test";
const enrolled = Layer.succeed(BanneretEnrolment, {
  ...BanneretEnrolment.defaultValue(),
  relay: (o: string) =>
    Effect.succeed(
      o === origin
        ? ({ origin, secretScanner: Effect.succeed(builtInSecrets) } as unknown as RelayEnrolment)
        : undefined,
    ),
});
const layer = Layer.mergeAll(SqlitePersistence.layerMemory, enrolled);
/** A relay that offers the lane, and one agent (h1) that works on this machine in its workspace. */
const access = (overrides: Partial<LaneAccess> = {}): LaneAccess => ({
  offered: () => Effect.succeed(true),
  localAgent: (_origin, handle) => Effect.succeed(handle === "h1"),
  ...overrides,
});

it.effect(
  "keeps a brief under its relay, conversation and agent, and removes it when emptied",
  () =>
    Effect.gen(function* () {
      const briefs = yield* makeLaneBriefs;
      yield* briefs.set(origin, "c1", "h1", "Review export-api only.");
      yield* briefs.set(origin, "c2", "h1", "Other channel.");
      yield* briefs.set("https://other.example.test", "c1", "h1", "Other relay.");
      expect(yield* briefs.get(origin, "c1", "h1")).toBe("Review export-api only.");
      expect(yield* briefs.get(origin, "c1", "h2")).toBeUndefined();
      expect((yield* briefs.list(origin)).map((b) => b.conversationId).toSorted()).toEqual([
        "c1",
        "c2",
      ]);
      yield* briefs.set(origin, "c1", "h1", "");
      expect(yield* briefs.get(origin, "c1", "h1")).toBeUndefined();
      expect(yield* briefs.get("https://other.example.test", "c1", "h1")).toBe("Other relay.");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("sets a brief only for a person, and never with a secret in it", () =>
  Effect.gen(function* () {
    const asPerson = yield* laneBriefRpcHandlers(Effect.succeed(true), access());
    const asAgent = yield* laneBriefRpcHandlers(Effect.succeed(false), access());
    const input = { relayOrigin: origin, conversationId: "c1", handleId: "h1", brief: "Be brief." };
    yield* asPerson[BANNERET_LANE_WS_METHODS.setBrief](input);
    expect(yield* asPerson[BANNERET_LANE_WS_METHODS.briefs]({ relayOrigin: origin })).toEqual([
      { conversationId: "c1", handleId: "h1", brief: "Be brief." },
    ]);
    // An agent session reads and writes nothing.
    expect((yield* Effect.flip(asAgent[BANNERET_LANE_WS_METHODS.setBrief](input))).code).toBe(
      "not_person",
    );
    expect(
      (yield* Effect.flip(asAgent[BANNERET_LANE_WS_METHODS.briefs]({ relayOrigin: origin }))).code,
    ).toBe("not_person");
    const secret = yield* Effect.flip(
      asPerson[BANNERET_LANE_WS_METHODS.setBrief]({
        ...input,
        brief: "use ghp_" + "a".repeat(36) + " for pushes",
      }),
    );
    expect(secret.code).toBe("secret");
    expect(
      (yield* Effect.flip(
        asPerson[BANNERET_LANE_WS_METHODS.setBrief]({ ...input, relayOrigin: "https://x.test" }),
      )).code,
    ).toBe("not_enrolled");
    expect(yield* asPerson[BANNERET_LANE_WS_METHODS.briefs]({ relayOrigin: origin })).toHaveLength(
      1,
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("lets only a person subscribe an agent, and passes every other chat call through", () =>
  Effect.gen(function* () {
    const calls: ChannelAction["kind"][] = [];
    const chat = (input: { relayOrigin: string; action: ChannelAction }) => {
      calls.push(input.action.kind);
      return Effect.succeed({ ok: true as const, value: null });
    };
    const subscribe = {
      relayOrigin: origin,
      action: {
        kind: "subscribeLane",
        id: "c1",
        agent: "h1",
        lane: { agentLane: true, description: "Reviews." },
      },
    } as const;
    const post = {
      relayOrigin: origin,
      action: { kind: "post", id: "c1", text: "hi", key: "k" },
    } as const;
    expect(yield* guardLaneChat(Effect.succeed(false), access(), chat)(subscribe)).toMatchObject({
      ok: false,
      code: "not_person",
      definitive: true,
    });
    expect(calls).toEqual([]);
    yield* guardLaneChat(Effect.succeed(false), access(), chat)(post);
    yield* guardLaneChat(Effect.succeed(true), access(), chat)(subscribe);
    expect(calls).toEqual(["post", "subscribeLane"]);
  }),
);

it.effect(
  "blocks generic answers to local and remote drafts, and checks the person before any draft lookup",
  () =>
    Effect.gen(function* () {
      const forwarded: string[] = [];
      const read: string[] = [];
      const chat = ({ action }: { relayOrigin: string; action: ChannelAction }) => {
        forwarded.push(action.kind);
        return Effect.succeed({ ok: true as const, value: null });
      };
      const ports = access({
        controlsAskDraft: (_origin, id) => Effect.succeed(id === "local"),
        relayAskDraft: (_origin, id) =>
          Effect.suspend(() => {
            read.push(id);
            return id === "unavailable"
              ? Effect.fail(
                  new RelayCallError({
                    status: 0,
                    code: "network",
                    message: "Relay unavailable",
                    retryable: true,
                  }),
                )
              : Effect.succeed(id === "remote");
          }),
      });
      const answer = (id: string) =>
        ({
          relayOrigin: origin,
          action: { kind: "answer", id, answer: { text: "Attempt" } },
        }) as const;
      const person = guardLaneChat(Effect.succeed(true), ports, chat);
      const agent = guardLaneChat(Effect.succeed(false), ports, chat);
      const confirmations = [
        { post: true },
        { post: true, text: "Edited" },
        { post: false },
      ] as const;
      for (const confirm of confirmations) {
        const remote = {
          relayOrigin: origin,
          action: { kind: "askConfirm", id: "remote", confirm },
        } as const;
        expect(yield* agent(remote)).toMatchObject({ ok: false, code: "person_required" });
      }
      expect(yield* agent(answer("remote"))).toMatchObject({ ok: false, code: "person_required" });
      expect(read).toEqual([]);

      expect(yield* person(answer("local"))).toMatchObject({ ok: false, code: "recipe_draft" });
      expect(read).toEqual([]);
      expect(yield* person(answer("remote"))).toMatchObject({ ok: false, code: "recipe_draft" });
      expect(
        yield* person({
          relayOrigin: origin,
          action: { kind: "askConfirm", id: "remote", confirm: { post: true } },
        }),
      ).toMatchObject({ ok: false, code: "recipe_draft" });
      expect(yield* person(answer("unavailable"))).toMatchObject({
        ok: false,
        code: "ask_check_unavailable",
      });
      expect(forwarded).toEqual([]);
      yield* person(answer("regular"));
      expect(forwarded).toEqual(["answer"]);
    }),
);

it.effect("subscribes only an agent of this machine that works in the channel's workspace", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const chat = (input: { relayOrigin: string; action: ChannelAction }) => {
      calls.push(input.action.kind);
      return Effect.succeed({ ok: true as const, value: null });
    };
    const on = (agent: string, relayOrigin = origin) =>
      ({
        relayOrigin,
        action: {
          kind: "subscribeLane",
          id: "c1",
          agent,
          lane: { agentLane: true, description: "Reviews." },
        },
      }) as const;
    const guard = guardLaneChat(Effect.succeed(true), access(), chat);
    // Another machine's agent (or one that moved to another workspace) is refused.
    expect(yield* guard(on("h-elsewhere"))).toMatchObject({
      ok: false,
      code: "not_local",
      definitive: true,
    });
    const moved = guardLaneChat(
      Effect.succeed(true),
      access({ localAgent: () => Effect.succeed(false) }),
      chat,
    );
    expect(yield* moved(on("h1"))).toMatchObject({ ok: false, code: "not_local" });
    expect(calls).toEqual([]);
    // The agent that is here is subscribed; taking a subscription off needs no local agent.
    yield* guard(on("h1"));
    yield* guard({
      relayOrigin: origin,
      action: { kind: "subscribeLane", id: "c1", agent: "h-elsewhere", lane: { agentLane: false } },
    });
    expect(calls).toEqual(["subscribeLane", "subscribeLane"]);
  }),
);

it.effect("keeps no brief and lists none when the relay does not offer the lane", () =>
  Effect.gen(function* () {
    const off = yield* laneBriefRpcHandlers(
      Effect.succeed(true),
      access({ offered: () => Effect.succeed(false) }),
    );
    const input = { relayOrigin: origin, conversationId: "c1", handleId: "h1", brief: "Be brief." };
    expect((yield* Effect.flip(off[BANNERET_LANE_WS_METHODS.setBrief](input))).code).toBe(
      "lane_unavailable",
    );
    expect(
      (yield* Effect.flip(off[BANNERET_LANE_WS_METHODS.briefs]({ relayOrigin: origin }))).code,
    ).toBe("lane_unavailable");
    expect(yield* (yield* makeLaneBriefs).list(origin)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a brief only for an agent of this machine, and always lets one be cleared", () =>
  Effect.gen(function* () {
    const person = yield* laneBriefRpcHandlers(Effect.succeed(true), access());
    const input = { relayOrigin: origin, conversationId: "c1", handleId: "h1", brief: "Be brief." };
    const elsewhere = { ...input, handleId: "h-elsewhere" };
    expect((yield* Effect.flip(person[BANNERET_LANE_WS_METHODS.setBrief](elsewhere))).code).toBe(
      "not_local",
    );
    yield* person[BANNERET_LANE_WS_METHODS.setBrief](input);
    // Clearing (a rollback, an unsubscribe) never needs the agent to be here.
    yield* person[BANNERET_LANE_WS_METHODS.setBrief]({ ...elsewhere, brief: "" });
    expect(yield* person[BANNERET_LANE_WS_METHODS.briefs]({ relayOrigin: origin })).toHaveLength(1);
  }).pipe(Effect.provide(layer)),
);

it.effect("sends lane calls only to a relay that offers the lane", () =>
  Effect.gen(function* () {
    const sent: string[] = [];
    const call = ((method: string, path: string) => {
      sent.push(method + " " + path);
      return Effect.succeed({ status: 200, body: {} });
    }) as unknown as RelayEnrolment["signedChat"];
    const laneCalls: ChannelAction[] = [
      { kind: "messages", id: "c1", lane: "agents" },
      { kind: "laneView", id: "c1", view: "combined" },
      { kind: "post", id: "c1", text: "x", key: "k", lane: "agents" },
      {
        kind: "subscribeLane",
        id: "c1",
        agent: "h1",
        lane: { agentLane: true, description: "Reviews." },
      },
    ];
    for (const action of laneCalls)
      expect(yield* channelAction(call, action, { chatFlags: ["channels"] })).toMatchObject({
        ok: false,
        code: "lane_unavailable",
      });
    expect(sent).toEqual([]);
    for (const action of laneCalls)
      expect(yield* channelAction(call, action, { chatFlags: ["agent_lane"] })).toMatchObject({
        ok: true,
      });
    expect(sent).toEqual([
      "GET conversations/c1/messages?limit=100&lane=agents",
      "PUT conversations/c1/settings",
      "POST messages",
      "PUT conversations/c1/members/h1",
    ]);
    // A plain read needs no flag.
    expect(
      yield* channelAction(call, { kind: "messages", id: "c1" }, { chatFlags: [] }),
    ).toMatchObject({ ok: true });
  }),
);
