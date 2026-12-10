// Banneret Hub: what the Proactive watcher reads. Every read is cheap and uses no model: the relay
// feed as already held in memory, the person's own machines, the person's own needs. Machine and task
// state only; nothing here records what a person did.
import {
  backgroundUserWait,
  BanneretFeature,
  banneretNeedVisible,
  type BanneretFeedNeedsItem,
  type OrchestratorWatchTrigger,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { featureEnabled } from "./Features.ts";
import { makeWorkspaceThreadListFilter } from "./workspaceThreadListFilter.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { BanneretRelayFeed } from "./relay/RelayFeed.ts";

/**
 * One thing a check can see. `label` is a fixed description and `ref` an id to look it up by: nothing
 * another person wrote ever reaches the wake note, so none of it can carry instructions.
 */
export interface WatchItem {
  readonly id: string;
  readonly label: string;
  readonly ref?: string | undefined;
  /**
   * False for information that never starts a wake alone: a mention from another owner stays in the
   * inbox (CHAT-03). It still rides along in a wake something else caused.
   */
  readonly wakes: boolean;
}

export interface WatchScope {
  /** The key the orchestrator's designations sit under: `personal` or a company workspace id. */
  readonly key: string;
  /** Absent for Personal. */
  readonly relayOrigin?: string | undefined;
  /** The orchestrator thread the watcher serves. */
  readonly threadId: ThreadId;
}

export interface WatchSourcesShape {
  /**
   * Each asked check's items now, in one read. A check mapped to undefined cannot be read here (it
   * keeps its old state and is never cleared).
   */
  readonly read: (
    scope: WatchScope,
    triggers: ReadonlyArray<OrchestratorWatchTrigger>,
  ) => Effect.Effect<ReadonlyMap<OrchestratorWatchTrigger, ReadonlyArray<WatchItem> | undefined>>;
}

/** Reads nothing: a workspace with no source reports every check as unavailable. */
export class WatchSources extends Context.Reference<WatchSourcesShape>(
  "t3/banneret/OrchestratorWatchSources",
  { defaultValue: () => ({ read: () => Effect.succeed(new Map()) }) },
) {}

const APPROVAL_KINDS = new Set([
  "thread_approval",
  "pr_approval",
  "waiting_for_approver",
  "approval_request",
]);
const ASK_KINDS = new Set(["chat_ask", "agent_ask", "thread_question", "review_question"]);
const MENTION_KINDS = new Set(["mention", "agent_message"]);
/** What each check says about an item, in words the Hub chose. */
const LABELS: Record<OrchestratorWatchTrigger, string> = {
  mentions: "a mention",
  asks: "an ask is waiting",
  approvals: "an approval is waiting",
  failingChecks: "checks are failing on a pull request",
  stuckTasks: "a task is stuck",
  machineState: "a machine is offline",
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** An id that is safe to quote: letters, digits and a few separators, short. Anything else is dropped. */
export const safeRef = (value: string | undefined) =>
  value !== undefined && /^[A-Za-z0-9_.:#@/-]{1,80}$/.test(value) ? value : undefined;
const item = (
  trigger: OrchestratorWatchTrigger,
  id: string,
  wakes = true,
  ref: string | undefined = id,
): WatchItem => ({ id, label: LABELS[trigger], ref: safeRef(ref), wakes });

/**
 * Sorts one person's Needs you items into the three checks they feed. Only the kind and the id are used:
 * no title, goal, ask or message text is read. A mention wakes only when the person's own login sent it.
 */
export const classifyNeeds = (
  items: ReadonlyArray<BanneretFeedNeedsItem>,
  trigger: "mentions" | "asks" | "approvals",
  me: string,
): ReadonlyArray<WatchItem> =>
  items.flatMap((need): WatchItem[] => {
    const isApproval = APPROVAL_KINDS.has(need.kind);
    const isAsk = !isApproval && (need.ask !== undefined || ASK_KINDS.has(need.kind));
    const isMention =
      !isApproval &&
      !isAsk &&
      (MENTION_KINDS.has(need.kind) ||
        (need.chatRead !== undefined && need.kind.startsWith("chat_")));
    if (trigger !== (isApproval ? "approvals" : isAsk ? "asks" : isMention ? "mentions" : null))
      return [];
    return [
      item(
        trigger,
        need.id,
        trigger !== "mentions" || (need.from !== undefined && same(need.from.login, me)),
      ),
    ];
  });

/** What a Personal check reads of one thread on this machine: state only, no text. */
export interface LocalThread {
  readonly id: string;
  /** A request waiting on the person: an approval, or a question. */
  readonly pending: "approval" | "question" | undefined;
  /** The last run failed and the thread is still open. */
  readonly failed: boolean;
  /** Watched pull requests whose checks are failing, by reference. */
  readonly failingPullRequests: ReadonlyArray<string>;
}

export interface LocalMachine {
  readonly id: string;
  readonly reachable: boolean;
}

/**
 * The Personal checks, from this machine's own threads and linked machines. Personal has no chat, so
 * mentions have no source there.
 */
export const classifyLocal = (
  threads: ReadonlyArray<LocalThread>,
  machines: ReadonlyArray<LocalMachine>,
  trigger: OrchestratorWatchTrigger,
): ReadonlyArray<WatchItem> | undefined => {
  switch (trigger) {
    case "mentions":
      return undefined;
    case "approvals":
    case "asks": {
      const wanted = trigger === "approvals" ? "approval" : "question";
      return threads.filter((t) => t.pending === wanted).map((t) => item(trigger, t.id));
    }
    case "stuckTasks":
      return threads.filter((t) => t.failed).map((t) => item(trigger, t.id));
    case "failingChecks":
      return threads.flatMap((t) =>
        t.failingPullRequests.map((pr) => item(trigger, `${t.id}:${pr}`)),
      );
    case "machineState":
      return machines.filter((m) => !m.reachable).map((m) => item(trigger, m.id));
  }
};

/** What each check needs on, besides orchestrators: a company that turns one off is not asked for it. */
const LOCAL_THREAD_LIMIT = 200;

const FEATURES: Record<OrchestratorWatchTrigger, ReadonlyArray<BanneretFeature>> = {
  mentions: ["needsYou", "teamChat"],
  asks: ["needsYou", "asks"],
  approvals: ["needsYou"],
  stuckTasks: ["today"],
  failingChecks: ["boards", "tasksAndLeases"],
  machineState: ["sharedMachines"],
};

export const makeLiveSources = Effect.gen(function* () {
  const feed = yield* BanneretRelayFeed;
  const enrolment = yield* BanneretEnrolment;
  type Items = ReadonlyArray<WatchItem> | undefined;
  const threadService = yield* ThreadManagementService;
  const projects = yield* ProjectService;
  const environment = yield* ServerEnvironment;
  const peerLinks = yield* Effect.serviceOption(PeerLinks);
  const sameWorkspace = yield* makeWorkspaceThreadListFilter;

  /** This machine's own threads in the orchestrator's workspace, and its linked machines. */
  const local = Effect.fn("BanneretWatch.local")(
    function* (caller: ThreadId) {
      const source = yield* threadService.getThreadShell(caller);
      if (!source) return undefined;
      const environmentId = yield* environment.getEnvironmentId;
      const listed = yield* threadService.listProjectThreads({ includeSubagents: false });
      const inScope = yield* sameWorkspace(projects, environmentId, source, listed);
      const shells = yield* Effect.forEach(
        inScope.filter((entry) => entry.id !== caller).slice(0, LOCAL_THREAD_LIMIT),
        (entry) => threadService.getThreadShell(entry.id),
      );
      const threads = shells.flatMap((shell): LocalThread[] => {
        if (!shell || shell.archivedAt !== null) return [];
        const request = shell.pendingRuntimeRequest;
        return [
          {
            id: shell.id,
            pending:
              request !== null
                ? request.kind === "user_input"
                  ? "question"
                  : "approval"
                : backgroundUserWait(shell) === null
                  ? undefined
                  : "question",
            failed: shell.status === "failed" && shell.settledOverride !== "settled",
            failingPullRequests: (shell.pullRequests ?? [])
              .filter(
                (pr) =>
                  pr.watch !== undefined &&
                  pr.snapshot?.state === "open" &&
                  pr.snapshot.checksState === "failing",
              )
              .map((pr) => `${pr.number}@${pr.watch?.headSha ?? ""}`),
          },
        ];
      });
      const links = Option.isNone(peerLinks)
        ? []
        : yield* peerLinks.value.list.pipe(Effect.orElseSucceed(() => []));
      return {
        threads,
        machines: links.map((link) => ({
          id: link.environmentId,
          reachable: link.status === "reachable",
        })),
      };
    },
    Effect.orElseSucceed(() => undefined),
  );

  const readOne = Effect.fn("BanneretWatch.readOne")(function* (
    origin: string,
    me: string,
    trigger: OrchestratorWatchTrigger,
    needs: () => Effect.Effect<ReadonlyArray<BanneretFeedNeedsItem> | undefined>,
    relay: NonNullable<Effect.Success<ReturnType<typeof enrolment.relay>>>,
  ): Effect.fn.Return<Items> {
    switch (trigger) {
      case "mentions":
      case "asks":
      case "approvals": {
        const items = yield* needs();
        return items === undefined ? undefined : classifyNeeds(items, trigger, me);
      }
      case "stuckTasks": {
        const today = yield* feed.today(origin);
        if (!today.joined || today.value === null || today.problem !== undefined) return undefined;
        return today.value.stuck.items
          .filter((stuck) => stuck.owner === undefined || same(stuck.owner.login, me))
          .map((stuck) =>
            item(
              "stuckTasks",
              stuck.task?.id ?? stuck.rules.join(",") + "@" + stuck.since,
              true,
              stuck.task?.id,
            ),
          );
      }
      case "failingChecks": {
        const state = yield* Stream.runHead(feed.events(origin)).pipe(
          Effect.map(Option.getOrUndefined),
        );
        const board = state?.board;
        if (board === undefined || board === null || board.value === null) return undefined;
        const seen = new Set<string>();
        return board.value.boards.flatMap((entry) =>
          (entry.board?.cards ?? []).flatMap((card) => {
            const mine =
              (card.lease !== undefined && same(card.lease.holder.login, me)) ||
              card.assignees.some((person) => same(person.login, me));
            if (!mine) return [];
            return card.prs.flatMap((pr) => {
              const id = `${card.task.id}#${pr.number}@${pr.headSha ?? ""}`;
              if (pr.checks?.state !== "failing" || seen.has(id)) return [];
              seen.add(id);
              return [item("failingChecks", id, true, id)];
            });
          }),
        );
      }
      case "machineState": {
        const page = yield* relay.machines(undefined).pipe(Effect.option);
        if (Option.isNone(page)) return undefined;
        return page.value.items
          .filter(
            (machine) =>
              same(machine.ownerLogin, me) &&
              machine.revokedAt === undefined &&
              !machine.thisMachine &&
              !machine.connected,
          )
          .map((machine) => item("machineState", machine.id));
      }
    }
  });

  const read: WatchSourcesShape["read"] = Effect.fn("BanneretWatch.read")(
    function* (scope, triggers) {
      const result = new Map<OrchestratorWatchTrigger, Items>(
        triggers.map((trigger) => [trigger, undefined]),
      );
      const origin = scope.relayOrigin;
      if (origin === undefined) {
        const world = yield* local(scope.threadId);
        for (const trigger of triggers)
          result.set(
            trigger,
            world === undefined ? undefined : classifyLocal(world.threads, world.machines, trigger),
          );
        return result;
      }
      const relay = yield* enrolment.relay(origin);
      const me = relay === undefined ? undefined : (yield* relay.status).me?.login;
      if (relay === undefined || me === undefined) return result;
      const on = new Map(
        yield* Effect.forEach(BanneretFeature.literals, (key) =>
          Effect.map(featureEnabled(key, origin), (value) => [key, value] as const),
        ),
      );
      if (on.get("orchestrators") === false) return result;
      let cache: ReadonlyArray<BanneretFeedNeedsItem> | undefined | null = null;
      // The three Needs-based checks share one read of the feed.
      const needs = Effect.fn("BanneretWatch.needs")(function* () {
        if (cache !== null) return cache;
        const page = yield* feed.needs(origin, undefined);
        cache =
          !page.joined || page.value === null || page.problem !== undefined
            ? undefined
            : page.value.items.filter((item) =>
                banneretNeedVisible(item, (key) => on.get(key) ?? true),
              );
        return cache;
      });
      for (const trigger of triggers) {
        if (!FEATURES[trigger].every((key) => on.get(key) !== false)) continue;
        result.set(trigger, yield* readOne(origin, me, trigger, needs, relay));
      }
      return result;
    },
    Effect.orElseSucceed(
      () =>
        new Map<OrchestratorWatchTrigger, Items>() as ReadonlyMap<OrchestratorWatchTrigger, Items>,
    ),
  );
  return { read } satisfies WatchSourcesShape;
});
