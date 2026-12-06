import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { BANNERET_WORKSPACES_WS_METHODS, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendInput,
} from "../orchestration-v2/ThreadManagementService.ts";
import { personStartedTurn } from "./plugins/threadSettings.ts";
import { continuationDigest, holdContinuation, peekContinuation } from "./HeldContinuations.ts";
import { scratchContinueRpcHandlers } from "./ScratchContinue.ts";
import {
  readScratchOwners,
  repairScratchOwners,
  reserveUnassigned,
  settleReservation,
} from "./ScratchOwnership.ts";

const thread = ThreadId.make("thread:import:held");
const other = ThreadId.make("thread:import:other");
const listing = Effect.succeed({
  threads: [thread, other].map((threadId) => ({ threadId, title: `Title of ${threadId}` })),
  targets: [{ id: "personal", name: "Personal" }],
});
const entry = {
  prompt: "Pick up the retry work where it stopped.",
  title: "Moved thread",
  from: { environmentId: "environment:laptop", threadId: "thread:on-the-laptop" },
};
const digest = continuationDigest(entry.prompt);
const sends: Array<ThreadManagementSendInput> = [];
let failSends = 0;
let threadGone = false;

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "scratch-continue-" }).pipe(
  Layer.provideMerge(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(
          threadGone ? null : { ...liveThreadShell(id), projectId: ProjectId.make("scratch") },
        ),
      sendToThread: (input) =>
        failSends > 0
          ? Effect.suspend(() => {
              failSends -= 1;
              return Effect.fail({ _tag: "ThreadManagementSendFailed" } as never);
            })
          : Effect.sync(() => {
              sends.push(input);
              return {} as never;
            }),
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const reset = () => {
  sends.length = 0;
  failSends = 0;
  threadGone = false;
};
const hold = (threadId: ThreadId) =>
  Effect.gen(function* () {
    yield* reserveUnassigned(threadId);
    yield* settleReservation(threadId, false);
    yield* holdContinuation(threadId, entry);
  });
const assign = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const preview = yield* repairScratchOwners({}, listing);
    return yield* repairScratchOwners(
      { confirm: preview.fingerprint, assign: { [threadId]: "personal" } },
      listing,
    );
  });
const handlers = (person: boolean) => scratchContinueRpcHandlers(Effect.succeed(person));
const send = (person: boolean, shown = digest) =>
  handlers(person)[BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue]({
    threadId: thread,
    digest: shown,
  });
const heldOf = (person: boolean) =>
  handlers(person)[BANNERET_WORKSPACES_WS_METHODS.scratchOwnersHeld]({ threadId: thread });

