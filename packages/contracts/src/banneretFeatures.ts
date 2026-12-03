import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";

export const BanneretFeature = Schema.Literals([
  "orchestrators",
  "pause",
  "leaseTakeover",
  "today",
  "pinnedChats",
  "teamOffice",
]);
export type BanneretFeature = typeof BanneretFeature.Type;

export const BanneretFeatureChoice = Schema.Struct({
  workspaceId: Schema.NullOr(Schema.String),
  feature: BanneretFeature,
  enabled: Schema.Boolean,
});
export type BanneretFeatureChoice = typeof BanneretFeatureChoice.Type;

export const BanneretFeatureSettings = Schema.Struct({
  choices: Schema.Array(BanneretFeatureChoice),
  problem: Schema.optionalKey(Schema.String),
});
export type BanneretFeatureSettings = typeof BanneretFeatureSettings.Type;

export class BanneretFeatureError extends Schema.TaggedError<BanneretFeatureError>()(
  "BanneretFeatureError",
  { message: Schema.String },
) {}

export const banneretFeatureRpcs = [
  Rpc.make("server.banneretFeaturesWatch", {
    stream: true,
    payload: Schema.Struct({}),
    success: BanneretFeatureSettings,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make("server.banneretFeaturesSet", {
    payload: BanneretFeatureChoice,
    success: Schema.Void,
    error: Schema.Union([EnvironmentAuthorizationError, BanneretFeatureError]),
  }),
] as const;
