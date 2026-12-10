import * as S from "effect/Schema";

export const OfficeShare = S.Literals(["hidden", "agents_only", "agents_and_name"]);
export const OfficeSharing = S.Struct({ share: OfficeShare, shareUsage: S.Boolean });
export type OfficeSharing = typeof OfficeSharing.Type;
export const OfficePresence = S.Literals(["available", "focusing", "away", "off"]);
export const officeMeetingUrlValid = (value: string) =>
  URL.canParse(value) &&
  /^https:\/\/[^/@?#\\\s]+(?:[/?#][^\s\\]*)?$/.test(value) &&
  new TextEncoder().encode(value).length <= 300;
export const OfficeEdit = S.Union([
  S.Struct({
    kind: S.Literal("presence"),
    presence: S.optional(OfficePresence),
    status: S.optional(S.NullOr(S.Struct({ text: S.String }))),
  }),
  S.Struct({
    kind: S.Literal("meeting"),
    board: S.NullOr(S.String),
    meetingUrl: S.NullOr(S.String),
  }),
  S.Struct({ kind: S.Literal("sharing"), ...OfficeSharing.fields }),
]);
export type OfficeEdit = typeof OfficeEdit.Type;
export const OfficeHeartbeats = S.Struct({
  asOf: S.String,
  sessions: S.Array(S.Struct({ id: S.String, heardAt: S.String })),
});
export type OfficeHeartbeats = typeof OfficeHeartbeats.Type;

/**
 * Team section flags for the person panel's two controls (PRD-UI-team R9, R13). A relay without a flag
 * offers no such control.
 */
export const TEAM_WAKE_FLAG = "wake";
export const TEAM_USAGE_FLAG = "usage";

const TeamId = S.String.check(S.isPattern(/^[a-zA-Z0-9_-]{1,64}$/));

/** How much of one usage window a person's provider accounts have used. A percentage, never tokens or cost. */
export const TeamUsageWindow = S.Struct({
  /** Open: `claude` and `codex` are known. */
  provider: S.String,
  /** Open: `5h`, `weekly` and `monthly` are known. */
  window: S.String,
  usedPercent: S.Number.check(S.isBetween({ minimum: 0, maximum: 100 })),
  resetsAt: S.NullOr(S.String),
});
export type TeamUsageWindow = typeof TeamUsageWindow.Type;

/**
 * relay-v1 `TeamPersonAgents`, from `GET /team/people/{personId}`. `wake` is present only while the caller
 * may wake that person's main orchestrator; `handleId` is that agent's chat handle.
 */
export const TeamPersonAgents = S.Struct({
  id: TeamId,
  wake: S.optionalKey(S.Struct({ handleId: TeamId })),
  usage: S.optionalKey(S.Array(TeamUsageWindow)),
});
export type TeamPersonAgents = typeof TeamPersonAgents.Type;

export const TeamPersonAction = S.Union([
  S.Struct({ kind: S.Literal("read"), personId: TeamId }),
  /** `key` makes a repeated send one message. */
  S.Struct({ kind: S.Literal("wake"), personId: TeamId, key: TeamId }),
]);
export type TeamPersonAction = typeof TeamPersonAction.Type;

export const TeamPersonResult = S.Union([
  /** Answers `read`. `canWake` false and no `usage` means the panel shows neither control. */
  S.Struct({
    kind: S.Literal("controls"),
    canWake: S.Boolean,
    usage: S.optionalKey(S.Array(TeamUsageWindow)),
  }),
  /** Answers `wake`: the message is with the relay, which delivers it to the agent. */
  S.Struct({ kind: S.Literal("sent") }),
  S.Struct({ kind: S.Literal("refused"), message: S.String, code: S.optionalKey(S.String) }),
]);
export type TeamPersonResult = typeof TeamPersonResult.Type;
