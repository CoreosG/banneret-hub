// Banneret Hub: outside clients read milestones as MCP events. Each event names a thread, so a
// caller gets only events about threads it may discover (agentWorkspaceThreads.ts).
import type { MilestoneEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { MilestoneHub, type MilestoneFollowItem } from "../milestones/MilestoneHub.ts";
import { ThreadDiscovery } from "./agentWorkspaceThreads.ts";

const threadsOf = (event: MilestoneEvent) =>
  [event.threadId, event.parentThreadId].flatMap((id) => (id === null ? [] : [id]));

export const scopedMilestoneHub = Layer.effect(
  MilestoneHub,
  Effect.gen(function* () {
    const hub = yield* MilestoneHub;
    const { discoverableIds } = yield* ThreadDiscovery;
    // Taken when the request is made: a stream's items, or a webhook's, arrive after it ends.
    // Without a caller nothing is shown.
    const allowedFor = Effect.fn("Banneret.milestoneScope")(function* () {
      const caller = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      return (events: ReadonlyArray<MilestoneEvent>) =>
        caller === undefined ? Effect.succeed(events.map(() => false)) : allowed(caller, events);
    });
    const allowed = (caller: McpInvocationScope, events: ReadonlyArray<MilestoneEvent>) =>
      Effect.map(discoverableIds(caller, events.flatMap(threadsOf)), (ids) =>
        events.map((event) => {
          const threads = threadsOf(event);
          // Thread-less events (workflow runs) belong to no workspace a peer link can see.
          return threads.length === 0
            ? caller.thread !== undefined || caller.client?.linked !== true
            : threads.every((id) => ids.has(id));
        }),
      );
    const keep = <A>(items: ReadonlyArray<A>, shown: ReadonlyArray<boolean>) =>
      items.filter((_, index) => shown[index]);
    return MilestoneHub.of({
      ...hub,
      subscribe: Effect.fn("Banneret.scopedMilestones.subscribe")(function* (filter) {
        const shown = yield* allowedFor();
        const events = yield* hub.subscribe(filter);
        return events.pipe(
          Stream.filterEffect((event) => Effect.map(shown([event]), ([ok]) => ok === true)),
        );
      }),
      recent: Effect.fn("Banneret.scopedMilestones.recent")(function* (options) {
        const shown = yield* allowedFor();
        const page = yield* hub.recent(options);
        return { ...page, events: keep(page.events, yield* shown(page.events)) };
      }),
      read: Effect.fn("Banneret.scopedMilestones.read")(function* (options) {
        const shown = yield* allowedFor();
        const page = yield* hub.read(options);
        const visible = yield* shown(page.events.map((item) => item.event));
        return { ...page, events: keep(page.events, visible) };
      }),
      follow: Effect.fn("Banneret.scopedMilestones.follow")(function* (options) {
        const shown = yield* allowedFor();
        const followed = yield* hub.follow(options);
        return {
          ...followed,
          // A hidden milestone still moves the follower's cursor, as a position does.
          items: followed.items.pipe(
            Stream.mapEffect((item): Effect.Effect<MilestoneFollowItem> =>
              item._tag !== "Milestone"
                ? Effect.succeed(item)
                : Effect.map(shown([item.event]), ([ok]) =>
                    ok === true ? item : { _tag: "Position" as const, cursor: item.cursor },
                  ),
            ),
          ),
        };
      }),
    });
  }),
);
