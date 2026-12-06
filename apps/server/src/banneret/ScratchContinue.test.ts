import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { BANNERET_WORKSPACES_WS_METHODS, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { holdContinuation } from "./HeldContinuations.ts";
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
const sends: Array<{ threadId: string; text: string; commandId: string }> = [];
let failSends = 0;

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "scratch-continue-" }).pipe(
  Layer.provideMerge(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({ ...liveThreadShell(id), projectId: ProjectId.make("scratch") }),
      sendToThread: (input) =>
        failSends > 0
          ? Effect.suspend(() => {
              failSends -= 1;
              return Effect.fail({ _tag: "ThreadManagementSendFailed" } as never);
            })
          : Effect.sync(() => {
              sends.push({
                threadId: input.threadId,
                text: input.text,
                commandId: input.commandId,
              });
              return {} as never;
            }),
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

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
const send = (person: boolean) =>
  scratchContinueRpcHandlers(Effect.succeed(person))[
    BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue
  ];

it.effect("offers the held message of a hand-off the person just assigned, and no other", () =>
  Effect.gen(function* () {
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
    sends.length = 0;
    yield* hold(thread);
    // Still unassigned: the message stays held, whoever asks.
    expect(yield* Effect.flip(send(true)({ threadId: thread }))).toMatchObject({
      message: "Assign this thread to a workspace first.",
    });
    yield* assign(thread);
    // An agent's session never continues a hand-off.
    expect(yield* Effect.flip(send(false)({ threadId: thread }))).toMatchObject({
      message: expect.stringContaining("Only a person"),
    });
    expect(sends).toEqual([]);
    expect(yield* send(true)({ threadId: thread })).toEqual({ sent: true });
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ threadId: thread, text: entry.prompt });
    // A second click sends nothing.
    expect(yield* send(true)({ threadId: thread })).toEqual({ sent: false });
    expect(sends).toHaveLength(1);
    expect((yield* readScratchOwners)[thread]).toBe("personal");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps the message when the send fails, so Continue can be tried again", () =>
  Effect.gen(function* () {
    sends.length = 0;
    failSends = 1;
    yield* hold(thread);
    yield* assign(thread);
    expect(yield* Effect.flip(send(true)({ threadId: thread }))).toMatchObject({
      message: expect.stringContaining("Try Continue again"),
    });
    expect(sends).toEqual([]);
    expect(yield* send(true)({ threadId: thread })).toEqual({ sent: true });
    expect(sends).toHaveLength(1);
  }).pipe(Effect.provide(testLayer)),
);
