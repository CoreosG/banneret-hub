// Banneret Hub: archiving for the in-process environment, which has none. Its two thread streams
// are wrapped to do what the server does: the shell drops the thread, and the thread's own load
// says when it was archived. Call before the app subscribes.
import { ORCHESTRATION_V2_WS_METHODS, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { answerRpc, emitThreadEvent, fakeDriver } from "../../../test/fakeEnvironment";

type FakeStream = (input: never) => Stream.Stream<any>;
type ThreadRecord = { readonly createdAt: unknown };

/** Returns the archive action. */
export async function fakeArchive() {
  const { session } = await Effect.runPromise(
    Effect.scoped(fakeDriver.connect({ target: {} } as never)),
  );
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the in-process fake's own handlers, so two of its streams can be wrapped; no server is behind it
  const client = session.client as unknown as Record<string, FakeStream>;
  const shellStream = client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]!;
  const threadStream = client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]!;
  const archived = new Set<string>();
  const records = new Map<string, ThreadRecord>();
  const shells = new Set<Queue.Queue<unknown>>();

  answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, (input: never) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<unknown>();
        shells.add(queue);
        yield* Effect.addFinalizer(() => Effect.sync(() => shells.delete(queue)));
        return Stream.merge(shellStream(input), Stream.fromQueue(queue));
      }),
    ),
  );
  answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, (input: never) =>
    Stream.map(threadStream(input), (item) => {
      const { threadId } = input as { threadId: string };
      if (item.kind !== "snapshot") return item;
      const { thread } = item.projection;
      records.set(threadId, thread);
      if (!archived.has(threadId)) return item;
      return {
        ...item,
        projection: { ...item.projection, thread: { ...thread, archivedAt: thread.createdAt } },
      };
    }),
  );

  return async (threadId: ThreadId) => {
    archived.add(threadId);
    for (const queue of shells) {
      await Effect.runPromise(
        Queue.offer(queue, { kind: "thread.removed", sequence: 100, location: "active", threadId }),
      );
    }
    const record = records.get(threadId);
    if (record === undefined) return;
    // It throws when nothing follows the thread's detail any more; the next load says it then.
    await emitThreadEvent(threadId, {
      type: "thread.archived",
      payload: { ...record, archivedAt: record.createdAt } as never,
    }).catch(() => undefined);
  };
}
