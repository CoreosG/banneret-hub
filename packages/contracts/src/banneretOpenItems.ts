// Banneret Hub: open items, the briefings an orchestrator keeps for its person to answer. They live in
// local state on the machine, for Personal and for each company workspace, and never reach a relay.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const BANNERET_OPEN_ITEM_WS_METHODS = {
  list: "server.banneretOpenItems",
  act: "server.banneretOpenItemAct",
} as const;

export const OpenItemId = Schema.String.check(Schema.isPattern(/^oi_[0-9a-f]{24}$/));
export type OpenItemId = typeof OpenItemId.Type;

export const OpenItemKind = Schema.Literals(["answer", "approve", "decide", "report"]);
export type OpenItemKind = typeof OpenItemKind.Type;

/** `decided_later` keeps the item open; answered, approved and dismissed close it. */
export const OpenItemStatus = Schema.Literals([
  "open",
  "answered",
  "approved",
  "decided_later",
  "dismissed",
]);
export type OpenItemStatus = typeof OpenItemStatus.Type;
export const isOpenItemClosed = (status: OpenItemStatus) =>
  status === "answered" || status === "approved" || status === "dismissed";

const bounded = (max: number) =>
  Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(max)).annotate({
    description: `At most ${max} characters.`,
  });

const OPEN_ITEM_TEXT_MAX = 4000;

/** An option the orchestrator offers. At most one is the recommended one. */
export const OpenItemOptionInput = Schema.Struct({
  label: bounded(200),
  detail: Schema.optionalKey(bounded(1000)),
  recommended: Schema.optionalKey(Schema.Boolean),
});
export type OpenItemOptionInput = typeof OpenItemOptionInput.Type;

/** An option as stored: its id is stable, so a later entry cannot give it to another label. */
export const OpenItemStoredOption = Schema.Struct({
  id: Schema.String,
  ...OpenItemOptionInput.fields,
});

export const OpenItemLink = Schema.Struct({
  title: bounded(200),
  url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S{1,2000}$/)),
});

/** One addition to a briefing. At least one part is present. */
export const OpenItemEntryInput = Schema.Struct({
  happened: Schema.optionalKey(bounded(OPEN_ITEM_TEXT_MAX)),
  findings: Schema.optionalKey(Schema.Array(bounded(1000)).check(Schema.isMaxLength(20))),
  options: Schema.optionalKey(Schema.Array(OpenItemOptionInput).check(Schema.isMaxLength(8))),
  done: Schema.optionalKey(Schema.Array(bounded(500)).check(Schema.isMaxLength(20))),
  links: Schema.optionalKey(Schema.Array(OpenItemLink).check(Schema.isMaxLength(10))),
});
export type OpenItemEntryInput = typeof OpenItemEntryInput.Type;

export const OpenItemEntry = Schema.Struct({
  seq: Schema.Number,
  at: Schema.String,
  ...OpenItemEntryInput.fields,
  options: Schema.optionalKey(Schema.Array(OpenItemStoredOption)),
  /** Older entries folded into this one when a briefing grew past its cap. */
  summarised: Schema.optionalKey(Schema.Boolean),
});
export type OpenItemEntry = typeof OpenItemEntry.Type;

export const OpenItemOption = Schema.Struct({
  /** o1, o2, …: given once, when the option first appears, and kept while its label is offered. */
  id: Schema.String,
  label: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  recommended: Schema.Boolean,
});
export type OpenItemOption = typeof OpenItemOption.Type;

export const OpenItemResolution = Schema.Struct({
  action: Schema.Literals(["answer", "approve", "dismiss"]),
  by: Schema.Literals(["person", "orchestrator"]),
  at: Schema.String,
  text: Schema.optionalKey(Schema.String),
  option: Schema.optionalKey(Schema.String),
});
export type OpenItemResolution = typeof OpenItemResolution.Type;

/** The main orchestrator of the workspace, or the orchestrator of one project. */
export const OpenItemRole = Schema.Literals(["main", "project"]);
export type OpenItemRole = typeof OpenItemRole.Type;

/** What a list shows: one line of the briefing and no options. An open item reads both in full. */
export const OpenItemSummary = Schema.Struct({
  id: OpenItemId,
  /** `personal`, or a company workspace's id. */
  workspace: Schema.String,
  /** The orchestrator thread that raised it. The item belongs to its role, not to this thread. */
  thread: ThreadId,
  role: OpenItemRole,
  /** The project it reports on, when it has one. */
  project: Schema.NullOr(ProjectId),
  title: Schema.String,
  /** The newest thing the briefing says, cut to one line, for a row that isn't open. */
  summary: Schema.optionalKey(Schema.String),
  kind: OpenItemKind,
  status: OpenItemStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** The orchestrator changed it since the person last opened or acted on it. */
  updated: Schema.Boolean,
  /** Changes with every orchestrator update. A decision names the revision the person saw. */
  revision: Schema.Int,
  entries: Schema.Int,
  resolution: Schema.NullOr(OpenItemResolution),
});
export type OpenItemSummary = typeof OpenItemSummary.Type;

export const OpenItem = Schema.Struct({
  ...OpenItemSummary.fields,
  /** The latest options an entry gave. */
  options: Schema.Array(OpenItemOption),
  briefing: Schema.Array(OpenItemEntry),
});
export type OpenItem = typeof OpenItem.Type;

export const OpenItemList = Schema.Struct({
  items: Schema.Array(OpenItemSummary),
  nextCursor: Schema.NullOr(Schema.String),
});
export type OpenItemList = typeof OpenItemList.Type;

export const OpenItemAction = Schema.Literals([
  "open",
  "answer",
  "approve",
  "decideLater",
  "dismiss",
  "reopen",
  "seen",
]);
export type OpenItemAction = typeof OpenItemAction.Type;

export const OpenItemListInput = Schema.Struct({
  workspaceId: Schema.String,
  show: Schema.optionalKey(Schema.Literals(["open", "closed", "all"])),
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type OpenItemListInput = typeof OpenItemListInput.Type;
export const OpenItemActInput = Schema.Struct({
  workspaceId: Schema.String,
  id: OpenItemId,
  action: OpenItemAction,
  /** The revision the person saw. A decision on a changed item is refused. */
  revision: Schema.Int,
  /** The person's answer, or a note with an approval. */
  text: Schema.optionalKey(bounded(OPEN_ITEM_TEXT_MAX)),
  /** The option chosen, by its `id`. */
  option: Schema.optionalKey(Schema.String),
});
export type OpenItemActInput = typeof OpenItemActInput.Type;

export class OpenItemError extends Schema.TaggedError<OpenItemError>()("OpenItemError", {
  code: Schema.Literals([
    "not_person",
    "not_found",
    "closed",
    "stale",
    "invalid",
    "delivery_failed",
    "feature_unavailable",
  ]),
  message: Schema.String,
}) {}

const error = Schema.Union([OpenItemError, EnvironmentAuthorizationError]);

export const banneretOpenItemRpcs = [
  Rpc.make(BANNERET_OPEN_ITEM_WS_METHODS.list, {
    payload: OpenItemListInput,
    success: OpenItemList,
    error,
  }),
  Rpc.make(BANNERET_OPEN_ITEM_WS_METHODS.act, {
    payload: OpenItemActInput,
    success: OpenItem,
    error,
  }),
] as const;
