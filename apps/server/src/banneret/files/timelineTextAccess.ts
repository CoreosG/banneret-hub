// Banneret Hub: a thread's timeline carries what its agent read and wrote: diffs, command output,
// search matches. On a company machine whose company has locked file transfer, every way a client
// reads the timeline leaves those out. What a person or an agent wrote stays readable.
import type {
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { isCompanyMachine } from "../relay/Enrolment.ts";
import { hostTextAllowed, repositoryTextAllowed } from "./assetFileAccess.ts";

/** Stands where output was, so the row says why it is empty. */
export const LOCKED_TEXT_NOTICE =
  "Your company has locked file transfer on this computer, so this is not shown.";

const LOCKED_OUTPUT_FRAME: OrchestrationV2CommandOutputFrame = {
  kind: "replace",
  text: LOCKED_TEXT_NOTICE,
  truncated: false,
  running: false,
};

// Notifications whose detail is a process's output. The others carry what an agent wrote.
const OUTPUT_NOTIFICATIONS: ReadonlySet<string> = new Set([
  "command",
  "monitor",
  "background_task",
]);

// A one-line argument names what a tool was asked; a longer one is a file's text or a patch.
const withoutMultilineText = (value: unknown): unknown => {
  if (typeof value === "string") return value.includes("\n") ? LOCKED_TEXT_NOTICE : value;
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value);
  const next = entries.map(([key, entry]) => [key, withoutMultilineText(entry)] as const);
  if (next.every(([, entry], index) => entry === entries[index]![1])) return value;
  return Array.isArray(value) ? next.map(([, entry]) => entry) : Object.fromEntries(next);
};

/** The item without the file text it holds, or the same object when it holds none. */
const withoutLockedText = (item: OrchestrationV2TurnItem): OrchestrationV2TurnItem => {
  switch (item.type) {
    case "file_change": {
      if (item.diffStr === undefined && item.oldStr === undefined && item.newStr === undefined) {
        return item;
      }
      const { diffStr: _diff, oldStr: _old, newStr: _new, ...shown } = item;
      return shown;
    }
    case "command_execution":
      return item.output ? { ...item, output: LOCKED_TEXT_NOTICE } : item;
    case "file_search":
      return item.results?.some((match) => match.preview !== undefined)
        ? { ...item, results: item.results.map(({ preview: _preview, ...match }) => match) }
        : item;
    case "dynamic_tool": {
      const input = withoutMultilineText(item.input);
      if (item.output === undefined) return input === item.input ? item : { ...item, input };
      return { ...item, input, output: LOCKED_TEXT_NOTICE };
    }
    case "notification":
      return item.detail && OUTPUT_NOTIFICATIONS.has(item.source.kind)
        ? { ...item, detail: LOCKED_TEXT_NOTICE }
        : item;
    default:
      return item;
  }
};

// The checkout a thread works in: undefined when it has none, null when there is no way to look.
const folderOfThread = Effect.fnUntraced(function* (threadId: ThreadId) {
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  if (Option.isNone(threads) || Option.isNone(projects)) return null;
  const shell = yield* threads.value.getThreadShell(threadId);
  if (shell === null) return undefined;
  if (shell.worktreePath) return shell.worktreePath;
  const project = yield* projects.value.getById(shell.projectId);
  return Option.getOrUndefined(project)?.workspaceRoot;
});

