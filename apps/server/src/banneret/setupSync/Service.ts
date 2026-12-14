import { SetupSyncError, type SetupSyncInput, type SetupSyncView } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { ServerConfig } from "../../config.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { outsideServedSkills } from "../skills/served.ts";
import { localAdapters } from "./localAdapters.ts";
import { nativeFiles } from "./files.ts";
import { makeSetupSync } from "./engine.ts";

export class SetupSync extends Context.Reference<{
  readonly run: (input: SetupSyncInput) => Effect.Effect<SetupSyncView, SetupSyncError>;
}>("t3/banneret/setupSync/Service/SetupSync", {
  defaultValue: () => ({ run: () => Effect.fail(new SetupSyncError({ reason: "unavailable" })) }),
}) {}

const global = "global";

const layer = Layer.effect(
  SetupSync,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const home = yield* HostProcess.HomeDirectory;
    const projects = yield* ProjectStoreV2;
    const platform = yield* HostProcess.Platform;
    const enrolment = yield* BanneretEnrolment;
    const registry = yield* ProviderInstanceRegistry;
    const invocation = platform === "linux" ? undefined : yield* resolveSelfInvocation();
    const runLocal = Effect.runPromiseWith(yield* Effect.context<never>());
    const translate = localAdapters(stateDir, platform, (provider) =>
      runLocal(
        Effect.gen(function* () {
          const versions = new Set<string>();
          const driver = provider === "claudeCode" ? "claudeAgent" : provider;
          for (const instance of yield* registry.listInstances) {
            const snapshot = yield* instance.snapshot.getSnapshot;
            if (snapshot.driver !== driver || !snapshot.installed) continue;
            const version =
              snapshot.installedVersion === undefined
                ? snapshot.version
                : snapshot.installedVersion;
            if (version) versions.add(version);
          }
          return versions.size === 1 ? [...versions][0]! : null;
        }),
      ),
    );
    const localOnly = outsideServedSkills(stateDir, home, platform);
    const engine = makeSetupSync(
      stateDir,
      home,
      platform,
      (root) => localOnly(nativeFiles(root, platform, invocation)),
      Date.now,
      translate,
      () =>
        runLocal(
          Effect.gen(function* () {
            const scanners = [builtInSecrets];
            for (const entry of yield* enrolment.list) {
              if (entry.state !== "configured") continue;
              const relay = yield* enrolment.relay(entry.relayOrigin);
              if (!relay) return yield* new SetupSyncError({ reason: "failed" });
              scanners.push(yield* relay.secretScanner);
            }
            return {
              has: (value: unknown) => scanners.some((scanner) => scanner.has(value)),
            };
          }),
        ),
      invocation,
      () =>
        runLocal(
          Effect.gen(function* () {
            for (const instance of yield* registry.listInstances) {
              const snapshot = yield* instance.snapshot.getSnapshot;
              if (snapshot.driver === "cursor" && snapshot.installed) return true;
            }
            return false;
          }),
        ),
    );
    const scopeKey = (id: string) => `project:${id}`;

    const watching = yield* Latch.make();
    const scanEnabled = Effect.gen(function* () {
      yield* Effect.promise(() => engine.tick(global, null)).pipe(
        Effect.catchDefect(() => Effect.void),
      );
      const shells = yield* projects.listShells();
      yield* Effect.forEach(
        shells.filter((project) => project.archivedAt == null),
        (project) =>
          Effect.promise(() => engine.tick(scopeKey(project.id), project.workspaceRoot)).pipe(
            Effect.catchDefect(() => Effect.void),
          ),
        { discard: true },
      );
      if (engine.hasEnabled()) watching.openUnsafe();
      else watching.closeUnsafe();
    }).pipe(Effect.ignore);
    yield* Effect.andThen(
      scanEnabled,
      watching.await.pipe(Effect.andThen(scanEnabled), Effect.repeat(Schedule.spaced("3 seconds"))),
    ).pipe(Effect.forkScoped);

    const run = Effect.fn("SetupSync.run")(function* ({ projectId, action }: SetupSyncInput) {
      const project =
        projectId === null
          ? null
          : yield* projects.getShell(projectId).pipe(
              Effect.map(Option.getOrNull),
              // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
              Effect.mapError(() => new SetupSyncError({ reason: "unavailable" })),
            );
      if (projectId !== null && (!project || project.archivedAt != null)) {
        return yield* new SetupSyncError({ reason: "unavailable" });
      }
      return yield* Effect.tryPromise({
        try: async () => {
          const view = await engine.run(
            projectId === null ? global : scopeKey(projectId),
            project?.workspaceRoot ?? null,
            action,
          );
          if (engine.hasEnabled()) watching.openUnsafe();
          else watching.closeUnsafe();
          return view;
        },
        catch: (error) => {
          const message = (error as Error | undefined)?.message;
          return new SetupSyncError({
            reason:
              message === "stale"
                ? "stale"
                : message === "referenceOnly"
                  ? "unavailable"
                  : "failed",
          });
        },
      });
    });
    return { run };
  }),
);

export { layer };
