import type { AskRouteView, ChatAsk, ChatHandle, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

/**
 * Which of its own agents answers an ask that names a person. Three fixed rules, no model, and nothing
 * read from a folder or repository: the first rule that finds an agent wins, and the same ask always takes the
 * same route. A paused or unreachable agent counts as not existing. The asker never learns the result.
 */

/** A pull request as the ask names it. */
export interface NamedPullRequest {
  readonly host: string;
  readonly repo: string;
  readonly number: number;
}

/** What the ask itself names in its fields: its board task and its pull request. */
export interface AskNaming {
  readonly taskRef: string | undefined;
  readonly pullRequests: ReadonlyArray<NamedPullRequest>;
}

export type RouteRule = Exclude<NonNullable<AskRouteView["current"]>["why"], "chosen" | "rule">;

export interface Routed {
  readonly thread: ThreadId;
  readonly rule: RouteRule;
}

/** What the rules read. Each answer is a record the Hub already keeps; none reads a folder or repository. */
export interface RouteFacts {
  /** The threads that worked on the named work, in the order the records give them. */
  readonly worked: (named: AskNaming) => Effect.Effect<ReadonlyArray<ThreadId>>;
  /** Whether the thread is an agent that can be asked now: it exists, is reachable and not paused. */
  readonly available: (thread: ThreadId) => Effect.Effect<boolean>;
  /** The orchestrator of the project the thread belongs to, if the records still name it. */
  readonly projectOrchestrator: (thread: ThreadId) => Effect.Effect<ThreadId | undefined>;
  /** The owner's main orchestrator for this workspace. */
  readonly main: Effect.Effect<ThreadId | undefined>;
}

export const routeAsk = Effect.fn("Chat.routeAsk")(function* (named: AskNaming, facts: RouteFacts) {
  const worked = yield* facts.worked(named);
  for (const thread of worked)
    if (yield* facts.available(thread)) return { thread, rule: "worked" } as Routed;
  for (const thread of worked) {
    const project = yield* facts.projectOrchestrator(thread);
    if (project !== undefined && (yield* facts.available(project)))
      return { thread: project, rule: "project" } as Routed;
  }
  const main = yield* facts.main;
  if (main !== undefined && (yield* facts.available(main)))
    return { thread: main, rule: "main" } as Routed;
  return undefined;
});

/**
 * What the ask names in its own fields: the board task and the pull request. The relay checked both against what the
 * asker, the asker's owner and the answering owner may see before it kept the ask. Links in the text are only
 * shown: they are never read, since a link would name work nobody checked.
 */
export const askNaming = (ask: Pick<ChatAsk, "taskRef" | "pr">): AskNaming => ({
  taskRef: ask.taskRef,
  pullRequests: ask.pr ? [{ host: ask.pr.host, repo: ask.pr.repo, number: ask.pr.number }] : [],
});

/**
 * Whether the owner may still change the agent on the card. A rule fixes the route, unless it found none: with no
 * route the owner's own pick is all there is.
 */
export const askRouteChangeable = (
  ask: Pick<ChatAsk, "state" | "byRule" | "to">,
  hasRoute: boolean,
) =>
  ask.state === "waiting_owner" &&
  (!ask.byRule || (ask.to.kind === "routed" && ask.to.handle === undefined && !hasRoute));

export const samePullRequest = (a: NamedPullRequest, b: NamedPullRequest) =>
  a.number === b.number &&
  a.host.trim().toLowerCase() === b.host.trim().toLowerCase() &&
  a.repo.trim().toLowerCase() === b.repo.trim().toLowerCase();

/** The handle's name in the owner's own words, as the ask card shows it. */
export const handleLabel = (handle: Pick<ChatHandle, "owner" | "shortName" | "claimName">) =>
  handle.owner.login + "/" + (handle.shortName ?? handle.claimName);
