import { expect, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, type OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { dispatchingTurn, recordDispatchingTurn } from "./dispatchingTurns.ts";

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
    yield* recordDispatchingTurn(send("worker", "m1", "lead"), active).pipe(
      Effect.provideService(McpInvocationContext, calledFrom("lead")),
    );
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m1"))).toBe("lead-turn");

    // A client that names a sender thread, or another thread's call, records nothing.
    yield* recordDispatchingTurn(send("worker", "m2", "lead"), active);
    yield* recordDispatchingTurn(send("worker", "m3", "lead"), active).pipe(
      Effect.provideService(McpInvocationContext, calledFrom("other")),
    );
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m2"))).toBeUndefined();
    expect(dispatchingTurn(ThreadId.make("worker"), MessageId.make("m3"))).toBeUndefined();
  }),
);