/** Whether the lock lets this thread's file text out. A decision that cannot be made is a no. */
export const threadTextAllowed = (threadId: ThreadId) =>
  Effect.suspend(() =>
    isCompanyMachine()
      ? folderOfThread(threadId).pipe(
          Effect.flatMap((folder) => {
            if (folder === null) return Effect.succeed(false);
            return folder === undefined ? hostTextAllowed : repositoryTextAllowed(folder);
          }),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(true),
  );

/**
 * The lock as one reader of a timeline meets it. Take it while answering the request: a response
 * stream runs later, without the services the decision needs. On a person's own machine everything
 * passes through untouched.
 */
export const timelineLock = Effect.gen(function* () {
  const locks = isCompanyMachine();
  const context = yield* Effect.context<never>();
  const allows = (threadId: ThreadId) =>
    threadTextAllowed(threadId).pipe(Effect.provideContext(context));

  // One answer covers one read: a snapshot lists an item twice, and many items of one thread.
  const reader = () => {
    const threads = new Map<ThreadId, boolean>();
    const items = new Map<OrchestrationV2TurnItem, OrchestrationV2TurnItem>();
    return Effect.fnUntraced(function* (item: OrchestrationV2TurnItem) {
      const known = items.get(item);
      if (known !== undefined) return known;
      const locked = withoutLockedText(item);
      if (locked === item) return item;
      const allowed = threads.get(item.threadId) ?? (yield* allows(item.threadId));
      threads.set(item.threadId, allowed);
      const shown = allowed ? item : locked;
      items.set(item, shown);
      return shown;
    });
  };

  const rowsWith = <Row extends { readonly item: OrchestrationV2TurnItem }>(
    read: ReturnType<typeof reader>,
    rows: ReadonlyArray<Row>,
  ) =>
    Effect.forEach(rows, (row) =>
      Effect.map(read(row.item), (item): Row => (item === row.item ? row : { ...row, item })),
    );

  const item = (value: OrchestrationV2TurnItem) =>
    locks ? reader()(value) : Effect.succeed(value);

  const rows = <Row extends { readonly item: OrchestrationV2TurnItem }>(
    values: ReadonlyArray<Row>,
  ) => (locks ? rowsWith(reader(), values) : Effect.succeed(values));

  /** The answer to a read of one item. */
  const itemResult = <Result extends { readonly item: OrchestrationV2TurnItem | null }>(
    result: Result,
  ) =>
    result.item === null
      ? Effect.succeed(result)
      : Effect.map(item(result.item), (shown): Result => ({ ...result, item: shown }));

  const page = <
    Row extends { readonly item: OrchestrationV2TurnItem },
    Page extends { readonly items: ReadonlyArray<Row> },
  >(
    value: Page,
  ) => Effect.map(rows(value.items), (items): Page => ({ ...value, items }));

  const projection = (value: OrchestrationV2ThreadProjection) => {
    if (!locks) return Effect.succeed(value);
    const read = reader();
    return Effect.all({
      turnItems: Effect.forEach(value.turnItems, read),
      visibleTurnItems: rowsWith(read, value.visibleTurnItems),
    }).pipe(Effect.map((shown): OrchestrationV2ThreadProjection => ({ ...value, ...shown })));
  };

  const snapshot = <Snapshot extends { readonly projection: OrchestrationV2ThreadProjection }>(
    value: Snapshot,
  ) =>
    Effect.map(projection(value.projection), (shown): Snapshot => ({
      ...value,
      projection: shown,
    }));

  const streamItem = <Item extends OrchestrationV2ThreadStreamItem>(
    value: Item,
  ): Effect.Effect<Item> => {
    const entry: OrchestrationV2ThreadStreamItem = value;
    if (entry.kind === "snapshot") {
      return Effect.map(snapshot(entry), (shown) => shown as Item);
    }
    if (entry.kind !== "event" || entry.event.type !== "turn-item.updated") {
      return Effect.succeed(value);
    }
    const event = entry.event;
    return Effect.map(
      item(event.payload),
      (payload) => ({ ...entry, event: { ...event, payload } }) as Item,
    );
  };

  /** A thread subscription: its snapshot and every update after it. */
  const stream = <Item extends OrchestrationV2ThreadStreamItem, E, R>(
    items: Stream.Stream<Item, E, R>,
  ): Stream.Stream<Item, E, R> => (locks ? Stream.mapEffect(items, streamItem) : items);

  /** A running command's output, or the one frame that says it is locked. */
  const commandOutput = <E, R>(
    threadId: ThreadId,
    output: Stream.Stream<OrchestrationV2CommandOutputFrame, E, R>,
  ) =>
    Stream.unwrap(
      Effect.map(allows(threadId), (allowed) =>
        allowed ? output : Stream.succeed(LOCKED_OUTPUT_FRAME),
      ),
    );

  return { item, itemResult, rows, page, projection, snapshot, stream, commandOutput };
});
