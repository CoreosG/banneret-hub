// Banneret Hub: the proposal funnel (docs/hub/map/memory.md#the-proposal-funnel). A chat's proposal is
// a candidate at its orchestrator, which drops, merges, rewrites or forwards it; only the person confirms.
// A repeated correction goes straight to the queue. Repeats are found by a memory model, else `sameRule`.
import {
  type EnvironmentId,
  noteBoxes,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
// oxlint-disable effecttsgo/node-builtin-import -- names a key for a note.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { featureEnabled } from "../Features.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { threadWorkspace } from "../plugins/workspace.ts";
import { memoryAccess, unavailable } from "./access.ts";
import { safeMemoryPayload } from "./files.ts";
import type { agentAccess } from "./agentAccess.ts";
import type { Candidate, ChainStep, NoteStore, Proposal } from "./store.ts";

type Raw = Effect.Success<ReturnType<typeof memoryAccess>>;
type Agent = Effect.Success<ReturnType<typeof agentAccess>>;
type Body = Omit<Proposal, "origin" | "projectId">;

const isMcpFailure = Schema.is(OrchestratorMcpFailure);

export type Route =
  | { readonly kind: "own"; readonly step: ChainStep }
  | {
      readonly kind: "candidate";
      /** The orchestrator's role: held candidates follow it when the role is given to another thread. */
      readonly holderKey: string;
      readonly holder: ThreadId;
      readonly holderTitle: string;
      readonly step: ChainStep;
      readonly projectId: string;
    }
  | { readonly kind: "none" };

/** What holds a candidate: the main orchestrator, or one project's orchestrator, not a thread. */
export const roleKey = (main: boolean, projectId: string) =>
  main ? "main" : `project:${projectId}`;

/** Where a thread's proposals go: its own queue entry, a candidate at its orchestrator, or nowhere. */
export const funnelRoute = Effect.fn("BanneretMemory.funnelRoute")(
  function* (thread: ThreadId, environment: EnvironmentId) {
    const threads = yield* ThreadManagementService;
    const shell = yield* threads.getThreadShell(thread);
    if (!shell) return yield* unavailable();
    const found = yield* threadWorkspace(thread, shell.projectId, environment);
    if (!found) return yield* unavailable();
    const title = shell.title ?? "Untitled thread";
    if (found.orchestrator)
      return {
        kind: "own",
        step: { role: found.main ? "main" : "projectOrchestrator", threadId: thread, title },
      } satisfies Route;
    const origin: ChainStep = {
      role:
        shell.lineage.relationshipToParent === "subagent" || shell.delegatedFrom != null
          ? "subagent"
          : "chat",
      threadId: thread,
      title,
    };
    const enabled = yield* featureEnabled(
      "orchestrators",
      found.owner?.relay?.origin,
      found.owner?.id,
    );
    const roles = enabled ? (yield* readDesignations)[found.owner?.id ?? PERSONAL_KEY] : undefined;
    const projectLead = roles?.projects[shell.projectId];
    const holder = projectLead ?? roles?.main;
    if (!holder) return { kind: "none" } satisfies Route;
    const holderShell = yield* threads.getThreadShell(holder);
    return {
      kind: "candidate",
      holderKey: roleKey(projectLead === undefined, shell.projectId),
      holder,
      holderTitle: holderShell?.title ?? "Orchestrator",
      step: origin,
      projectId: shell.projectId,
    } satisfies Route;
  },
  Effect.mapError((error) => (isMcpFailure(error) ? error : unavailable())),
);

/** A fresh key for a proposal the Hub names itself (a skill, a captured note). */
export const newNoteKey = (prefix: string) => `${prefix}-${NodeCrypto.randomUUID()}`;

export const noOrchestrator =
  "No orchestrator is set up for this chat, so nothing was proposed. Ask your person to set up an orchestrator.";

const originOf = (chain: readonly ChainStep[]) => ({
  threadId: chain[0]!.threadId as ThreadId,
  title: chain[0]!.title,
});

interface RepeatJudge {
  /** The provider driver the chat runs on, resolved by the server; undefined when it is not known. */
  readonly driverOf: (thread: ThreadId) => Effect.Effect<string | undefined>;
  readonly judge: (
    thread: ThreadId,
    text: string,
    existing: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, boolean> | undefined>;
}
let repeatJudge: RepeatJudge | undefined;
/** Installed by the memory watcher; the funnel itself needs no provider. */
export const installRepeatJudge = (judge: RepeatJudge) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      repeatJudge = judge;
    }),
    () =>
      Effect.sync(() => {
        if (repeatJudge === judge) repeatJudge = undefined;
      }),
  );

/**
 * A memory model's verdict on which existing wording is the same rule, or undefined when none is asked. Nothing
 * reaches a model unless it passed the secret scan, and only wording the proposing chat may see is sent.
 */
