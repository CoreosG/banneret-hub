import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";

const secondaryFeatures = [
  "boards",
  "maps",
  "needsYou",
  "feed",
  "teamChat",
  "handoffs",
  "reviewRequests",
  "sharedMachines",
  "skills",
  "knowledgeSearch",
  "plugins",
  "workspaceTabs",
  "threadTransfer",
  "worktreeHousekeeping",
  "companySearch",
  "portsPanel",
  "workspaceFileTransfer",
  "health",
  "usageDisplay",
] as const;

export const BanneretFeature = Schema.Literals([
  "orchestrators",
  "pause",
  "leaseTakeover",
  "today",
  "pinnedChats",
  "teamOffice",
  "memory",
  "agentSetupSync",
  "tasksAndLeases",
  "asks",
  "providerIntegrations",
  "more",
  ...secondaryFeatures,
]);
export type BanneretFeature = typeof BanneretFeature.Type;

const moreKeys: ReadonlySet<BanneretFeature> = new Set([
  "teamChat",
  "workspaceTabs",
  "threadTransfer",
  "worktreeHousekeeping",
  "companySearch",
  "portsPanel",
  "workspaceFileTransfer",
]);

export const banneretFeatureDependencies: Partial<
  Readonly<Record<BanneretFeature, ReadonlyArray<BanneretFeature>>>
> = {
  pinnedChats: ["teamChat"],
  asks: ["teamChat"],
  handoffs: ["teamChat", "tasksAndLeases"],
  reviewRequests: ["asks"],
};

export function banneretFeatureEnabled(
  feature: BanneretFeature,
  choice: (key: BanneretFeature) => boolean | undefined,
): boolean {
  return (
    feature !== "agentSetupSync" &&
    (choice(feature) ?? true) &&
    (!moreKeys.has(feature) || (choice("more") ?? true)) &&
    (banneretFeatureDependencies[feature]?.every((dependency) =>
      banneretFeatureEnabled(dependency, choice),
    ) ??
      true)
  );
}

export const banneretFeatureForSection: Readonly<Record<string, BanneretFeature | undefined>> = {
  today: "today",
  needs: "needsYou",
  board: "boards",
  map: "maps",
  feed: "feed",
  team: "teamOffice",
  chat: "teamChat",
  pool: "sharedMachines",
  pool_manage: "sharedMachines",
  health: "health",
  usage: "usageDisplay",
};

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
