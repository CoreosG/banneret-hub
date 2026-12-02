import {
  BanneretFeatureChoice,
  BanneretFeatureError,
  type BanneretFeature,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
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

interface FeatureService {
  readonly enabled: (feature: BanneretFeature, origin?: string) => Effect.Effect<boolean>;
  readonly set: (choice: BanneretFeatureChoice) => Effect.Effect<void, BanneretFeatureError>;
  readonly watch: Stream.Stream<ReadonlyArray<BanneretFeatureChoice>>;
  readonly changes: Stream.Stream<void>;
}

export class Features extends Context.Reference<FeatureService>("t3/banneret/Features", {
  defaultValue: () => ({
    enabled: () => Effect.succeed(true),
    set: () =>
      Effect.fail(new BanneretFeatureError({ message: "Feature settings are unavailable." })),
    watch: Stream.make([]),
    changes: Stream.never,
  }),
}) {}

export const featureEnabled = (feature: BanneretFeature, origin?: string) =>
  Effect.flatMap(Features, (service) => service.enabled(feature, origin));

export const layer = Layer.effect(
  Features,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig;
    const enrolment = yield* BanneretEnrolment;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof Workspaces.list>>>();
    const file = path.join(stateDir, "banneret", "features.json");
    const lock = yield* Semaphore.make(1);
    const changed = yield* PubSub.sliding<void>(1);
    let choices = yield* fs.readFileString(file).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(File)),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed<ReadonlyArray<StoredChoice>>([]),
      ),
      Effect.orDie,
    );
    const member = (view: Effect.Success<ReturnType<typeof enrolment.status>>) =>
      view.state === "configured" && view.me ? view.me.id : undefined;
    const changes = Stream.fromPubSub(changed);
    const visible = Effect.gen(function* () {
      const members = new Map(
        (yield* enrolment.list).map((view) => [view.workspaceId, member(view)]),
      );
      return choices.flatMap(({ memberId, ...choice }) =>
        memberId ===
        (choice.workspaceId === null ? null : (members.get(choice.workspaceId) ?? null))
          ? [choice]
          : [],
      );
    });
    const membershipChanges = Stream.fromEffectRepeat(Effect.flatten(enrolment.nextChange));
    return {
      enabled: Effect.fn("BanneretFeatures.enabled")(function* (feature, origin) {
        const view = origin === undefined ? undefined : yield* enrolment.status(origin);
        const workspaceId = origin === undefined ? null : view?.workspaceId;
        const memberId = origin === undefined ? null : view && member(view);
        return (
          choices.find(
            (choice) =>
              choice.workspaceId === workspaceId &&
              choice.memberId === memberId &&
              choice.feature === feature,
          )?.enabled ?? true
        );
      }),
      set: (choice) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            let memberId: string | null = null;
            if (choice.workspaceId !== null) {
              const { workspaces } = yield* Workspaces.list().pipe(Effect.provideContext(context));
              const workspace = workspaces.find(
                (entry) => entry.id === choice.workspaceId && !entry.deleted,
              );
              if (!workspace?.relay)
                return yield* new BanneretFeatureError({
                  message: "Choose Personal or a company workspace.",
                });
              const id = member(yield* enrolment.status(workspace.relay.origin));
              if (id === undefined)
                return yield* new BanneretFeatureError({
                  message: "Join this workspace on this machine first.",
                });
              memberId = id;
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
              yield* fs.rename(staging, file);
              choices = next;
              yield* PubSub.publish(changed, undefined);
            }).pipe(
              Effect.uninterruptible,
              Effect.mapError(
                () => new BanneretFeatureError({ message: "Could not save this feature setting." }),
              ),
            );
          }),
        ),
      watch: Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changed);
          return Stream.concat(
            Stream.fromEffect(visible),
            Stream.merge(Stream.fromSubscription(subscription), membershipChanges).pipe(
              Stream.mapEffect(() => visible),
            ),
          );
        }),
      ),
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
