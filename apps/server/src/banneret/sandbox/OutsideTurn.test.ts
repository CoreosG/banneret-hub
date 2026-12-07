import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { layerTest } from "../../config.ts";
import { follow, hasHandoff } from "../agents/SandboxHandoff.ts";
import { outsideToolVisible } from "./OutsideMcp.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { guardOutsideDispatch, requireOutsidePersonTurn } from "./OutsideTurn.ts";

const thread = ThreadId.make("outside-sandbox-00000000-0000-0000-0000-000000000001");
const run = RunId.make("run");
const message = MessageId.make("message");
const command = {
  type: "message.dispatch",
  threadId: thread,
  commandId: CommandId.make("command"),
  messageId: message,
  text: "Read a file.",
} as OrchestrationV2Command;

function projection(id: MessageId, createdBy: "agent" | "user") {
  return {
    getThreadShell: () => Effect.succeed({ activeRunId: run }),
    getThreadRecords: () => Effect.succeed({ runs: [{ id: run, userMessageId: id }] }),
    getMessagesById: () => Effect.succeed(new Map([[id, { id, createdBy }]])),
  } as unknown as Parameters<typeof requireOutsidePersonTurn>[0];
}

it.effect("authorizes a tool only for the active message sent by a verified person", () =>
  Effect.gen(function* () {
    const denied = yield* Effect.flip(guardOutsideDispatch(command, Effect.succeed(false)));
    expect(denied._tag).toBe("EnvironmentAuthorizationError");
    const user = projection(message, "user");
    expect(yield* Effect.flip(requireOutsidePersonTurn(user, thread))).toBeDefined();
    yield* guardOutsideDispatch(command, Effect.succeed(true));
    expect(yield* requireOutsidePersonTurn(user, thread)).toBe(run);
    expect(
      yield* Effect.flip(requireOutsidePersonTurn(projection(message, "agent"), thread)),
    ).toBeDefined();
    expect(
      yield* Effect.flip(
        requireOutsidePersonTurn(projection(MessageId.make("handoff"), "user"), thread),
      ),
    ).toBeDefined();
  }),
);

it.effect("does not schedule an outside-chat handoff watch", () =>
  Effect.gen(function* () {
    const watch = {
      relayOrigin: "https://relay.example.test",
      login: "person",
      taskId: "task",
      id: "booking",
    };
    yield* follow({ ...watch, threadId: thread });
    expect(yield* hasHandoff(watch.relayOrigin, watch.login, watch.taskId)).toBe(false);
    yield* follow({ ...watch, threadId: ThreadId.make("ordinary") });
    expect(yield* hasHandoff(watch.relayOrigin, watch.login, watch.taskId)).toBe(true);
  }).pipe(
    Effect.provide(
      layerTest(process.cwd(), { prefix: "outside-handoff-test-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("scopes the global MCP tool filter to outside chats", () =>
  Effect.gen(function* () {
    const query = outsideToolVisible({ method: "tools/call", target: "ordinary_tool" });
    const withThread = (threadId: ThreadId) =>
      Effect.provideService(McpInvocationContext, { thread: { threadId } } as McpInvocationScope);
    expect(yield* query).toBe(true);
    expect(yield* query.pipe(withThread(ThreadId.make("ordinary")))).toBe(true);
    expect(yield* query.pipe(withThread(thread))).toBe(false);
    expect(
      yield* outsideToolVisible({ method: "tools/list", target: "banneret_lease_check" }).pipe(
        withThread(thread),
      ),
    ).toBe(true);
  }),
);
