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

/** What the ask itself names: its board task, its pull request, and pull request links in its context. */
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

const LINK =
  /https?:\/\/([^/\s]+)\/([^\s?#]+?)\/(?:-\/)?(?:pull|pulls|merge_requests)\/(\d+)(?![\d])/gi;

/** The ask's own naming of its work. Links are read as written; nothing is matched by meaning. */
export const askNaming = (ask: Pick<ChatAsk, "taskRef" | "pr" | "context">): AskNaming => {
  const found: NamedPullRequest[] = [];
  const add = (host: string, repo: string, number: number) => {
    if (!found.some((p) => samePullRequest(p, { host, repo, number })))
      found.push({ host, repo, number });
  };
  if (ask.pr) add(ask.pr.host, ask.pr.repo, ask.pr.number);
  for (const match of (ask.context ?? "").matchAll(LINK))
    add(match[1]!, match[2]!, Number(match[3]));
  return { taskRef: ask.taskRef, pullRequests: found };
};

export const samePullRequest = (a: NamedPullRequest, b: NamedPullRequest) =>
  a.number === b.number &&
  a.host.trim().toLowerCase() === b.host.trim().toLowerCase() &&
  a.repo.trim().toLowerCase() === b.repo.trim().toLowerCase();

/** The handle's name in the owner's own words, as the ask card shows it. */
export const handleLabel = (handle: Pick<ChatHandle, "owner" | "shortName" | "claimName">) =>
  handle.owner.login + "/" + (handle.shortName ?? handle.claimName);