const judgeRepeats = Effect.fn("BanneretMemory.judgeRepeats")(
  function* (raw: Raw, route: Extract<Route, { kind: "candidate" }>, body: Body) {
    const judge = repeatJudge;
    if (!judge) return undefined;
    const scan = yield* raw.secretScan;
    if (!safeMemoryPayload(body.text, scan)) return undefined;
    const thread = ThreadId.make(route.step.threadId);
    const driver = yield* judge.driverOf(thread);
    const existing = yield* raw.open((store) =>
      store.comparableTexts(route.holderKey, {
        scope: body.scope,
        projectId: route.projectId,
        driver,
      }),
    );
    return yield* judge.judge(
      thread,
      body.text,
      existing.filter((text) => safeMemoryPayload(text, scan)),
    );
  },
  Effect.orElseSucceed(() => undefined),
);

/** Writes a proposal into the store of its layer and puts it in the review queue. */
export const materialize = <A>(
  raw: Raw,
  item: {
    readonly body: Body;
    readonly chain: readonly ChainStep[];
    readonly seen: number;
    readonly reason: string;
    readonly kind: "candidate" | "own";
    readonly projectId?: string | undefined;
    /** The turn that raised it, for a note the person finds in their timeline. */
    readonly turn?: string | undefined;
  },
  after?: (store: NoteStore) => A,
) => {
  const write = (store: NoteStore) => {
    store.propose({
      ...item.body,
      origin: { ...originOf(item.chain), ...(item.turn ? { turn: item.turn } : {}) },
      projectId: item.projectId,
    });
    store.queueItem({
      key: item.body.key,
      chain: item.chain,
      seen: item.seen,
      reason: item.reason,
      kind: item.kind,
    });
    return after?.(store);
  };
  // The Personal store is written as the person's own view: the proposal is theirs to review.
  return item.body.scope === "personal"
    ? raw.openPersonal(write, undefined, false)
    : raw.open(write);
};

/**
 * A proposal from a thread. An orchestrator's own goes straight to the queue; anyone else's becomes a
 * candidate held by the orchestrator above, and nothing is shown to the person yet.
 */
export const propose = Effect.fn("BanneretMemory.funnelPropose")(function* (
  raw: Raw,
  route: Route,
  body: Body,
  turn?: string,
) {
  if (route.kind === "none") return { status: "none" as const };
  if (route.kind === "own") {
    yield* materialize(raw, {
      body,
      chain: [route.step],
      seen: 1,
      reason: "Proposed by the orchestrator.",
      kind: "own",
      turn,
    });
    return { status: "queued" as const, key: body.key };
  }
  // A memory model finds the repeats when one can answer; otherwise the word-overlap check does (S15).
  const verdicts = yield* judgeRepeats(raw, route, body);
  const raised = yield* raw.open((store) =>
    store.raiseCandidate({
      holder: route.holderKey,
      proposal: body,
      chain: [route.step],
      projectId: route.projectId,
      turn,
      verdicts,
    }),
  );
  return { status: "sent" as const, key: raised.key, to: route.holderTitle };
});

/** A one-line reason, as the queue shows it. */
const oneLine = (reason: string | undefined, fallback: string) =>
  (reason?.replace(/\s+/g, " ").trim() || fallback).slice(0, 200);

export interface Triage {
  readonly action: "list" | "drop" | "merge" | "rewrite" | "forward";
  readonly key?: string | undefined;
  readonly reason?: string | undefined;
  readonly into?: string | undefined;
  readonly text?: string | undefined;
  readonly box?: "project" | "workspace" | "personal" | undefined;
}

const shown = (c: Candidate) => ({
  key: c.key,
  ...(c.reason ? { note: c.reason } : {}),
  text: c.text,
  kind: c.kind,
  box: c.scope,
  why: c.why ?? "",
  seen: c.seen,
  from: c.chain.map((step) => `${step.role}: ${step.title}`),
});

/**
 * An orchestrator's triage of the candidates it holds. It can drop, merge, rewrite and forward; it can
 * never confirm, edit a note into place or remove one, and it cannot drop a repeated correction.
 */
