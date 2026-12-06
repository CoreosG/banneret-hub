import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { chatDeliveryKey, makePauseStore } from "../PauseStore.ts";
import { BanneretEnrolment, type RelayEnrolment } from "../relay/Enrolment.ts";
import { UsageGuard, type UsageGuardService } from "./Guard.ts";

const guardHolding = (held: string): UsageGuardService => ({
  status: Effect.succeed({ accounts: [], events: [] }),
  watch: Stream.empty,
  set: () => Effect.void,
  resume: () => Effect.void,
  evaluate: Effect.void,
  blocked: (_project, instanceId) =>
    Effect.succeed(instanceId === held ? "Claude is stopped by the usage guard." : undefined),
  holds: (_project, selection) =>
    Effect.succeed(
      selection.instanceId === held ? "Claude is stopped by the usage guard." : undefined,
    ),
});

it.effect("holds scheduled runs on a stopped provider and starts the others", () =>
  Effect.gen(function* () {
    const pause = yield* makePauseStore;
    const projectId = ProjectId.make("project");
    const run = (instance: string, trigger = "scheduled") =>
      pause.scheduledRun(
        trigger,
        Effect.succeed("started" as const),
        {
          projectId,
          modelSelection: { instanceId: ProviderInstanceId.make(instance), model: "model" },
        },
        undefined,
      );
    assert.strictEqual(yield* run("codex"), "started");
    const held = yield* run("claude");
    assert.deepStrictEqual(held, {
      task: {
        projectId,
        modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "model" },
      },
      threadId: null,
      dispatchFailed: false,
    });
    // A manual run is the person's own act and ignores holds.
    assert.strictEqual(yield* run("claude", "manual"), "started");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
        Layer.succeed(UsageGuard, guardHolding("claude")),
        NodeServices.layer,
      ),
    ),
    Effect.scoped,
  ),
);

const origin = "https://relay.example.test";
const joined = { state: "configured", workspaceId: "company", relayOrigin: origin } as const;
const relay = {
  origin,
  status: Effect.succeed(joined),
  pauseSupport: Effect.succeed(true),
  signedChat: () =>
    Effect.succeed({
      status: 200,
      etag: undefined,
      bytes: new Uint8Array(),
      body: { agentsPaused: false, companyPaused: false },
    }),
} as unknown as RelayEnrolment;
let held = true;
const switchable: UsageGuardService = {
  ...guardHolding("none"),
  blocked: () => Effect.succeed(held ? "Stopped by the usage guard." : undefined),
};

it.effect("keeps a held chat delivery until the usage guard lets its provider through", () =>
  Effect.gen(function* () {
    const sent: string[] = [];
    const threads = {
      getThreadShell: () =>
        Effect.succeed({
          projectId: "project",
          modelSelection: { instanceId: "claude", model: "model" },
        } as never),
      hasReceipt: () => Effect.succeed(false),
      sendToThread: (input: { readonly text: string }) =>
        Effect.sync(() => {
          sent.push(input.text);
          return {} as never;
        }),
    };
    const store = yield* makePauseStore;
    const key = chatDeliveryKey(origin, "handle", "one", false);
    yield* store.hold(key, "thread", "project", "wake up", false, origin, {
      id: "one",
      handle: "handle",
      reason: "mention",
      feature: "teamChat",
      expiresAt: Date.parse("2999-01-01T00:00:00Z"),
    });
    const drain = store.drain(threads, () => Effect.succeed(origin));
    yield* drain;
    assert.deepStrictEqual(sent, []);
    assert.strictEqual(yield* store.held, 1);
    held = false;
    yield* drain;
    assert.deepStrictEqual(sent, ["wake up"]);
    assert.strictEqual(yield* store.held, 0);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        Layer.succeed(UsageGuard, switchable),
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          list: Effect.succeed([joined]),
          relay: () => Effect.succeed(relay),
        }),
        NodeServices.layer,
      ),
    ),
    Effect.scoped,
  ),
);
