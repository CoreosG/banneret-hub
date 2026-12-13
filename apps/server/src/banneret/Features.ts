import {
  BanneretFeatureChoice,
  banneretFeatureEnabled,
  banneretFeatureValue,
  BanneretFeatureError,
  type BanneretFeature,
  type BanneretFeatureSettings,
  type CompanyMemoryPolicy,
  type CompanyToolPolicy,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../config.ts";
import {
  BanneretEnrolment,
  configuredPoolHostId,
  enterpriseWorkspaceId,
  poolResources,
} from "./relay/Enrolment.ts";
import * as Workspaces from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

const StoredChoice = BanneretFeatureChoice.mapFields((fields) => ({
  ...fields,
  memberId: Schema.NullOr(Schema.String),
}));
type StoredChoice = typeof StoredChoice.Type;
const File = Schema.fromJsonString(Schema.Array(StoredChoice));
const encodeFile = Schema.encodeEffect(File);

export interface FeatureService {
  readonly enabled: (
    feature: BanneretFeature,
    origin?: string,
    localWorkspaceId?: string,
  ) => Effect.Effect<boolean>;
  /** The company's per-tool rules: undefined without any, null while its policy is unreadable. */
  readonly toolPolicy: (
    origin?: string,
    localWorkspaceId?: string,
  ) => Effect.Effect<CompanyToolPolicy | null | undefined>;
  /** The company's per-role Memory rules: undefined without any, null while its policy is unreadable. */
  readonly memoryPolicy: (
    origin?: string,
    localWorkspaceId?: string,
  ) => Effect.Effect<CompanyMemoryPolicy | null | undefined>;
  /**
   * Whether the company that provides this pool host leaves the feature unlocked. That company is the
   * one joined company whose relay lists this host in its pool; without exactly one, the answer is no.
   */
  readonly hostAllows: (feature: BanneretFeature) => Effect.Effect<boolean>;
  readonly set: (choice: BanneretFeatureChoice) => Effect.Effect<void, BanneretFeatureError>;
  readonly watch: Stream.Stream<BanneretFeatureSettings>;
  readonly changes: Stream.Stream<void>;
}

export class Features extends Context.Reference<FeatureService>("t3/banneret/Features", {
  defaultValue: () => ({
    enabled: (feature) => Effect.succeed(banneretFeatureEnabled(feature, () => undefined)),
    toolPolicy: () => Effect.undefined,
    memoryPolicy: () => Effect.undefined,
    hostAllows: () => Effect.succeed(false),
    set: () =>
      Effect.fail(new BanneretFeatureError({ message: "Feature settings are unavailable." })),
    watch: Stream.make({ choices: [] }),
    changes: Stream.concat(Stream.make(undefined), Stream.never),
  }),
}) {}

export const featureEnabled = (
  feature: BanneretFeature,
  origin?: string,
  localWorkspaceId?: string,
) => Effect.flatMap(Features, (service) => service.enabled(feature, origin, localWorkspaceId));

export const machineFeatureEnabled = Effect.fn("BanneretFeatures.forMachine")(
  function* (feature: "portsPanel" | "worktreeHousekeeping", workspaceId?: string | null) {
    if (workspaceId == null) return yield* featureEnabled(feature);
    const workspaces = yield* Workspaces.readForMemory;
    const workspace = workspaces.find((entry) => entry.id === workspaceId && !entry.deleted);
    return (
      workspace !== undefined &&
      (yield* featureEnabled(feature, workspace.relay?.origin, workspace.id))
    );
  },
  Effect.orElseSucceed(() => false),
);

/**
 * A company workspace's enrolment and feature policy, found by relay origin or else by workspace id.
 * The policy is `null` when it cannot be read, which includes a damaged saved join: that one reports
 * "not joined", and would otherwise read as a company with no rules.
 */
export const readCompanyPolicy = Effect.fn("BanneretFeatures.companyPolicy")(function* (
  origin?: string,
  localWorkspaceId?: string,
) {
  const enrolment = yield* BanneretEnrolment;
  const view =
    origin !== undefined
      ? yield* enrolment.status(origin)
      : localWorkspaceId !== undefined
        ? (yield* enrolment.list).find((entry) => entry.workspaceId === localWorkspaceId)
        : undefined;
  const id = origin !== undefined ? enterpriseWorkspaceId(origin) : localWorkspaceId;
  const damaged = id !== undefined && (yield* enrolment.unreadableWorkspaces).includes(id);
  return { view, damaged, policy: damaged ? null : view?.featurePolicy };
});

export const unavailableMessage = "feature_unavailable: This feature is off in this workspace.";

const toolFeatureRules: ReadonlyArray<readonly [RegExp, readonly BanneretFeature[]]> = [
  [/^banneret_skills_propose$/, ["skills", "memory"]],
  [/^(skill:\/\/|banneret_skills_)/, ["skills"]],
  [/^banneret_memory_/, ["memory"]],
  [/^banneret_kb_search$/, ["knowledgeSearch"]],
  [/^banneret_board$/, ["boards"]],
  [/^banneret_needs$/, ["needsYou"]],
  [/^banneret_task$/, ["tasksAndLeases"]],
  [/^(banneret_lease_|tasks_)/, ["tasksAndLeases", "providerIntegrations"]],
  [/^banneret_sandbox_request$/, ["sharedMachines"]],
  [/^banneret_handoff_/, ["handoffs"]],
  [/^(banneret_chat_ask|banneret_agent_(ask|answer))$/, ["asks"]],
  [/^banneret_chat_search$/, ["teamChat", "companySearch"]],
  [/^banneret_chat_/, ["teamChat"]],
  [/^banneret_thread_move$/, ["threadTransfer"]],
  [/^banneret_usage_switch$/, ["orchestrators"]],
];

export const toolFeatures = (name: string): readonly BanneretFeature[] =>
  toolFeatureRules.find(([pattern]) => pattern.test(name))?.[1] ?? [];

export const toolFeatureKeys = new Set(toolFeatureRules.flatMap(([, keys]) => keys));

export const toolsFeatureEnabled = (name: string, origin?: string, localWorkspaceId?: string) =>
  Effect.forEach(toolFeatures(name), (key) => featureEnabled(key, origin, localWorkspaceId)).pipe(
    Effect.map((values) => values.every(Boolean)),
  );

export const layer = Layer.effect(
  Features,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const random = yield* SecureRandom.SecureRandom;
    const { stateDir } = yield* ServerConfig;
    const enrolment = yield* BanneretEnrolment;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof Workspaces.list>>>();
    const file = path.join(stateDir, "banneret", "features.json");
    const lock = yield* Semaphore.make(1);
    const changed = yield* PubSub.sliding<void>(1);
    const loaded = yield* fs.readFileString(file).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(File)),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed<ReadonlyArray<StoredChoice>>([]),
      ),
      Effect.result,
    );
    let choices = Result.isSuccess(loaded) ? loaded.success : [];
    let problem: string | undefined;
    let needsBackup = Result.isFailure(loaded) && loaded.failure._tag === "SchemaError";
    const backUp = random.uuidV4().pipe(
      Effect.flatMap((id) => fs.rename(file, file + ".unreadable-" + id)),
      Effect.tap(() =>
        Effect.sync(() => {
          needsBackup = false;
        }),
      ),
    );
    if (Result.isFailure(loaded)) {
      if (needsBackup) yield* Effect.ignore(backUp);
      problem = needsBackup
        ? "Feature settings are damaged. Defaults are in use. Try saving a choice to recover."
        : loaded.failure._tag === "SchemaError"
          ? "Damaged feature settings were saved separately. Defaults are in use until you save a choice."
          : "Feature settings could not be read. Defaults are in use. Check access and restart this machine's Hub service.";
    }
    const member = (view: Effect.Success<ReturnType<typeof enrolment.status>>) =>
      view.state === "configured" && view.me ? view.me.id : undefined;
    const membershipChanges = Stream.unfold(Effect.void, (wait) =>
      wait.pipe(
        Effect.andThen(enrolment.nextChange),
        Effect.map((next) => [undefined, next] as const),
      ),
    );
    const changes = Stream.unwrap(
      Effect.map(PubSub.subscribe(changed), (subscription) =>
        Stream.prepend(Stream.fromSubscription(subscription), [undefined]),
      ),
    );
    const policiesOf = (
      views: Effect.Success<typeof enrolment.list>,
      damaged: ReadonlyArray<string>,
    ) =>
      Object.fromEntries([
        ...views.flatMap((view) =>
          // A replacement approval carries the last verified policy until it is set up.
          view.featurePolicy !== undefined ? [[view.workspaceId, view.featurePolicy] as const] : [],
        ),
        ...damaged.map((workspaceId) => [workspaceId, null] as const),
      ]);
    const policyChanges = membershipChanges.pipe(
      Stream.mapEffect(() =>
        Effect.zipWith(enrolment.list, enrolment.unreadableWorkspaces, policiesOf),
      ),
      Stream.changes,
      Stream.drop(1),
      Stream.as(undefined),
    );
    const visible = Effect.gen(function* () {
      const views = yield* enrolment.list;
      const members = new Map(views.map((view) => [view.workspaceId, member(view)]));
      const policies = policiesOf(views, yield* enrolment.unreadableWorkspaces);
      return {
        choices: choices.flatMap(({ memberId, ...choice }) =>
          memberId ===
          (choice.workspaceId === null ? null : (members.get(choice.workspaceId) ?? null))
            ? [choice]
            : [],
        ),
        ...(Object.keys(policies).length > 0 && { policies }),
        ...(problem !== undefined && { problem }),
      };
    });
    const companyPolicy = (origin?: string, localWorkspaceId?: string) =>
      readCompanyPolicy(origin, localWorkspaceId).pipe(
        Effect.provideService(BanneretEnrolment, enrolment),
      );
    // The shared hosts each relay's pool listed when last read. A relay that cannot be read keeps
    // its last answer; one never read lists nothing.
    const pools = new Map<string, { hosts: ReadonlySet<string>; staleAt: number }>();
    const firstRead = yield* Semaphore.make(1);
    const scope = yield* Effect.scope;
    const readPool = Effect.fnUntraced(function* (relayOrigin: string) {
      const read = yield* poolResources({ relayOrigin }).pipe(
        Effect.provideService(BanneretEnrolment, enrolment),
        Effect.timeout("10 seconds"),
        Effect.option,
      );
      const hosts = Option.match(read, {
        onNone: () => pools.get(relayOrigin)?.hosts ?? new Set<string>(),
        onSome: (pool) =>
          new Set(pool.hosts.flatMap((host) => (host.kind === "personal" ? [] : [host.hostId]))),
      });
      const staleAt = (yield* Clock.currentTimeMillis) + (Option.isSome(read) ? 300_000 : 30_000);
      pools.set(relayOrigin, { hosts, staleAt });
      return hosts;
    });
    // Every file a pool host sends asks this, so only the first read of a relay is waited for. A
    // stale answer is given at once and read again behind it.
    const poolHosts = Effect.fnUntraced(function* (relayOrigin: string) {
      const known = pools.get(relayOrigin);
      if (known === undefined)
        return yield* firstRead.withPermits(1)(
          Effect.suspend(() => {
            const read = pools.get(relayOrigin);
            return read ? Effect.succeed(read.hosts) : readPool(relayOrigin);
          }),
        );
      const now = yield* Clock.currentTimeMillis;
      if (now >= known.staleAt) {
        // Marked first, so one request starts the read.
        pools.set(relayOrigin, { hosts: known.hosts, staleAt: now + 30_000 });
        yield* readPool(relayOrigin).pipe(Effect.forkIn(scope, { startImmediately: true }));
      }
      return known.hosts;
    });
    const service = {
      hostAllows: Effect.fn("BanneretFeatures.hostAllows")(function* (feature) {
        const hostId = configuredPoolHostId();
        if (hostId === undefined) return false;
        // A join in repair still counts while it holds a policy.
        const joined = (yield* enrolment.list).filter(
          (view) => view.state === "configured" || view.featurePolicy !== undefined,
        );
        const [provider, ...others] = yield* Effect.filter(joined, (view) =>
          Effect.map(poolHosts(view.relayOrigin), (hosts) => hosts.has(hostId)),
        );
        if (provider === undefined || others.length > 0) return false;
        const { policy } = yield* companyPolicy(undefined, provider.workspaceId);
        return banneretFeatureEnabled(feature, (key) =>
          banneretFeatureValue(key, policy, undefined),
        );
      }),
      toolPolicy: Effect.fn("BanneretFeatures.toolPolicy")(function* (origin, localWorkspaceId) {
        const { policy } = yield* companyPolicy(origin, localWorkspaceId);
        return policy === null ? null : policy?.tools;
      }),
      memoryPolicy: Effect.fn("BanneretFeatures.memoryPolicy")(
        function* (origin, localWorkspaceId) {
          const { policy } = yield* companyPolicy(origin, localWorkspaceId);
          return policy === null ? null : policy?.memoryScopes;
        },
      ),
      enabled: Effect.fn("BanneretFeatures.enabled")(function* (feature, origin, localWorkspaceId) {
        const { view, policy } = yield* companyPolicy(origin, localWorkspaceId);
        const workspaceId = view?.workspaceId ?? localWorkspaceId ?? null;
        const memberId = view ? member(view) : null;
        return banneretFeatureEnabled(feature, (key) =>
          banneretFeatureValue(
            key,
            policy,
            choices.find(
              (choice) =>
                choice.workspaceId === workspaceId &&
                choice.memberId === memberId &&
                choice.feature === key,
            )?.enabled,
          ),
        );
      }),
      set: (choice) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (Result.isFailure(loaded) && loaded.failure._tag !== "SchemaError")
              return yield* new BanneretFeatureError({
                message: "Feature settings could not be read.",
              });
            let memberId: string | null = null;
            if (choice.workspaceId !== null) {
              const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
              const workspace = workspaces.find(
                (entry) => entry.id === choice.workspaceId && !entry.deleted,
              );
              if (!workspace)
                return yield* new BanneretFeatureError({
                  message: "Choose an available workspace.",
                });
              if (workspace.kind === "enterprise") {
                const view = workspace.relay && (yield* enrolment.status(workspace.relay.origin));
                const id = view && member(view);
                if (id === undefined)
                  return yield* new BanneretFeatureError({
                    message: "Join this workspace on this machine first.",
                  });
                if (view?.featurePolicy === null)
                  return yield* new BanneretFeatureError({
                    message: "Company feature settings are unavailable.",
                  });
                if (view?.featurePolicy?.[choice.feature] !== undefined)
                  return yield* new BanneretFeatureError({ message: "Locked by your company" });
                memberId = id;
              }
            }
            const next = [
              ...choices.filter(
                (current) =>
                  current.workspaceId !== choice.workspaceId ||
                  current.memberId !== memberId ||
                  current.feature !== choice.feature,
              ),
              { ...choice, memberId },
            ];
            const staging = file + ".staging";
            yield* Effect.gen(function* () {
              const data = yield* encodeFile(next);
              yield* fs.makeDirectory(path.dirname(file), { recursive: true });
              yield* fs.writeFileString(staging, data);
              if (needsBackup) yield* backUp;
              yield* retryLockedRename(fs.rename(staging, file));
              choices = next;
              problem = undefined;
              yield* PubSub.publish(changed, undefined);
            }).pipe(
              Effect.uninterruptible,
              Effect.mapError(
                // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
                () => new BanneretFeatureError({ message: "Could not save this feature setting." }),
              ),
            );
          }),
        ),
      watch: Stream.merge(changes, membershipChanges.pipe(Stream.drop(1))).pipe(
        Stream.mapEffect(() => visible),
      ),
      changes: Stream.merge(changes, policyChanges),
    } satisfies FeatureService;
    // Each enrolment asks before it sends usage or board tasks to its relay, and until it is handed
    // this it sends them regardless. The relay feed hands it over too, but only once the routes start.
    for (const view of yield* enrolment.list) {
      const relay = yield* enrolment.relay(view.relayOrigin);
      if (relay?.installFeatureChoices) yield* relay.installFeatureChoices(service.enabled);
    }
    return service;
  }),
);

export const rpcHandlers = {
  "server.banneretFeaturesWatch": () =>
    Stream.unwrap(Effect.map(Features, (service) => service.watch)),
  "server.banneretFeaturesSet": (choice: BanneretFeatureChoice) =>
    Effect.flatMap(Features, (service) => service.set(choice)),
};
