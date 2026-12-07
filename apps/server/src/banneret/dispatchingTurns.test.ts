import { expect, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, type OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { dispatchingTurn, fromSendingRun, sendWithDispatchingTurn } from "./dispatchingTurns.ts";

const send = (threadId: string, messageId: string, sender: string) =>
  ({
    type: "message.dispatch",
    threadId: ThreadId.make(threadId),
    messageId: MessageId.make(messageId),
    senderThreadId: ThreadId.make(sender),
  }) as unknown as OrchestrationV2ServerCommand;
const calledFrom = (threadId: string) =>
  ({ thread: { threadId: ThreadId.make(threadId) } }) as unknown as McpInvocationScope;
const active = () => Effect.succeed({ activeRunId: RunId.make("lead-turn") });

it.effect("records the sending turn only for the sender's own MCP call", () =>
  Effect.gen(function* () {
    yield* sendWithDispatchingTurn(
      send("worker", "m1", "lead"),
      active,
      Effect.succeed({ storedEvents: [] }),
    ).pipe(Effect.provideService(McpInvocationContext, calledFrom("lead")));
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m1"))).toBe("lead-turn");
    yield* sendWithDispatchingTurn(
      send("worker", "m1", "lead"),
      () => Effect.succeed({ activeRunId: RunId.make("later-turn") }),
      Effect.succeed({ storedEvents: [], replayed: true }),
    ).pipe(Effect.provideService(McpInvocationContext, calledFrom("lead")));
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m1"))).toBe("lead-turn");
    yield* sendWithDispatchingTurn(
      send("worker", "replay-without-history", "lead"),
      active,
      Effect.succeed({ storedEvents: [], replayed: true }),
    ).pipe(Effect.provideService(McpInvocationContext, calledFrom("lead")));
    expect(
      dispatchingTurn(ThreadId.make("worker"), MessageId.make("replay-without-history")),
    ).toBeUndefined();

    // A client that names a sender thread, or another thread's call, records nothing.
    yield* sendWithDispatchingTurn(
      send("worker", "m2", "lead"),
      active,
      Effect.succeed({ storedEvents: [] }),
    );
    yield* sendWithDispatchingTurn(
      send("worker", "m3", "lead"),
      active,
      Effect.succeed({ storedEvents: [] }),
    ).pipe(Effect.provideService(McpInvocationContext, calledFrom("other")));
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m2"))).toBeUndefined();
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m3"))).toBeUndefined();
  }),
);

it.effect("self-sends carry the run captured before dispatch", () =>
  Effect.gen(function* () {
    const thread = ThreadId.make("main");
    const message = MessageId.make("self-send");
    const dispatch = sendWithDispatchingTurn(
      send(thread, message, thread),
      active,
      Effect.succeed({ storedEvents: [] }),
    ).pipe(Effect.provideService(McpInvocationContext, calledFrom(thread)));
    yield* dispatch;
    expect(dispatchingTurn(thread, message)).toBeUndefined();
    yield* dispatch.pipe(fromSendingRun(RunId.make("initiating-run")));
    expect(dispatchingTurn(thread, message)).toBe("initiating-run");
  }),
);