it.effect("offers the held message of a hand-off the person just assigned, and no other", () =>
  Effect.gen(function* () {
    reset();
    yield* hold(thread);
    yield* reserveUnassigned(other);
    yield* settleReservation(other, false);
    const repaired = yield* assign(thread);
    expect(repaired.continuable).toEqual([
      { threadId: thread, title: `Title of ${thread}`, prompt: entry.prompt },
    ]);
    // A thread left unassigned, or one that never held a message, offers nothing.
    expect((yield* assign(other)).continuable).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("sends the held message once, only for a person, and only after assignment", () =>
  Effect.gen(function* () {
    reset();
    yield* hold(thread);
    // Still unassigned: the message stays held, whoever asks, and nothing is shown.
    expect(yield* Effect.flip(send(true))).toMatchObject({
      message: "Assign this thread to a workspace first.",
    });
    expect(yield* heldOf(true)).toEqual({ held: null });
    yield* assign(thread);
    // An agent's session never reads or continues a hand-off.
    expect(yield* Effect.flip(send(false))).toMatchObject({
      message: expect.stringContaining("Only a person"),
    });
    expect(yield* Effect.flip(heldOf(false))).toMatchObject({
      message: expect.stringContaining("Only a person"),
    });
    expect(sends).toEqual([]);
    expect(yield* send(true)).toEqual({ sent: true });
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ threadId: thread, text: entry.prompt });
    // A second click sends nothing.
    expect(yield* send(true)).toEqual({ sent: false });
    expect(sends).toHaveLength(1);
    expect(yield* peekContinuation(thread)).toBeUndefined();
    expect((yield* readScratchOwners)[thread]).toBe("personal");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("releases only the message that was shown: a digest that does not match is refused", () =>
  Effect.gen(function* () {
    reset();
    yield* hold(thread);
    yield* assign(thread);
    expect(yield* Effect.flip(send(true, continuationDigest("something else")))).toMatchObject({
      message: expect.stringContaining("changed since you read it"),
    });
    expect(sends).toEqual([]);
    expect(yield* peekContinuation(thread)).toMatchObject({ state: "held" });
    expect(yield* send(true)).toEqual({ sent: true });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("sends it as the other machine's text: not the person's, so Auto never applies", () =>
  Effect.gen(function* () {
    reset();
    yield* hold(thread);
    yield* assign(thread);
    yield* send(true);
    expect(sends[0]).toMatchObject({
      createdBy: "agent",
      creationSource: "mcp",
      linkedSender: {
        environmentId: entry.from.environmentId,
        threadId: entry.from.threadId,
        title: entry.title,
      },
    });
    // The rule that withholds Auto reads exactly this: a message with a linked sender is no person's.
    const threads = {
      getThreadShell: () =>
        Effect.succeed({ ...liveThreadShell(thread), activeRunId: "run-1", archivedAt: null }),
      getThreadRecords: () =>
        Effect.succeed({
          thread: {},
          messages: [],
          runs: [{ id: "run-1", userMessageId: "message-1" }],
        }),
      getMessagesById: () =>
        Effect.succeed(
          new Map([["message-1", { createdBy: "user", linkedSender: sends[0]?.linkedSender }]]),
        ),
    };
    expect(yield* personStartedTurn(threads as never, thread)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "never loses the message: a failed send stays released, and the next read finishes it once",
  () =>
    Effect.gen(function* () {
      reset();
      failSends = 1;
      yield* hold(thread);
      yield* assign(thread);
      expect(yield* Effect.flip(send(true))).toMatchObject({
        message: expect.stringContaining("Try Continue again"),
      });
      expect(sends).toEqual([]);
      // Durable: released, not yet taken by the thread.
      expect(yield* peekContinuation(thread)).toMatchObject({ state: "sending", released: digest });
      // A crash here loses nothing: reading the thread finishes the send it was released for.
      expect(yield* heldOf(true)).toEqual({ held: null });
      expect(sends).toHaveLength(1);
      expect(yield* peekContinuation(thread)).toBeUndefined();
      expect(yield* heldOf(true)).toEqual({ held: null });
      expect(yield* send(true)).toEqual({ sent: false });
      expect(sends).toHaveLength(1);
      expect(sends[0]?.commandId).toBe(`continue-held-handoff-${thread}`);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps the message through a failed retry, and sends it with the same command id", () =>
  Effect.gen(function* () {
    reset();
    failSends = 2;
    yield* hold(thread);
    yield* assign(thread);
    yield* Effect.flip(send(true));
    yield* Effect.flip(send(true));
    expect(yield* peekContinuation(thread)).toMatchObject({ state: "sending" });
    expect(yield* send(true)).toEqual({ sent: true });
    expect(sends.map((input) => input.commandId)).toEqual([`continue-held-handoff-${thread}`]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "looks the thread up first: a thread that is gone has nothing sent and nothing kept",
  () =>
    Effect.gen(function* () {
      reset();
      yield* hold(thread);
      yield* assign(thread);
      threadGone = true;
      expect(yield* send(true)).toEqual({ sent: false });
      expect(sends).toEqual([]);
      expect(yield* peekContinuation(thread)).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
);

it.effect("shows an assigned thread's held message in the thread, until it is sent", () =>
  Effect.gen(function* () {
    reset();
    yield* hold(thread);
    yield* assign(thread);
    // The dialog is long closed: the thread itself still offers it.
    expect(yield* heldOf(true)).toEqual({
      held: { threadId: thread, title: entry.title, prompt: entry.prompt },
    });
    yield* send(true);
    expect(yield* heldOf(true)).toEqual({ held: null });
  }).pipe(Effect.provide(testLayer)),
);
