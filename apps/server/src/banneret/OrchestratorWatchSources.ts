// Banneret Hub: what the Proactive watcher reads. Every read is cheap and uses no model: the relay
// feed as already held in memory, the person's own machines, the person's own needs. Machine and task
// state only; nothing here records what a person did.
import {
  banneretNeedVisible,
  type BanneretFeedNeedsItem,
  type OrchestratorWatchTrigger,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AGENT_NEEDS_KINDS } from "./agents/handlers.ts";
import { featureEnabled } from "./Features.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { BanneretRelayFeed } from "./relay/RelayFeed.ts";

/** One thing a check can see. `label` is safe to show an agent. */
export interface WatchItem {
  readonly id: string;
  readonly label: string;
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
}

export interface WatchSourcesShape {
  /** The items now, or undefined when this check cannot be read here (kept as it was, never cleared). */
  readonly read: (
    scope: WatchScope,
    trigger: OrchestratorWatchTrigger,
  ) => Effect.Effect<ReadonlyArray<WatchItem> | undefined>;
}

/** Reads nothing: a workspace with no source reports every check as unavailable. */
export class WatchSources extends Context.Reference<WatchSourcesShape>(
  "t3/banneret/OrchestratorWatchSources",
  { defaultValue: () => ({ read: () => Effect.undefined }) },
) {}

const APPROVAL_KINDS = new Set([
  "thread_approval",
  "pr_approval",
  "waiting_for_approver",
  "approval_request",
]);
const ASK_KINDS = new Set(["chat_ask", "agent_ask", "thread_question", "review_question"]);
const MENTION_KINDS = new Set(["mention", "agent_message"]);
const generic = {
  mentions: "a mention",
  asks: "an ask",
  approvals: "an approval",
} as const;
const clip = (text: string) => (text.length > 80 ? text.slice(0, 79) + "…" : text);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Sorts one person's Needs you items into the three checks they feed. Text another person wrote
 * (`goal`, `ask`, a message) is never read; a title shows only where `banneret_needs` shows it to an
 * agent. A mention wakes only when the person's own login sent it.
 */
export const classifyNeeds = (
  items: ReadonlyArray<BanneretFeedNeedsItem>,
  trigger: "mentions" | "asks" | "approvals",
  me: string,
): ReadonlyArray<WatchItem> =>
  items.flatMap((item): WatchItem[] => {
    const isApproval = APPROVAL_KINDS.has(item.kind);
    const isAsk = !isApproval && (item.ask !== undefined || ASK_KINDS.has(item.kind));
    const isMention =
      !isApproval &&
      !isAsk &&
      (MENTION_KINDS.has(item.kind) ||
        (item.chatRead !== undefined && item.kind.startsWith("chat_")));
    if (trigger !== (isApproval ? "approvals" : isAsk ? "asks" : isMention ? "mentions" : null))
      return [];
    const shown = AGENT_NEEDS_KINDS.has(item.kind) && item.chatRead === undefined;
    return [
      {
        id: item.id,
        label: shown ? clip(item.title) : generic[trigger],
        wakes: trigger !== "mentions" || (item.from !== undefined && same(item.from.login, me)),
      },
    ];
  });

export const makeLiveSources = Effect.gen(function* () {
  const feed = yield* BanneretRelayFeed;
  const enrolment = yield* BanneretEnrolment;
  const read: WatchSourcesShape["read"] = Effect.fn("BanneretWatch.read")(
    function* (scope, trigger) {
      const origin = scope.relayOrigin;
      if (origin === undefined) return undefined;
      const relay = yield* enrolment.relay(origin);
      if (relay === undefined) return undefined;
      const me = (yield* relay.status).me?.login;
      if (me === undefined) return undefined;
      switch (trigger) {
        case "mentions":
        case "asks":
        case "approvals": {
          const needs = yield* feed.needs(origin, undefined);
          if (!needs.joined || needs.value === null || needs.problem !== undefined)
            return undefined;
          const enabled = yield* Effect.forEach(
            ["teamChat", "asks", "reviewRequests", "handoffs", "tasksAndLeases"] as const,
            (key) => Effect.map(featureEnabled(key, origin), (on) => [key, on] as const),
          );
          const on = new Map(enabled);
          return classifyNeeds(
            needs.value.items.filter((item) =>
              banneretNeedVisible(item, (key) => on.get(key as never) ?? true),
            ),
            trigger,
            me,
          );
        }
        case "stuckTasks": {
          const today = yield* feed.today(origin);
          if (!today.joined || today.value === null || today.problem !== undefined)
            return undefined;
          return today.value.stuck.items
            .filter((item) => item.owner === undefined || same(item.owner.login, me))
            .map((item) => ({
              id: item.task?.id ?? item.rules.join(",") + "@" + item.since,
              label: clip(
                "stuck: " +
                  (item.task?.title ??
                    item.subject?.repo ??
                    item.subject?.job?.name ??
                    item.subject?.run?.name ??
                    "a job"),
              ),
              wakes: true,
            }));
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
                return [{ id, label: clip(`checks failing: ${card.task.title}`), wakes: true }];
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
            .map((machine) => ({
              id: machine.id,
              label: clip(`machine offline: ${machine.label}`),
              wakes: true,
            }));
        }
      }
    },
    Effect.orElseSucceed(() => undefined),
  );
  return { read } satisfies WatchSourcesShape;
});
