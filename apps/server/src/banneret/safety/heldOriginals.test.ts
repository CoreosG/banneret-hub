import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ContextHandoffId,
  EventId,
  GuestMessageId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { HeldOriginals, makeHeldOriginals } from "./heldOriginals.ts";
import { redactRecordEvent } from "./recordSecrets.ts";
import { builtInSecrets } from "./secretScan.ts";

// Built from parts, so a patch of this file matches no pattern. It is not a real secret.
const token = ["gh", "p_", "Z".repeat(36)].join("");
const secret = `Use ${token} to push.`;
const masked = "Use [redacted] to push.";

const now = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("thread");
const runId = RunId.make("run");

// Only the fields that are read here.
const event = (type: OrchestrationV2DomainEvent["type"], payload: unknown) =>
  ({
    id: EventId.make("event"),
    threadId,
    occurredAt: now,
    type,
    payload,
  }) as unknown as OrchestrationV2DomainEvent;

/** A write as the event sink reports it: the record as written, and as it is stored. */
const write = (
  originals: ReturnType<typeof makeHeldOriginals>,
  type: OrchestrationV2DomainEvent["type"],
  written: unknown,
  stored: unknown = written,
) => originals.hold(event(type, written), event(type, stored));

const guestThread = (text: string, title = "Thread") =>
  ({
    id: threadId,
    title,
    guestShare: { messages: [{ id: GuestMessageId.make("guest-message"), text }] },
  }) as unknown as OrchestrationV2AppThread;

const providerThread = (objective: string, status = "active") =>
  ({
    id: ProviderThreadId.make("provider-thread"),
    goal: { objective, status, lastCheck: objective },
  }) as unknown as OrchestrationV2ProviderThread;

const handoff = (text: string, status = "ready") =>
  ({
    id: ContextHandoffId.make("handoff"),
    threadId,
    status,
    summaryText: text,
    history: {
      messages: [
        { itemId: TurnItemId.make("first"), text },
        { itemId: TurnItemId.make("second"), text: "Done." },
      ],
    },
  }) as unknown as OrchestrationV2ContextHandoff;

const turnStart = (
  originals: ReturnType<typeof makeHeldOriginals>,
  records: {
    readonly providerThreads?: ReadonlyArray<OrchestrationV2ProviderThread>;
    readonly contextHandoffs?: ReadonlyArray<OrchestrationV2ContextHandoff>;
  },
) => originals.turnStart(threadId, { providerThreads: [], contextHandoffs: [], ...records });

