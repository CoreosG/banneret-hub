// Banneret Hub: whether the source a Needs you locator names is still there (PRD-ORCH-thread-header, part C).
// The target's own workspace is read from server state, never taken from the caller, and every source that is
// missing, another workspace's or unreachable gets the same `not_available`, so the call cannot probe.
import {
  NEEDS_LOCATOR_WS_METHODS,
  NeedsResolveError,
  type NeedsLocator,
  type NeedsResolution,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { scopedNeedsThreads, pendingNeedsRequest } from "./NeedsWorkspace.ts";
import { makeOpenItems } from "./OpenItems.ts";
import { loadScopes } from "./OrchestratorScope.ts";
import { approvalMachine } from "./plugins/approvals.ts";
import { BanneretRelayFeed } from "./relay/RelayFeed.ts";

type Needed =
  | Effect.Services<ReturnType<typeof scopedNeedsThreads>>
  | Effect.Services<ReturnType<typeof loadScopes>>
  | ServerEnvironment;

/** The one answer for anything the caller may not tell apart. */
const notAvailable: NeedsResolution = {
  state: "unavailable",
  reason: "not_available",
  message: "That is not available here.",
};
const gone = (
  reason: Extract<NeedsResolution, { state: "unavailable" }>["reason"],
  message: string,
): NeedsResolution => ({ state: "unavailable", reason, message });

/** How much later than the relay's item a question may have been raised and still be the one it names. */
const CLOCK_SKEW_MS = 60_000;
/** How many pages of a conversation are read to find one message. */
const MESSAGE_PAGES = 8;

const webUrl = (url: string) => {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

interface SeenMessage {
  readonly id: string;
  readonly seq: number;
  readonly deleted: boolean;
  readonly conversationId: string | undefined;
}
const asObject = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
const asMessage = (value: unknown): SeenMessage | undefined => {
  const source = asObject(value);
  return typeof source?.id === "string" && typeof source.seq === "number"
    ? {
        id: source.id,
        seq: source.seq,
        deleted: source.deleted === true,
        conversationId:
          typeof source.conversationId === "string" ? source.conversationId : undefined,
      }
    : undefined;
};
const readPage = (value: unknown) => {
  const page = asObject(value);
  const items = Array.isArray(page?.items)
    ? page.items.flatMap((item) => asMessage(item) ?? [])
    : [];
  return {
    root: asMessage(page?.root),
    items,
    next: typeof page?.nextCursor === "string" ? page.nextCursor : null,
  };
};

/**
 * Only a person asks: the answer names threads and approvals. `personSession` is the server-verified check
 * (personSession.ts).
 */
export const needsResolveRpcHandlers = Effect.fn("BanneretNeedsLocators.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const threads = yield* ThreadManagementService;
  const openItems = yield* makeOpenItems;
  const feed = yield* BanneretRelayFeed;
  const environment = yield* ServerEnvironment;
  const services = yield* Effect.context<Needed>();

  const company = (workspaceId: string) =>
    loadScopes().pipe(
      Effect.map((scopes) => scopes.find((scope) => scope.key === workspaceId)?.relayOrigin),
      Effect.orElseSucceed(() => undefined),
    );

  // The destination server must verify its own thread. A peer link supplies no workspace proof.
  const thread = Effect.fn("BanneretNeedsLocators.thread")(function* (
    workspaceId: string,
    locator: NeedsLocator & { readonly environmentId: string; readonly threadId: string },
    waiting: { readonly id: string; readonly at: string | undefined } | undefined,
  ): Effect.fn.Return<NeedsResolution, never, Needed> {
    if (locator.environmentId !== (yield* environment.getEnvironmentId)) return notAvailable;
    const shell = (yield* scopedNeedsThreads(workspaceId, [locator.threadId as ThreadId]).pipe(
      Effect.orElseSucceed(() => new Map()),
    )).get(locator.threadId as ThreadId);
    if (shell === undefined) return notAvailable;
    if (waiting !== undefined) {
      const pending = pendingNeedsRequest(shell);
      const answered = gone("question_answered", "That question or approval was already answered.");
      if (pending === null) return answered;
      if (pending.id !== waiting.id) {
        // The relay's id is its own. A request raised after the item was cannot be the one it names.
        const raised = Option.flatMap(Option.fromNullishOr(waiting.at), (at) => DateTime.make(at));
        if (
          Option.isNone(raised) ||
          DateTime.toEpochMillis(pending.createdAt) >
            DateTime.toEpochMillis(raised.value) + CLOCK_SKEW_MS
        )
          return answered;
      }
    }
    return { state: "available", locator, local: true, title: shell.title };
  });

  /** A message by its place in the conversation, and not deleted, with its root when it is a reply. */
  const message = Effect.fn("BanneretNeedsLocators.message")(function* (
    workspaceId: string,
    locator: Extract<NeedsLocator, { kind: "message" }>,
  ): Effect.fn.Return<NeedsResolution, never, Needed> {
    const origin = yield* company(workspaceId);
    if (origin === undefined) return notAvailable;
    const inThread = locator.threadRootId !== undefined;
    const id = locator.threadRootId ?? locator.conversationId;
    let cursor: string | undefined;
    for (let pages = 0; pages < MESSAGE_PAGES; pages += 1) {
      const read = yield* feed.chat(origin, {
        kind: inThread ? "thread" : "messages",
        id,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!read.ok) return notAvailable;
      const { root, items, next } = readPage(read.value);
      if (inThread && (root === undefined || root.deleted)) return notAvailable;
      if (root !== undefined && root.conversationId !== locator.conversationId) return notAvailable;
      if (locator.seq === undefined) return { state: "available", locator, local: false };
      const hit = [...(root === undefined ? [] : [root]), ...items].find(
        (candidate) => candidate.seq === locator.seq,
      );
      if (hit !== undefined)
        return hit.deleted
          ? notAvailable
          : { state: "available", locator, local: false, messageId: hit.id };
      // Conversations page newest first: once a page is older than the message, it is not there.
      if (
        next === null ||
        items.length === 0 ||
        (!inThread && Math.min(...items.map((item) => item.seq)) < locator.seq)
      )
        return notAvailable;
      cursor = next;
    }
    return notAvailable;
  });

  const resolve = Effect.fn("BanneretNeedsLocators.resolve")(function* (
    workspaceId: string,
    locator: NeedsLocator,
  ): Effect.fn.Return<NeedsResolution, never, Needed> {
    switch (locator.kind) {
      case "inline":
        return { state: "available", locator, local: true };
      case "link":
      case "pullRequest":
        return webUrl(locator.url)
          ? { state: "available", locator, local: false }
          : gone("no_source", "That link cannot be opened.");
      case "thread":
      case "workflowReview":
        return yield* thread(workspaceId, locator, undefined);
      case "threadQuestion":
        return yield* thread(workspaceId, locator, { id: locator.questionId, at: locator.at });
      case "approval": {
        if (locator.scope === "thread")
          return yield* thread(workspaceId, locator, { id: locator.approvalId, at: locator.at });
        // The thread first: a held call's state is said only to someone who may open its thread.
        const inThread = yield* thread(workspaceId, locator, undefined);
        if (inThread.state !== "available" || !inThread.local) return inThread;
        const environmentId = yield* environment.getEnvironmentId;
        const calls = yield* approvalMachine(environmentId).pipe(
          Effect.flatMap((machine) => machine.list(locator.threadId)),
          Effect.orElseSucceed(() => []),
        );
        const call = calls.find((row) => row.id === locator.approvalId);
        if (call === undefined) return gone("approval_gone", "That approval is no longer held.");
        if (call.state !== "pending")
          return gone("approval_decided", "That approval was already decided.");
        return {
          state: "available",
          locator,
          local: true,
          title: inThread.title ?? call.threadTitle,
        };
      }
      case "openItem": {
        const found = yield* openItems
          .read(locator.itemId)
          .pipe(Effect.orElseSucceed(() => undefined));
        return found === undefined ||
          found.workspace !== workspaceId ||
          locator.workspaceId !== workspaceId
          ? notAvailable
          : { state: "available", locator, local: true, title: found.title };
      }
      case "message":
        return yield* message(workspaceId, locator);
      // These live on the company relay, which answers when the client opens them.
      case "approvalRequest":
      case "ask":
      case "personaRequest":
      case "handoff":
      case "joinRequests":
      case "agentInbox":
        return (yield* company(workspaceId)) === undefined
          ? notAvailable
          : { state: "available", locator, local: false };
    }
  });

  return {
    [NEEDS_LOCATOR_WS_METHODS.waiting]: Effect.fn(function* (input: {
      workspaceId: string;
      parentThreadId: ThreadId;
    }) {
      if (!(yield* personSession)) return [];
      const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => []));
      const ids = index.flatMap((entry) =>
        entry.mayBeLive && entry.lineage.parentThreadId === input.parentThreadId ? [entry.id] : [],
      );
      const scoped = yield* scopedNeedsThreads(input.workspaceId, ids).pipe(
        Effect.provideContext(services),
        Effect.orElseSucceed(() => new Map()),
      );
      return [...scoped.values()].flatMap((thread) => {
        const pending = pendingNeedsRequest(thread);
        return pending === null || thread.lineage.parentThreadId !== input.parentThreadId
          ? []
          : [
              {
                threadId: thread.id,
                title: thread.title,
                updatedAt: DateTime.formatIso(thread.updatedAt),
                kind:
                  "backgroundWait" in pending
                    ? ("wait" as const)
                    : pending.kind === "user_input"
                      ? ("question" as const)
                      : ("approval" as const),
              },
            ];
      });
    }),
    [NEEDS_LOCATOR_WS_METHODS.inWorkspace]: Effect.fn(function* (input: {
      workspaceId: string;
      threadIds: ReadonlyArray<ThreadId>;
    }) {
      if (!(yield* personSession)) return [];
      const scoped = yield* scopedNeedsThreads(input.workspaceId, input.threadIds).pipe(
        Effect.provideContext(services),
        Effect.orElseSucceed(() => new Map<ThreadId, never>()),
      );
      return [...scoped.keys()];
    }),
    [NEEDS_LOCATOR_WS_METHODS.resolve]: (input: {
      readonly workspaceId: string;
      readonly locator: NeedsLocator;
    }) =>
      Effect.flatMap(personSession, (isPerson) =>
        isPerson
          ? resolve(input.workspaceId, input.locator).pipe(Effect.provideContext(services))
          : Effect.fail(
              new NeedsResolveError({
                code: "not_person",
                message: "Only a person can open a Needs you source, from the Hub.",
              }),
            ),
      ),
  };
});
