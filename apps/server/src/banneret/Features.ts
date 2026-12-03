import {
  BanneretFeatureChoice,
  banneretFeatureEnabled,
  BanneretFeatureError,
  type BanneretFeature,
  type BanneretFeatureSettings,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { KnownWorkspaces } from "../workspace/KnownWorkspaces.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ServerConfig } from "../config.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import * as Workspaces from "./Workspaces.ts";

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
  readonly set: (choice: BanneretFeatureChoice) => Effect.Effect<void, BanneretFeatureError>;
  readonly watch: Stream.Stream<BanneretFeatureSettings>;
  readonly changes: Stream.Stream<void>;
}

export class Features extends Context.Reference<FeatureService>("t3/banneret/Features", {
  defaultValue: () => ({
    enabled: (feature) => Effect.succeed(banneretFeatureEnabled(feature, () => undefined)),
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

export const featureForDirectory = Effect.fn("BanneretFeatures.forDirectory")(function* (
  feature: BanneretFeature,
  realPath: string,
) {
  const projects = yield* (yield* KnownWorkspaces).projectsForPath(realPath);
  const owners = ownersByKey(yield* Workspaces.readForMemory);
  const environment = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const matches = new Set(projects.map((project) => ownerOf(owners, project, environment)));
  const [owner] = matches;
  if (matches.size > 1 || owner === null) return { enabled: false, workspaceId: null };
  return {
    enabled: yield* featureEnabled(feature, owner?.relay?.origin, owner?.id),
    workspaceId: owner?.id ?? null,
  };
});

export const machineFeatureEnabled = Effect.fn("BanneretFeatures.forMachine")(
  function* (feature: "portsPanel" | "worktreeHousekeeping") {
    if (!(yield* featureEnabled(feature))) return false;
    const workspaces = yield* Workspaces.readForMemory;
    for (const workspace of workspaces) {
      if (
        !workspace.deleted &&
        !(yield* featureEnabled(feature, workspace.relay?.origin, workspace.id))
      )
        return false;
    }
    return true;
  },
  Effect.orElseSucceed(() => false),
);

export const unavailableMessage = "feature_unavailable: This feature is off in this workspace.";

export const toolFeatures = (name: string): readonly BanneretFeature[] => {
  if (name.startsWith("skill://") || name.startsWith("banneret_skills_"))
    return name === "banneret_skills_propose" ? ["skills", "memory"] : ["skills"];
  if (name.startsWith("banneret_memory_")) return ["memory"];
  if (name === "banneret_kb_search") return ["knowledgeSearch"];
  if (name === "banneret_board") return ["boards"];
  if (name === "banneret_needs") return ["needsYou"];
  if (name === "banneret_task") return ["tasksAndLeases"];
  if (name.startsWith("banneret_lease_") || name.startsWith("tasks_"))
    return ["tasksAndLeases", "providerIntegrations"];
  if (/^banneret_(pool_|sandbox_)/.test(name)) return ["sharedMachines"];
  if (name.startsWith("banneret_handoff_")) return ["handoffs"];
  if (name === "banneret_chat_ask" || /^banneret_agent_(ask|answer)$/.test(name)) return ["asks"];
  if (name === "banneret_chat_search") return ["teamChat", "companySearch"];
  if (name.startsWith("banneret_chat_")) return ["teamChat"];
  if (name === "banneret_thread_move") return ["threadTransfer"];
  return [];
};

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
    const membershipChanges = Stream.fromEffectRepeat(Effect.flatten(enrolment.nextChange));
    const changes = Stream.unwrap(
      Effect.map(PubSub.subscribe(changed), (subscription) =>
        Stream.prepend(Stream.fromSubscription(subscription), [undefined]),
      ),
    );
    const visible = Effect.gen(function* () {
      const members = new Map(
        (yield* enrolment.list).map((view) => [view.workspaceId, member(view)]),
      );
      return {
        choices: choices.flatMap(({ memberId, ...choice }) =>
          memberId ===
          (choice.workspaceId === null ? null : (members.get(choice.workspaceId) ?? null))
            ? [choice]
            : [],
        ),
        ...(problem !== undefined && { problem }),
      };
    });
    return {
      enabled: Effect.fn("BanneretFeatures.enabled")(function* (feature, origin, localWorkspaceId) {
        const view = origin === undefined ? undefined : yield* enrolment.status(origin);
        const workspaceId = origin === undefined ? (localWorkspaceId ?? null) : view?.workspaceId;
        const memberId = origin === undefined ? null : view && member(view);
        return banneretFeatureEnabled(
          feature,
          (key) =>
            choices.find(
              (choice) =>
                choice.workspaceId === workspaceId &&
                choice.memberId === memberId &&
                choice.feature === key,
            )?.enabled,
        );
      }),
      set: (choice) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (Result.isFailure(loaded) && loaded.failure._tag !== "SchemaError")
              return yield* new BanneretFeatureError({
                message: "Feature settings could not be read.",
              });
            if (choice.feature === "agentSetupSync")
              return yield* new BanneretFeatureError({
                message: "Agent setup sync is not available yet.",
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
                const id =
                  workspace.relay && member(yield* enrolment.status(workspace.relay.origin));
                if (id === undefined)
                  return yield* new BanneretFeatureError({
                    message: "Join this workspace on this machine first.",
                  });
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
              yield* fs.rename(staging, file);
              choices = next;
              problem = undefined;
              yield* PubSub.publish(changed, undefined);
            }).pipe(
              Effect.uninterruptible,
              Effect.mapError(
                () => new BanneretFeatureError({ message: "Could not save this feature setting." }),
              ),
            );
          }),
        ),
      watch: Stream.merge(changes, membershipChanges).pipe(Stream.mapEffect(() => visible)),
      changes,
    } satisfies FeatureService;
  }),
);

export const rpcHandlers = {
  "server.banneretFeaturesWatch": () =>
    Stream.unwrap(Effect.map(Features, (service) => service.watch)),
  "server.banneretFeaturesSet": (choice: BanneretFeatureChoice) =>
    Effect.flatMap(Features, (service) => service.set(choice)),
};
