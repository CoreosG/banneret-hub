import { ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { defaultMemoryCapture } from "./captureDefaults.ts";

const captureSettings = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.optional(Schema.Boolean),
    userMessages: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    taskEnd: Schema.optional(Schema.Boolean),
    idleLearning: Schema.optional(Schema.Boolean),
    idleMinutes: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10080 })),
    ),
    modelSelection: Schema.optional(
      Schema.Struct({
        instanceId: ProviderInstanceId,
        model: Schema.NonEmptyString,
      }),
    ),
  }),
);
export const readCaptureSettings = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(path.join(stateDir, "banneret", "memory-capture.json")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(captureSettings)),
    Effect.map((overrides) => ({
      enabled: overrides.enabled ?? defaultMemoryCapture.enabled,
      taskEnd: overrides.taskEnd ?? defaultMemoryCapture.taskEnd,
      userMessages: overrides.userMessages ?? defaultMemoryCapture.userMessages,
      idleLearning: overrides.idleLearning ?? defaultMemoryCapture.idleLearning,
      idleMinutes: overrides.idleMinutes ?? defaultMemoryCapture.idleMinutes,
      modelSelection: overrides.modelSelection,
    })),
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed({ ...defaultMemoryCapture, modelSelection: undefined }),
    ),
  );
});

export const mayCaptureWithProvider = (provider: ServerProvider) =>
  provider.enabled &&
  provider.installed &&
  provider.status !== "error" &&
  provider.auth.status !== "unauthenticated" &&
  provider.supportsTextGeneration !== false;
