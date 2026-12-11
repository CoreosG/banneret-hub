// Banneret Hub: where a Needs you item opens. Every item carries a typed locator for its source, so a client opens
// the source itself (a channel at a message, a thread at a question, an approval card, a review) and never a Needs
// you page. The server derives it from what the item holds; the resolve call says whether the source still exists.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";

import { ThreadId } from "./baseSchemas.ts";

const Id = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256));

export const NeedsLocator = Schema.Union([
  /** A mention, message or direct message: its channel, scrolled to the message and highlighting it. */
  Schema.Struct({
    kind: Schema.Literal("message"),
    conversationId: Id,
    threadRootId: Schema.optionalKey(Id),
    seq: Schema.optionalKey(Schema.Int),
  }),
  /** A thread, opened at the question the agent is waiting on. */
  Schema.Struct({
    kind: Schema.Literal("threadQuestion"),
    environmentId: Id,
    threadId: Id,
    questionId: Id,
    /** When the relay raised the item. A question raised after this is not the one the item names. */
    at: Schema.optionalKey(Id),
  }),
  /** An approval card: a thread's own request, or a held exact call on this machine. */
  Schema.Struct({
    kind: Schema.Literal("approval"),
    scope: Schema.Literals(["thread", "call"]),
    environmentId: Id,
    threadId: Id,
    approvalId: Id,
    at: Schema.optionalKey(Id),
  }),
  /** A company approval request, by its fingerprint. */
  Schema.Struct({ kind: Schema.Literal("approvalRequest"), fingerprint: Id }),
  /** A chat ask or review request. */
  Schema.Struct({
    kind: Schema.Literal("ask"),
    askId: Id,
    conversationId: Schema.optionalKey(Id),
  }),
  Schema.Struct({ kind: Schema.Literal("pullRequest"), url: Id }),
  /** A workflow review, which runs in a thread. */
  Schema.Struct({ kind: Schema.Literal("workflowReview"), environmentId: Id, threadId: Id }),
  Schema.Struct({ kind: Schema.Literal("personaRequest"), requestId: Id }),
  Schema.Struct({ kind: Schema.Literal("openItem"), workspaceId: Id, itemId: Id }),
  Schema.Struct({ kind: Schema.Literal("handoff"), handoffId: Id }),
  Schema.Struct({ kind: Schema.Literal("joinRequests"), conversationId: Id }),
  Schema.Struct({ kind: Schema.Literal("agentInbox"), handleId: Id }),
  /** An agent's thread with no question or approval named. */
  Schema.Struct({ kind: Schema.Literal("thread"), environmentId: Id, threadId: Id }),
  Schema.Struct({ kind: Schema.Literal("link"), url: Id }),
  /** The row is its own place: nothing else to open. */
  Schema.Struct({ kind: Schema.Literal("inline") }),
]);
export type NeedsLocator = typeof NeedsLocator.Type;

/**
 * `not_available` is the one answer for a source that is missing, belongs to another workspace, or is not one
 * this person may open here, so a caller cannot tell them apart. The others are said only about a source the
 * caller was first allowed to see.
 */
const NEEDS_UNAVAILABLE_REASONS = [
  "not_available",
  "question_answered",
  "approval_decided",
  "approval_gone",
  "no_source",
] as const;

/** What a client needs to open the source, or why it cannot. An unavailable source offers Dismiss. */
export const NeedsResolution = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    locator: NeedsLocator,
    /** The source lives on this machine; false when another machine holds it. */
    local: Schema.Boolean,
    title: Schema.optionalKey(Schema.String),
    /** For a message: its id, so the client scrolls to it and highlights it. */
    messageId: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("unavailable"),
    reason: Schema.Literals(NEEDS_UNAVAILABLE_REASONS),
    message: Schema.String,
  }),
]);
export type NeedsResolution = typeof NeedsResolution.Type;

export class NeedsResolveError extends Schema.TaggedError<NeedsResolveError>()(
  "NeedsResolveError",
  { code: Schema.Literals(["not_person", "unavailable"]), message: Schema.String },
) {}

export const NEEDS_LOCATOR_WS_METHODS = {
  resolve: "server.banneretNeedsResolve",
  waiting: "server.banneretNeedsWaiting",
  inWorkspace: "server.banneretNeedsInWorkspace",
} as const;

export const banneretNeedsLocatorRpcs = [
  Rpc.make(NEEDS_LOCATOR_WS_METHODS.waiting, {
    payload: Schema.Struct({
      workspaceId: Id,
      parentThreadId: ThreadId,
    }),
    success: Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: Schema.String,
        updatedAt: Schema.String,
        /** `wait` is a background wait only the person can end: the thread has no card to answer. */
        kind: Schema.Literals(["question", "approval", "wait"]),
      }),
    ),
    error: Schema.Union([NeedsResolveError, EnvironmentAuthorizationError]),
  }),
  /** Which of these threads on this machine are the workspace's, settled ones included. */
  Rpc.make(NEEDS_LOCATOR_WS_METHODS.inWorkspace, {
    payload: Schema.Struct({ workspaceId: Id, threadIds: Schema.Array(ThreadId) }),
    success: Schema.Array(ThreadId),
    error: Schema.Union([NeedsResolveError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(NEEDS_LOCATOR_WS_METHODS.resolve, {
    payload: Schema.Struct({ workspaceId: Schema.String, locator: NeedsLocator }),
    success: NeedsResolution,
    error: Schema.Union([NeedsResolveError, EnvironmentAuthorizationError]),
  }),
] as const;
