// Banneret Hub: the private brief an owner gives an agent subscribed to a channel's agent lane. It lives
// in local state on the owner's machine and never reaches the relay, another person, or memory.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";

export const BANNERET_LANE_WS_METHODS = {
  briefs: "server.banneretLaneBriefs",
  setBrief: "server.banneretLaneBriefSet",
  draft: "server.banneretLaneDraft",
} as const;

export const LANE_BRIEF_MAX_CHARACTERS = 600;
export const LANE_DESCRIPTION_MAX_CHARACTERS = 240;

export const BanneretLaneDraftInput = Schema.Struct({
  relayOrigin: Schema.String,
  handleId: Schema.String,
  field: Schema.Literals(["description", "brief"]),
  words: Schema.NonEmptyString.check(Schema.isMaxLength(LANE_BRIEF_MAX_CHARACTERS)),
});
export type BanneretLaneDraftInput = typeof BanneretLaneDraftInput.Type;

export const BanneretLaneBrief = Schema.Struct({
  conversationId: Schema.String,
  handleId: Schema.String,
  brief: Schema.String,
});
export type BanneretLaneBrief = typeof BanneretLaneBrief.Type;

export const BanneretLaneBriefsInput = Schema.Struct({ relayOrigin: Schema.String });
export type BanneretLaneBriefsInput = typeof BanneretLaneBriefsInput.Type;

/** An empty brief removes it. */
export const BanneretLaneBriefSetInput = Schema.Struct({
  relayOrigin: Schema.String,
  conversationId: Schema.String,
  handleId: Schema.String,
  brief: Schema.String.check(Schema.isMaxLength(LANE_BRIEF_MAX_CHARACTERS)),
});
export type BanneretLaneBriefSetInput = typeof BanneretLaneBriefSetInput.Type;

export class BanneretLaneError extends Schema.TaggedError<BanneretLaneError>()(
  "BanneretLaneError",
  {
    code: Schema.Literals([
      "not_person",
      "not_enrolled",
      "secret",
      "lane_unavailable",
      "not_local",
      "draft_unavailable",
    ]),
    message: Schema.String,
  },
) {}

const error = Schema.Union([BanneretLaneError, EnvironmentAuthorizationError]);

export const banneretLaneRpcs = [
  Rpc.make(BANNERET_LANE_WS_METHODS.briefs, {
    payload: BanneretLaneBriefsInput,
    success: Schema.Array(BanneretLaneBrief),
    error,
  }),
  Rpc.make(BANNERET_LANE_WS_METHODS.setBrief, {
    payload: BanneretLaneBriefSetInput,
    success: Schema.Void,
    error,
  }),
  Rpc.make(BANNERET_LANE_WS_METHODS.draft, {
    payload: BanneretLaneDraftInput,
    success: Schema.String,
    error,
  }),
] as const;
