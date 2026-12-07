import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import type { ElsewhereOwner } from "./banneretCapabilityOwners.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { CompanyMemoryPolicy, CompanyToolPolicy } from "./banneretThreadSettings.ts";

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
  "tasksAndLeases",
  "asks",
  "providerIntegrations",
  "more",
  ...secondaryFeatures,
]);
export type BanneretFeature = typeof BanneretFeature.Type;

const FeatureLock = Schema.Struct({ enabled: Schema.Boolean });
export const BanneretFeatureLocks = Schema.Struct({
  ...(Object.fromEntries(
    BanneretFeature.literals.map((key) => [key, Schema.optionalKey(FeatureLock)]),
  ) as Record<BanneretFeature, Schema.optionalKey<typeof FeatureLock>>),
  linkedOrchestratorWrites: Schema.optionalKey(FeatureLock),
});
export type BanneretFeatureLocks = typeof BanneretFeatureLocks.Type;
/**
 * The locks plus the company's per-tool rules (`workflow.toolPolicy`) and per-role Memory rules
 * (`workflow.memoryPolicy`), kept together as one policy.
 */
export const BanneretFeaturePolicy = Schema.NullOr(
  BanneretFeatureLocks.mapFields((fields) => ({
    ...fields,
    tools: Schema.optionalKey(CompanyToolPolicy),
    memoryScopes: Schema.optionalKey(CompanyMemoryPolicy),
  })),
);
export type BanneretFeaturePolicy = typeof BanneretFeaturePolicy.Type;

const LockAdvertisement = Schema.Struct({
  expiresAt: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/)),
  ),
  workflow: Schema.Struct({
    featureLocks: BanneretFeatureLocks,
    toolPolicy: Schema.optionalKey(CompanyToolPolicy),
    memoryPolicy: Schema.optionalKey(CompanyMemoryPolicy),
  }),
});
const lockSupport = Schema.decodeUnknownOption(
  Schema.Struct({
    featureSwitchLocks: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodeLocks = Schema.decodeUnknownOption(LockAdvertisement);
/**
 * Deprecated: `featureLocks.workspaceRelayAllow`, the lock older relays used for the Relay row. Off
 * still means Ask first, locked, so a relay that has not moved to `toolPolicy` loosens nothing.
 */
const decodeLegacyRelayAllow = Schema.decodeUnknownOption(
  Schema.Struct({
    workflow: Schema.Struct({
      featureLocks: Schema.Struct({ workspaceRelayAllow: FeatureLock }),
    }),
  }),
);
const legacyRelayLocked = (body: unknown) => {
  const legacy = decodeLegacyRelayAllow(body);
  return legacy._tag === "Some" && !legacy.value.workflow.featureLocks.workspaceRelayAllow.enabled;
};

/** Undefined means unsupported. Null means advertised policy with no readable snapshot. */
export function readBanneretFeaturePolicy(
  body: unknown,
  nowMs: number,
): BanneretFeaturePolicy | undefined {
  const support = lockSupport(body);
  if (support._tag === "None" || support.value.featureSwitchLocks !== true) return undefined;
  const decoded = decodeLocks(body);
  if (decoded._tag === "None") return null;
  const { expiresAt, workflow } = decoded.value;
  if (expiresAt !== undefined) {
    const expiry = DateTime.make(expiresAt);
    if (
      Option.isNone(expiry) ||
      DateTime.formatIso(expiry.value).slice(0, 19) !== expiresAt.slice(0, 19) ||
      DateTime.toEpochMillis(expiry.value) <= nowMs
    )
      return null;
  }
  const tools: CompanyToolPolicy | undefined = legacyRelayLocked(body)
    ? { ...workflow.toolPolicy, relay: { value: "ask", locked: true } }
    : workflow.toolPolicy;
  return {
    ...workflow.featureLocks,
    ...(tools !== undefined && { tools }),
    ...(workflow.memoryPolicy !== undefined && { memoryScopes: workflow.memoryPolicy }),
  };
}

export function banneretFeatureValue(
  feature: BanneretFeature,
  policy: BanneretFeaturePolicy | undefined,
  saved: boolean | undefined,
): boolean | undefined {
  return policy === null ? false : (policy?.[feature]?.enabled ?? saved);
}

export const banneretFeatureDependencies: Partial<
  Readonly<Record<BanneretFeature, ReadonlyArray<BanneretFeature>>>
> = {
  teamChat: ["more"],
  workspaceTabs: ["more"],
  threadTransfer: ["more"],
  worktreeHousekeeping: ["more"],
  companySearch: ["more"],
  portsPanel: ["more"],
  workspaceFileTransfer: ["more"],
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
    (choice(feature) ?? true) &&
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

export function banneretTaskFeatures(
  operation: "boards" | "lease",
  owner: ElsewhereOwner["owner"] | undefined,
): readonly BanneretFeature[] {
  return operation === "boards"
    ? owner === "external"
      ? ["boards", "providerIntegrations", "plugins"]
      : ["boards"]
    : owner === "external"
      ? ["tasksAndLeases", "providerIntegrations", "plugins"]
      : ["tasksAndLeases", "providerIntegrations"];
}

export const banneretProjectBoardFeatures = [
  "boards",
  "tasksAndLeases",
  "providerIntegrations",
] as const satisfies readonly BanneretFeature[];

export const approvalRequestFeatures = [
  "asks",
  "reviewRequests",
  "providerIntegrations",
] as const satisfies readonly BanneretFeature[];

export const banneretNeedSourceFeatures = [
  "health",
  "teamChat",
  "asks",
  "reviewRequests",
  "handoffs",
  "tasksAndLeases",
  "providerIntegrations",
] as const satisfies readonly BanneretFeature[];

export function banneretNeedVisible(
  item: {
    readonly kind: string;
    readonly handoffId?: string | undefined;
    readonly ask?: { readonly kind: string } | undefined;
    readonly chatRead?: unknown;
  },
  enabled: (feature: BanneretFeature) => boolean,
): boolean {
  if (item.chatRead && !enabled("teamChat")) return false;
  if (item.kind === "health") return enabled("health");
  if (item.handoffId || item.kind.startsWith("handoff")) return enabled("handoffs");
  if (item.kind === "review_request" || item.ask?.kind === "review")
    return enabled("reviewRequests");
  if (item.ask || item.kind === "chat_ask" || item.kind === "agent_ask") return enabled("asks");
  if (item.kind.startsWith("lease")) return enabled("tasksAndLeases");
  if (["pr_approval", "waiting_for_approver", "pull_request", "promotion"].includes(item.kind))
    return enabled("providerIntegrations");
  if (item.kind === "agent_inbox")
    return enabled("teamChat") && enabled("asks") && enabled("reviewRequests");
  if (item.kind.startsWith("chat_") || ["mention", "agent_message"].includes(item.kind))
    return enabled("teamChat");
  return true;
}

export const BanneretFeatureChoice = Schema.Struct({
  workspaceId: Schema.NullOr(Schema.String),
  feature: BanneretFeature,
  enabled: Schema.Boolean,
});
export type BanneretFeatureChoice = typeof BanneretFeatureChoice.Type;

export const BanneretFeatureSettings = Schema.Struct({
  choices: Schema.Array(BanneretFeatureChoice),
  policies: Schema.optionalKey(Schema.Record(Schema.String, BanneretFeaturePolicy)),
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