export const triage = Effect.fn("BanneretMemory.triage")(function* (
  raw: Raw,
  agent: Agent,
  /** The orchestrator's thread and title (as a forwarded item's chain names it) and its role key. */
  self: { readonly thread: ThreadId; readonly title: string; readonly holder: string },
  input: Triage,
) {
  if (!agent.orchestrator) return yield* refuse("Only an orchestrator triages candidates.");
  const holder = self.holder;
  yield* recoverForwards(raw);
  if (input.action === "list")
    return {
      candidates: (yield* raw.open((s) => s.heldCandidates(holder))).map(shown),
    };
  const key = input.key;
  if (!key) return yield* refuse("Name the candidate with `key`.");
  const held = yield* raw.open((s) => s.isHeld(key, holder));
  if (!held) {
    const queued = yield* raw.open((s) => s.isQueued(key));
    const person = queued || (yield* raw.openPersonal((s) => s.isQueued(key), undefined, false));
    return yield* refuse(
      person
        ? "That item is already in the review queue, and only the person can confirm, edit or remove it. A repeated correction can be merged into, never dropped."
        : "That is not a candidate you are holding.",
    );
  }
  switch (input.action) {
    case "drop": {
      if (!input.reason?.trim()) return yield* refuse("Give a one-line reason for dropping it.");
      yield* raw.open((s) => s.dropCandidate(key, holder, oneLine(input.reason, "")));
      return { key, status: "dropped" as const };
    }
    case "rewrite": {
      if (!input.text?.trim()) return yield* refuse("Give the new wording in `text`.");
      yield* raw.open((s) => s.rewriteCandidate(key, holder, input.text!));
      return { key, status: "rewritten" as const };
    }
    case "merge": {
      const into = input.into;
      if (!into) return yield* refuse("Name the item to merge into with `into`.");
      const here = yield* raw.open((s) => s.isHeld(into, holder) || s.isQueued(into));
      if (here) yield* raw.open((s) => s.mergeCandidate(key, holder, into));
      else if (yield* raw.openPersonal((s) => s.isQueued(into), undefined, false)) {
        const candidate = yield* raw.open((s) => s.candidate(key, holder));
        yield* raw.openPersonal(
          (s) => s.joinQueued(into, candidate.chain, candidate.seen),
          undefined,
          false,
        );
        yield* raw.open((s) => s.finishForward(key));
      } else return yield* refuse("There is no such item to merge into.");
      return { key, status: "merged" as const, into };
    }
    case "forward": {
      const candidate = yield* raw.open((s) => s.candidate(key, holder));
      // The layer is the sender's unless the orchestrator moves it to a layer it ticked itself.
      const ticked = noteBoxes(agent.boxes);
      if (input.box !== undefined && !ticked.includes(input.box))
        return yield* refuse(
          `Refused: ${input.box} is not ticked for you. Ticked note boxes: ${ticked.join(", ") || "none"}.`,
        );
      const role = agent.main ? ("main" as const) : ("projectOrchestrator" as const);
      yield* forwardCandidate(raw, {
        candidate,
        from: "held",
        holder,
        chain: [...candidate.chain, { role, threadId: self.thread, title: self.title }],
        reason: oneLine(input.reason, "Worth the person's time."),
        scope: input.box ?? candidate.scope,
      }).pipe(
        Effect.catchCause(() =>
          refuse(
            "That candidate changed since you read it, so nothing was forwarded. List it again.",
          ),
        ),
      );
      return { key, status: "forwarded" as const, to: "the review queue" };
    }
    // Confirming, editing a note into place and removing one are the person's alone.
    default:
      return yield* refuse("Only the person confirms, edits or removes a note.");
  }
});

/**
 * Sends a candidate to the review queue, once, if the state and version it was read at still hold.
 * Into the Personal store it is claim, idempotent write, clear, behind a durable `forwarding` marker
 * that a restart finishes, so the item ends up in exactly one place.
 */
export const forwardCandidate = Effect.fn("BanneretMemory.forwardCandidate")(function* (
  raw: Raw,
  input: {
    readonly candidate: Candidate;
    readonly from: "held" | "dropped";
    /** The orchestrator's role key; undefined when the person restores one. */
    readonly holder?: string | undefined;
    readonly chain: readonly ChainStep[];
    readonly reason: string;
    readonly scope: Proposal["scope"];
  },
) {
  const claim = {
    key: input.candidate.key,
    from: input.from,
    version: input.candidate.version,
    holder: input.holder,
    chain: input.chain,
    reason: input.reason,
    scope: input.scope,
  };
  if (input.scope !== "personal") return yield* raw.open((s) => s.forwardHere(claim));
  const claimed = yield* raw.open((s) => s.claimForward(claim));
  yield* raw.openPersonal((s) => s.acceptForwarded(claimed), undefined, false);
  yield* raw.open((s) => s.finishForward(claimed.key));
  return claimed;
});

/** Finishes forwards a restart interrupted between the claim and the clear. */
export const recoverForwards = Effect.fn("BanneretMemory.recoverForwards")(function* (raw: Raw) {
  for (const claimed of yield* raw.open((s) => s.pendingForwards())) {
    if (claimed.scope === "personal")
      yield* raw.openPersonal((s) => s.acceptForwarded(claimed), undefined, false);
    else yield* raw.open((s) => s.acceptForwarded(claimed));
    yield* raw.open((s) => s.finishForward(claimed.key));
  }
});

const refuse = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message }));
