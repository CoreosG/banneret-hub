import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import { retryLockedRename } from "./retryLockedRename.ts";

const nodeError = (code: string) => Object.assign(new Error(code), { code });

const platformError = (code: string) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "rename",
    cause: nodeError(code),
  });

/** A rename that fails with `error` for its first `failures` attempts, run for 10 s of test time. */
const run = <E>(platform: NodeJS.Platform, error: E, failures: number) =>
  Effect.gen(function* () {
    let attempts = 0;
    const rename = Effect.suspend(() => (++attempts > failures ? Effect.void : Effect.fail(error)));
    const fiber = yield* retryLockedRename(rename).pipe(
      Effect.provideService(HostProcess.Platform, platform),
      Effect.flip,
      Effect.option,
      Effect.forkChild,
    );
    yield* TestClock.adjust("10 seconds");
    const failed = yield* Fiber.join(fiber);
    return { attempts, error: failed._tag === "Some" ? failed.value : undefined };
  });

describe("retryLockedRename", () => {
  it.effect.each(["EPERM", "EBUSY", "EACCES"])(
    "retries %s on Windows until the target is free",
    (code) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* run("win32", platformError(code), 3), {
          attempts: 4,
          error: undefined,
        });
      }),
  );

  it.effect("retries a Node error passed as the cause", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* run("win32", { cause: nodeError("EPERM") }, 1), {
        attempts: 2,
        error: undefined,
      });
    }),
  );

  it.effect("gives up after about 2 s with the rename's own error", () =>
    Effect.gen(function* () {
      const error = platformError("EPERM");
      const result = yield* run("win32", error, Infinity);
      assert.strictEqual(result.attempts, 21);
      assert.strictEqual(result.error, error);
    }),
  );

  it.effect("does not retry another error", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* run("win32", platformError("ENOENT"), 1)).attempts, 1);
      assert.strictEqual((yield* run("win32", { cause: nodeError("EXDEV") }, 1)).attempts, 1);
    }),
  );

  it.effect.each(["linux", "darwin"] as const)("runs once on %s", (platform) =>
    Effect.gen(function* () {
      const error = platformError("EPERM");
      const result = yield* run(platform, error, 1);
      assert.strictEqual(result.attempts, 1);
      assert.strictEqual(result.error, error);
    }),
  );
});