describe("what is stored masked and still delivered as written", () => {
  it("gives a waiting guest message as written, also after the thread is written again", () => {
    const originals = makeHeldOriginals();
    write(originals, "thread.guest-share-updated", guestThread(secret), guestThread(masked));
    assert.deepEqual(originals.thread(guestThread(masked)), guestThread(secret));
    // A rename writes the whole thread back as it was stored.
    write(originals, "thread.metadata-updated", guestThread(masked, "Renamed"));
    assert.deepEqual(
      originals.thread(guestThread(masked, "Renamed")),
      guestThread(secret, "Renamed"),
    );
  });

  it("gives a provider its goal as written, also after the goal's state changes", () => {
    const originals = makeHeldOriginals();
    write(originals, "provider-thread.updated", providerThread(secret), providerThread(masked));
    write(originals, "provider-thread.updated", providerThread(masked, "paused"));
    assert.deepEqual(
      turnStart(originals, { providerThreads: [providerThread(masked, "paused")] }).providerThreads,
      [providerThread(secret, "paused")],
    );
    write(originals, "provider-thread.updated", providerThread("Fix the test."));
    assert.deepEqual(
      turnStart(originals, { providerThreads: [providerThread(masked)] }).providerThreads,
      [providerThread(masked)],
    );
  });

  it("hands history over as written, also after its delivery is recorded", () => {
    const originals = makeHeldOriginals();
    write(originals, "context-handoff.updated", handoff(secret), handoff(masked));
    write(originals, "context-handoff.updated", handoff(masked, "superseded"));
    assert.deepEqual(
      turnStart(originals, { contextHandoffs: [handoff(masked, "superseded")] }).contextHandoffs,
      [handoff(secret, "superseded")],
    );
  });

  it("returns a run's result as returned, and says so when it was not kept", () => {
    const originals = makeHeldOriginals();
    const output = { value: { answer: secret }, submittedAt: "2026-01-01T00:00:00.000Z" };
    const written = event("run.output-submitted", { runId, output });
    const stored = redactRecordEvent(written, [builtInSecrets]);
    originals.hold(written, stored);
    assert.strictEqual(stored.type, "run.output-submitted");
    if (stored.type !== "run.output-submitted") return;
    const run = { id: runId, threadId, output: stored.payload.output } satisfies Pick<
      OrchestrationV2Run,
      "id" | "threadId" | "output"
    >;
    assert.deepEqual(originals.runOutput(run), { kept: true, value: { answer: secret } });
    // After a restart.
    assert.deepEqual(makeHeldOriginals().runOutput(run), { kept: false });
    assert.deepEqual(makeHeldOriginals().runOutput({ ...run, output }), {
      kept: true,
      value: output.value,
    });
    assert.isNull(originals.runOutput({ id: runId, threadId }));
  });

  it("has only the stored text after a restart, or once the thread is deleted", () => {
    const stored = {
      providerThreads: [providerThread(masked)],
      contextHandoffs: [handoff(masked)],
    };
    assert.deepEqual(turnStart(makeHeldOriginals(), stored), stored);
    const originals = makeHeldOriginals();
    write(originals, "thread.guest-share-updated", guestThread(secret), guestThread(masked));
    write(originals, "provider-thread.updated", providerThread(secret), providerThread(masked));
    write(originals, "context-handoff.updated", handoff(secret), handoff(masked));
    assert.notDeepEqual(turnStart(originals, stored), stored);
    write(originals, "thread.deleted", {});
    assert.deepEqual(turnStart(originals, stored), stored);
    assert.deepEqual(originals.thread(guestThread(masked)), guestThread(masked));
  });
});

const layer = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      EffectOutbox.layer,
    ),
  ),
  Layer.provide(Sqlite.layerMemory),
);

describe("an answer waiting in the effect outbox", () => {
  const request = {
    type: "runtime-request.respond" as const,
    providerSessionId: ProviderSessionId.make("session"),
    requestId: RuntimeRequestId.make("request"),
    answers: { key: token },
    feedback: secret,
  };

  it.effect("is stored masked, delivered as given, and gone after a restart", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const originals = yield* HeldOriginals;
      const id = "effect:answer";
      yield* sink.writeWithEffects({
        events: [],
        effects: [{ id, commandId: CommandId.make("answer"), threadId, request }],
      });
      const row = Option.getOrThrow(yield* outbox.get(id)).request;
      assert.deepEqual(row, {
        ...request,
        answers: { key: "[redacted]" },
        feedback: masked,
        masked: true,
      });
      assert.strictEqual(row.type, "runtime-request.respond");
      if (row.type !== "runtime-request.respond") return;
      assert.deepInclude(originals.response(threadId, id, row), {
        answers: request.answers,
        feedback: secret,
      });
      assert.isUndefined(makeHeldOriginals().response(threadId, id, row));
      originals.delivered(threadId, id);
      assert.isUndefined(originals.response(threadId, id, row));
    }).pipe(Effect.provide(layer)),
  );

  it("is stored as given when nothing matches", () => {
    const effect = {
      id: "effect:plain",
      commandId: CommandId.make("plain"),
      threadId,
      request: { ...request, answers: { key: "Yes." }, feedback: "Go ahead." },
    };
    assert.strictEqual(makeHeldOriginals().holdResponse(effect, [builtInSecrets]), effect);
  });
});
