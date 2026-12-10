// Banneret Hub: where a release comes from outside the paths upstream already points at a managed
// update mirror, and whether "latest" may be a GitHub prerelease.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror } from "../policy/managedUpdates.ts";

/**
 * Off unless `BANNERET_SKIP_PRERELEASES` is set: `banneret update` and the update dialog then take
 * only a release GitHub does not mark as a prerelease. An exact version still installs either way.
 */
export function skipsPrereleases(environment: Readonly<Record<string, string | undefined>>) {
  const value = environment["BANNERET_SKIP_PRERELEASES"]?.trim();
  return value === "1" || value === "true";
}

/**
 * The release base URL for the runtime `service install` is about to download: the managed
 * policy's mirror, else `fallback`. A runtime already on disk downloads nothing, so the policy is
 * not read for it. A policy that cannot be read fails rather than downloading from GitHub.
 */
export const makeInstallReleaseBaseUrl = Effect.fn("Banneret.makeInstallReleaseBaseUrl")(
  function* (input: {
    readonly baseDir: string;
    readonly version: string;
    readonly fallback: string | undefined;
  }) {
    const context = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | Layer.Services<typeof ManagedPolicy.layer>
    >();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const { sentinelPath } = pinnedRuntimePaths(path, input.baseDir, input.version, platform);
      const installed = yield* fs.readFileString(sentinelPath).pipe(Effect.orElseSucceed(() => ""));
      if (installed.trim() === input.version) return input.fallback;
      const policy = yield* ManagedPolicy.ManagedPolicy.pipe(Effect.provide(ManagedPolicy.layer));
      return managedUpdateMirror(policy.document)?.feedUrl ?? input.fallback;
    }).pipe(Effect.provide(context));
  },
);
