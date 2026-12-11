// Banneret Hub: what Settings → Memory reads and changes of this computer's learning settings
// (docs/hub/prd/PRD-MEM-memory-parity.md, S36, S37). The two files stay the record, so a person can still
// edit them by hand: idle learning in `memory-capture.json`, the fade times in `memory-fade.json`.
import {
  type MemoryLearningSettings,
  type MemoryNoteFade,
  TaskLeaseError,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { readCaptureSettings } from "./captureSettings.ts";
import { parseNoteFade } from "./noteFade.ts";

const anyObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const encode = Schema.encodeEffect(anyObject);

const file = Effect.fnUntraced(function* (name: "memory-capture.json" | "memory-fade.json") {
  return (yield* Path.Path).join((yield* ServerConfig).stateDir, "banneret", name);
});

const readText = Effect.fnUntraced(function* (name: Parameters<typeof file>[0]) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(yield* file(name))
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("{}")));
});

export const readLearningSettings = Effect.gen(function* () {
  const capture = yield* readCaptureSettings;
  return {
    idleLearning: capture.idleLearning,
    idleMinutes: capture.idleMinutes,
    captureOff: !capture.enabled,
    fade: parseNoteFade(yield* readText("memory-fade.json")),
  } satisfies MemoryLearningSettings;
});

/** Changes the two idle keys and keeps the rest of the file. A file that does not parse is left alone. */
export const setIdleLearning = Effect.fn("BanneretMemory.learning.idle")(function* (input: {
  readonly idleLearning: boolean;
  readonly idleMinutes: number;
}) {
  yield* readCaptureSettings;
  const stored = yield* Schema.decodeUnknownEffect(anyObject)(
    yield* readText("memory-capture.json"),
  );
  yield* writeFileStringAtomically({
    filePath: yield* file("memory-capture.json"),
    contents: yield* encode({
      ...stored,
      idleLearning: input.idleLearning,
      idleMinutes: input.idleMinutes,
    }),
  });
});

export const setNoteFade = Effect.fn("BanneretMemory.learning.fade")(function* (
  fade: MemoryNoteFade,
) {
  if (fade.staleDays >= fade.archiveDays || fade.skillStaleDays >= fade.skillArchiveDays)
    return yield* new TaskLeaseError({
      reason: "invalid",
      detail: "A note must go stale before it is archived.",
    });
  yield* writeFileStringAtomically({
    filePath: yield* file("memory-fade.json"),
    contents: yield* encode({ ...fade }),
  });
});
