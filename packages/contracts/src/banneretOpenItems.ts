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

export const OpenItemKind = Schema.Literals(["answer", "approve", "decide"]);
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
});
export type OpenItemEntry = typeof OpenItemEntry.Type;

export const OpenItemOption = Schema.Struct({
  /** o1, o2, … by position in the current options. */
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

export const OpenItem = Schema.Struct({
  id: OpenItemId,
  /** `personal`, or a company workspace's id. */
  workspace: Schema.String,
  /** The orchestrator thread that raised it, and that receives the person's choice. */
  thread: ThreadId,
  /** The project it reports on, when it has one. */
  project: Schema.NullOr(ProjectId),
  title: Schema.String,
  kind: OpenItemKind,
  status: OpenItemStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** The orchestrator changed it since the person last opened or acted on it. */
  updated: Schema.Boolean,
  /** The latest options an entry gave. */
  options: Schema.Array(OpenItemOption),
  briefing: Schema.Array(OpenItemEntry),
  resolution: Schema.NullOr(OpenItemResolution),
});
export type OpenItem = typeof OpenItem.Type;

export const OpenItemList = Schema.Struct({ items: Schema.Array(OpenItem) });
export type OpenItemList = typeof OpenItemList.Type;

export const OpenItemAction = Schema.Literals([
  "answer",
  "approve",
  "decideLater",
  "dismiss",
  "reopen",
  "seen",
]);
export type OpenItemAction = typeof OpenItemAction.Type;

export const OpenItemListInput = Schema.Struct({ workspaceId: Schema.String });
export const OpenItemActInput = Schema.Struct({
  workspaceId: Schema.String,
  id: OpenItemId,
  action: OpenItemAction,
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
