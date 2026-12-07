/// <reference types="vite-plus/client" />

import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId, WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { installSensitiveWsDispatch } from "./chat/recipeSetupWs.ts";
import { guardPeerDispatch } from "./peerSensitiveDispatch.ts";
import { registerSensitiveCards, type SensitiveCard } from "./sensitiveCards.ts";
import { approvalMatches, dispatchKind, knownDispatch, payloadHash } from "./sensitiveActions.ts";
import type { PeerMcpClient } from "../peer/PeerMcpClient.ts";

const toolkitModules = import.meta.glob<Record<string, unknown>>("../mcp/toolkits/*/tools.ts");

it("classifies every WS RPC and MCP toolkit registration", async () => {
  const toolkits: Array<Record<string, unknown>> = [];
  for (const load of Object.values(toolkitModules)) toolkits.push(await load());
  expect([...WsRpcGroup.requests.keys()].filter((name) => !knownDispatch("ws", name))).toEqual([]);
  const names = new Set([
    "tool_call",
    ...toolkits.flatMap((module) =>
      Object.values(module).flatMap((toolkit) =>
        typeof toolkit === "object" && toolkit !== null && "tools" in toolkit
          ? Object.keys(toolkit.tools as object)
          : [],
      ),
    ),
  ]);
  expect([...names].filter((name) => !knownDispatch("mcp", name))).toEqual([]);
  expect(dispatchKind("ws", "new.write", {})).toBe("sensitive");
  expect(dispatchKind("mcp", "new_write", {})).toBe("sensitive");
});

const dispatchWs = (name: string, args: unknown, confirmed: boolean) => {
  const handlers = { [name]: (_input: unknown) => Effect.succeed("dispatched") };
  installSensitiveWsDispatch(handlers, Effect.succeed(confirmed));
  return handlers[name]!(args);
};

it.effect("an unconfirmed operate session cannot publish a company channel post", () =>
  Effect.gen(function* () {
    const post = {
      action: { kind: "post", text: "hello" },
      relayOrigin: "https://relay.example.test",
    };
    expect(yield* Effect.flip(dispatchWs("banneretRelay.chat", post, false))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    expect(yield* dispatchWs("banneretRelay.chat", post, true)).toBe("dispatched");
    expect(yield* dispatchWs("banneretRelay.chat", { action: { kind: "messages" } }, false)).toBe(
      "dispatched",
    );
  }),
);

it.effect("a provider settings write and a source sign-out require a confirmed person", () =>
  Effect.gen(function* () {
    for (const [name, args] of [
      ["server.updateSettings", { patch: {}, providerInstanceMutation: { type: "update" } }],
      ["plugins.signIn", { action: { kind: "sign_out", sourceId: "source" } }],
    ] as const) {
      expect(yield* Effect.flip(dispatchWs(name, args, false))).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
      expect(yield* dispatchWs(name, args, true)).toBe("dispatched");
    }
  }),
);

it.effect("a project root change is sensitive on both RPC and agent dispatch", () =>
  Effect.gen(function* () {
    const update = { type: "project.update", projectId: "designated", workspaceRoot: "/new/repo" };
    expect(yield* Effect.flip(dispatchWs("projects.mutate", update, false))).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
    });
    expect(dispatchKind("mcp", "t3_project_update", update)).toBe("sensitive");
    expect(
      dispatchKind("mcp", "t3_project_update", { projectId: "designated", title: "Project" }),
    ).toBe("safe");
  }),
);

const here = EnvironmentId.make("fixture-local");
const there = EnvironmentId.make("fixture-peer");
const linkedDispatch = (name: string, arguments_: Record<string, unknown>, sourced = false) =>
  Effect.gen(function* () {
    const cards = yield* Queue.unbounded<SensitiveCard>();
    yield* registerSensitiveCards(here, (card) => Queue.offer(cards, card));
    const calls: unknown[] = [];
    const call: PeerMcpClient["Service"]["call"] = (input) =>
      Effect.sync(() => {
        calls.push(input.arguments);
        return "sent" as never;
      });
    const guarded = guardPeerDispatch(here, call);
    const running = yield* guarded({
      environmentId: there,
      tool: name,
      arguments: arguments_,
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      ...(sourced
        ? { sender: { environmentId: here, threadId: ThreadId.make("parent"), title: "Parent" } }
        : {}),
      success: Schema.String,
    }).pipe(Effect.forkScoped);
    const card = yield* Queue.take(cards);
    expect(calls).toEqual([]);
    expect(card.target).toMatchObject({ environmentId: there, arguments: arguments_ });
    expect(card.target.payloadHash).toBe(
      payloadHash({
        environmentId: there,
        arguments: arguments_,
        limits: { runtimeMode: "full-access", interactionMode: "default" },
      }),
    );
    return { card, calls, running };
  });

it.effect("a linked child cancellation dispatches only after an exact card", () =>
  Effect.gen(function* () {
    const args = { threadId: "remote-child", reason: "Cancel the delegated task" };
    const { card, calls, running } = yield* linkedDispatch("t3_thread_interrupt", args, true);
    yield* card.approve;
    expect(yield* Fiber.join(running)).toBe("sent");
    expect(calls).toEqual([args]);
  }),
);

it.effect("background workflow sends and launches use the approved snapshot", () =>
  Effect.gen(function* () {
    for (const [name, target] of [
      ["t3_thread_send", { threadId: "receiver" }],
      ["t3_thread_launch", { projectId: "receiver" }],
    ] as const) {
      const args = { ...target, message: "approved text" };
      const { card, calls, running } = yield* linkedDispatch(name, args);
      expect(card.standalone).toBe(true);
      args.message = "different text";
      yield* card.approve;
      yield* Fiber.join(running);
      expect(calls).toEqual([{ ...target, message: "approved text" }]);
    }
  }),
);

it.effect("recovering a handoff still needs a card for the actual import destination", () =>
  Effect.gen(function* () {
    const args = { source: { handoffId: "legacy" }, projectId: "actual-project" };
    const { card, calls, running } = yield* linkedDispatch("t3_thread_import", args, true);
    yield* card.refuse ?? Effect.void;
    expect(yield* Effect.flip(Fiber.join(running))).toMatchObject({ code: "capability_denied" });
    expect(calls).toEqual([]);
  }),
);

it("a catalog cannot exempt a plugin by labelling a call read-only", () => {
  expect(dispatchKind("plugin", "t3_thread_read", { readOnlyHint: true })).toBe("sensitive");
});

it("a fresh recipe approval cannot authorize other text, destinations or actions", () => {
  const args = { deliveryId: "delivery", action: "post", text: "one" };
  const approval = { name: "banneret_recipe_approval", args, payloadHash: payloadHash(args) };
  expect(approvalMatches(approval, approval.name, args)).toBe(true);
  expect(approvalMatches(approval, approval.name, { ...args, text: "changed" })).toBe(false);
  expect(approvalMatches(approval, approval.name, { ...args, deliveryId: "other" })).toBe(false);
  expect(approvalMatches(approval, "another_tool", args)).toBe(false);
});
