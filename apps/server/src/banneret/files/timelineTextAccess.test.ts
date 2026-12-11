import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { Features } from "../Features.ts";
import { DirectoryProjects } from "./DirectoryProjects.ts";
import { LOCKED_TEXT_NOTICE, threadTextAllowed, timelineLock } from "./timelineTextAccess.ts";

const threadId = ThreadId.make("thread");
const item = (fields: Record<string, unknown>) =>
  ({ id: "item", threadId, ...fields }) as unknown as OrchestrationV2TurnItem;

// Every kind of item that holds what a tool read or wrote, each with "SECRET" where that text is.
const fileText = [
  item({ type: "file_change", fileName: "a.ts", diffStr: "SECRET", oldStr: "SECRET" }),
  item({ type: "command_execution", input: "cat a.ts", output: "SECRET" }),
  item({ type: "file_search", pattern: "key", results: [{ fileName: "a.ts", preview: "SECRET" }] }),
  item({ type: "dynamic_tool", toolName: "Read", input: { path: "a.ts" }, output: "SECRET" }),
  item({ type: "dynamic_tool", toolName: "Patch", input: { patches: ["-a\n+SECRET"] } }),
  item({ type: "notification", source: { kind: "command" }, summary: "done", detail: "SECRET" }),
  item({ type: "notification", source: { kind: "monitor" }, summary: "tick", detail: "SECRET" }),
];

const conversation = [
  item({ type: "user_message", text: "please\nlook" }),
  item({ type: "assistant_message", text: "done\nand dusted" }),
  item({ type: "notification", source: { kind: "subagent" }, summary: "done", detail: "reply" }),
  item({ type: "dynamic_tool", toolName: "Read", input: { path: "a.ts" } }),
];

const on =
  (hostUnlocked: boolean) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Features, {
        ...Features.defaultValue(),
        hostAllows: () => Effect.succeed(hostUnlocked),
      }),
      Effect.provideService(DirectoryProjects, {
        owners: () => Effect.succeed({ ownersFor: () => new Set<never>(), roots: [] }),
      }),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        getThreadShell: () => Effect.succeed({ worktreePath: "/work/project" }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(
        ProjectStore.ProjectStoreV2,
        {} as ProjectStore.ProjectStoreV2["Service"],
      ),
    );

const companyMachine = Effect.acquireRelease(
  Effect.sync(() => vi.stubEnv("BANNERET_POOL_HOST_ID", "pool-host-1")),
  () => Effect.sync(() => vi.unstubAllEnvs()),
);

const readAll = Effect.flatMap(timelineLock, (lock) =>
  lock.rows([...fileText, ...conversation].map((value) => ({ item: value }))),
).pipe(Effect.map((rows) => rows.map((row) => row.item)));

it.effect("leaves file text out of a timeline while the company locks it", () =>
  Effect.gen(function* () {
    yield* companyMachine;
    const shown = yield* readAll.pipe(on(false));
    assert.notInclude(JSON.stringify(shown), "SECRET");
    // The rows stay, with the names of what was touched.
    assert.strictEqual(shown.length, fileText.length + conversation.length);
    assert.include(JSON.stringify(shown), "cat a.ts");
    assert.include(JSON.stringify(shown), LOCKED_TEXT_NOTICE);
    assert.deepStrictEqual(shown.slice(fileText.length), conversation);
  }).pipe(Effect.scoped),
);

it.effect("changes nothing once the company allows transfer", () =>
  Effect.gen(function* () {
    yield* companyMachine;
    assert.deepStrictEqual(yield* readAll.pipe(on(true)), [...fileText, ...conversation]);
  }).pipe(Effect.scoped),
);

it.effect("changes nothing on a person's own machine", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* readAll.pipe(on(false)), [...fileText, ...conversation]);
  }),
);

it.effect("refuses when there is no way to find the thread's checkout", () =>
  Effect.gen(function* () {
    yield* companyMachine;
    assert.isFalse(
      yield* threadTextAllowed(threadId).pipe(
        Effect.provideService(Features, {
          ...Features.defaultValue(),
          hostAllows: () => Effect.succeed(true),
        }),
      ),
    );
  }).pipe(Effect.scoped),
);

it.effect("covers a subscription's snapshot, its updates and a command's live output", () =>
  Effect.gen(function* () {
    yield* companyMachine;
    // Taken while the request is answered; the streams run later without the request's services.
    const lock = yield* timelineLock.pipe(on(false));
    const command = fileText[1]!;
    const items = [
      {
        kind: "snapshot",
        snapshotSequence: 1,
        projection: { turnItems: [command], visibleTurnItems: [{ item: command }] },
      },
      { kind: "event", sequence: 2, event: { type: "turn-item.updated", payload: command } },
      { kind: "synchronized" },
    ] as unknown as ReadonlyArray<OrchestrationV2ThreadStreamItem>;
    const streamed = yield* Stream.runCollect(lock.stream(Stream.fromIterable(items)));
    assert.strictEqual(Array.from(streamed).length, items.length);
    assert.notInclude(JSON.stringify(Array.from(streamed)), "SECRET");

    const frames = yield* Stream.runCollect(
      lock.commandOutput(
        threadId,
        Stream.succeed({ kind: "append", text: "SECRET", truncated: false, running: true }),
      ),
    );
    assert.deepStrictEqual(Array.from(frames), [
      { kind: "replace", text: LOCKED_TEXT_NOTICE, truncated: false, running: false },
    ]);
  }).pipe(Effect.scoped),
);
