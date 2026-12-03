import * as Schema from "effect/Schema";

export const CHAT_LIMITS_FLAG = "configurable_limits";
export const CHAT_POLICY_FLAG = "chat_policy";
export const CHAT_ANSWER_MODE_FLAG = "agent_ask_answer_mode";

export const ChatAnswerMode = Schema.Literals(["read_only", "owner_policy"]);
export type ChatAnswerMode = typeof ChatAnswerMode.Type;
export const EffectiveChatAnswerMode = Schema.Struct({
  mode: ChatAnswerMode,
  source: Schema.Literals(["company", "owner"]),
});
export type EffectiveChatAnswerMode = typeof EffectiveChatAnswerMode.Type;

const count = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 1, maximum }));
export const ConfigurableChatLimits = Schema.Struct({
  maxTextBytes: count(1024 * 1024),
  maxChannels: count(1000),
  maxManagers: count(499),
  maxChannelMembers: count(500),
  rate: Schema.Struct({
    postsPerMinute: count(60),
    postsPerHour: count(720),
    openAsks: count(32),
    hopCap: count(16),
    pairPerMinute: count(120),
    agentAsks: Schema.Struct({
      sameQuestion: count(20),
      declineCooloffSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  }),
});
export type ConfigurableChatLimits = typeof ConfigurableChatLimits.Type;
export const decodeConfigurableChatLimits = Schema.decodeUnknownSync(ConfigurableChatLimits);

export const ChatReviewPolicy = Schema.Struct({
  sameOwner: Schema.optionalKey(Schema.Literals(["allow", "warn", "refuse"])),
  severities: Schema.Array(Schema.NonEmptyString),
  maxRounds: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
export type ChatReviewPolicy = typeof ChatReviewPolicy.Type;

export const ChatReviewFinding = Schema.Struct({
  text: Schema.NonEmptyString,
  severity: Schema.optionalKey(Schema.NonEmptyString),
});
