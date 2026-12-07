// Banneret Hub: a thread the caller may see still names others, its parent, its subagents, the
// threads that sent it messages and the thread its copied items came from. Ids the caller may not
// discover (agentWorkspaceThreads.ts) are left out.
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadBackgroundTask,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { verifiedPeerSender } from "./peerSenderIdentity.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import type { OrchestratorMcpService } from "../mcp/OrchestratorMcpService.ts";
import type { ThreadDiscovery } from "./agentWorkspaceThreads.ts";

interface Related {
  readonly parentThreadId: ThreadId | null;
  readonly pendingBackgroundTasks?: ReadonlyArray<OrchestratorMcpThreadBackgroundTask> | undefined;
}

export const scopeRelatedThreads = (
  service: OrchestratorMcpService["Service"],
  discovery: Option.Option<ThreadDiscovery["Service"]>,
): OrchestratorMcpService["Service"] => {
  // Standalone upstream toolkits run without Hub scoping; the agent transport provides it.
  if (Option.isNone(discovery)) return service;
  const hiddenAmong = Effect.fn("Banneret.hiddenRelatedThreads")(function* (
    scope: McpInvocationScope,
    ids: ReadonlyArray<ThreadId | null | undefined>,
  ) {
    const named = [...new Set(ids)].filter((id): id is ThreadId => id != null);
    const shown = yield* discovery.value.discoverableItems(
      scope,
      named.map((id) => [id]),
    );
    return new Set(named.filter((_, index) => shown[index] !== true));
  });
  const idsOf = (thread: Related) => [
    thread.parentThreadId,
    ...(thread.pendingBackgroundTasks ?? []).map((task) => task.childThreadId),
  ];
  const redact =
    (hidden: ReadonlySet<ThreadId>) =>
    <T extends Related>(thread: T): T => ({
      ...thread,
      parentThreadId:
        thread.parentThreadId !== null && hidden.has(thread.parentThreadId)
          ? null
          : thread.parentThreadId,
      ...(thread.pendingBackgroundTasks === undefined
        ? {}
        : {
            pendingBackgroundTasks: thread.pendingBackgroundTasks.map(
              ({ childThreadId, ...task }) =>
                childThreadId === undefined || hidden.has(childThreadId)
                  ? task
                  : { ...task, childThreadId },
            ),
          }),
    });
  return {
    ...service,
    sendToThread: Effect.fn("Banneret.scopedLinkedSender")(function* (scope, input) {
      const client = scope.client;
      if (!client?.linked) return yield* service.sendToThread(scope, input);
      const senderThread = yield* verifiedPeerSender(client);
      return yield* service.sendToThread({ ...scope, client: { ...client, senderThread } }, input);
    }),
    waitForThread: Effect.fn("Banneret.scopedWaitResult")(function* (scope, input) {
      const result = yield* service.waitForThread(scope, input);
      if (!(yield* discovery.value.canWaitOn(scope, input.threadId)))
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "The thread is no longer available.",
        });
      return result;
    }),
    listThreads: Effect.fn("Banneret.scopedListThreads")(function* (scope, input) {
      const page = yield* service.listThreads(scope, input);
      const hidden = yield* hiddenAmong(scope, page.threads.flatMap(idsOf));
      return { ...page, threads: page.threads.map(redact(hidden)) };
    }),
    readThread: Effect.fn("Banneret.scopedReadThread")(function* (scope, input) {
      const read = yield* service.readThread(scope, input);
      const hidden = yield* hiddenAmong(scope, [
        ...idsOf(read.thread),
        ...read.items.flatMap((item) => [item.senderThreadId, item.sourceThreadId]),
      ]);
      return {
        ...read,
        thread: redact(hidden)(read.thread),
        // An item copied from a hidden fork source reads as the thread's own.
        items: read.items.map(({ senderThreadId, sourceThreadId, ...item }) => ({
          ...item,
          sourceThreadId: hidden.has(sourceThreadId) ? read.thread.threadId : sourceThreadId,
          ...(senderThreadId === undefined || hidden.has(senderThreadId) ? {} : { senderThreadId }),
        })),
      };
    }),
  };
};
