import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import { layerTest as config } from "../config.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProviderSessionRuntimeRepository } from "../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { layerTest as settings } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { makeLegacyScratchClassifier } from "./legacyScratch.ts";
import { layerManagedProjectFolders } from "./managedScratch.ts";
import * as ProjectShellViews from "./projectShellViews.ts";

const project = (id: string, workspaceRoot: string): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: "No project",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("legacy scratch", (it) => {
  it.effect(
    "classifies only the account's old root, even if missing or with a trailing slash",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.makeTempDirectoryScoped();
        const home = path.join(temp, "account");
        const scratch = path.join(home, ".t3", "scratch");
        const classify = yield* makeLegacyScratchClassifier.pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "linux"),
        );
        const saved = project("saved", scratch + path.sep);
        expect(classify(saved)).toEqual({ ...saved, legacyScratch: true });
        for (const root of [
          path.join(temp, "other", ".t3", "scratch"),
          path.join(home, ".T3", "scratch"),
          path.join(scratch, "thread"),
          scratch + "-notes",
          path.join(home, ".banneret", "scratch"),
        ]) {
          const ordinary = project("ordinary", root);
          expect(classify(ordinary)).toBe(ordinary);
        }
        expect(yield* fs.readDirectory(temp)).toEqual([]);
      }),
  );

  it.effect.each(["darwin", "win32"] as const)(
    "matches case variants on %s only when the directory lookup does",
    (platform) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const data = path.join(home, ".t3");
        const alternate = path.join(home, ".T3");
        yield* fs.makeDirectory(data);
        const saved = project("saved", path.join(alternate, "SCRATCH"));
        for (const insensitive of [false, true]) {
          const classify = yield* makeLegacyScratchClassifier.pipe(
            Effect.provideService(HostProcess.HomeDirectory, home),
            Effect.provideService(HostProcess.Platform, platform),
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              stat: (target) =>
                fs.stat(
                  target === alternate ? (insensitive ? data : path.join(home, "missing")) : target,
                ),
            }),
          );
          expect(classify(saved)).toEqual(insensitive ? { ...saved, legacyScratch: true } : saved);
        }
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "matches the home symlink and its canonical home while scratch is absent",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const account = path.join(temp, "account");
        const alias = path.join(temp, "alias");
        yield* fs.makeDirectory(account);
        yield* fs.symlink(account, alias);
        const classify = yield* makeLegacyScratchClassifier.pipe(
          Effect.provideService(HostProcess.HomeDirectory, alias),
        );
        for (const home of [account, alias]) {
          const saved = project("saved", path.join(home, ".t3", "scratch"));
          expect(classify(saved)).toEqual({ ...saved, legacyScratch: true });
        }
        expect(yield* fs.readDirectory(account)).toEqual([]);
      }),
  );

  it.effect("preserves unrelated projects and avoids probing legacy cwd or persisted roots", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const home = path.join(temp, "account");
      const legacy = path.join(home, ".t3", "scratch");
      const child = path.join(legacy, "child");
      const repo = path.join(temp, "work", "repo");
      const ordinary = path.join(repo, ".t3", "scratch");
      const example = path.join(ordinary, "example");
      const data = path.join(repo, ".banneret");
      const claudeHome = path.join(temp, "claude");
      const transcripts = path.join(claudeHome, "projects", "fixtures");
      for (const folder of [child, example, data, transcripts])
        yield* fs.makeDirectory(folder, { recursive: true });
      for (const [index, cwd] of [legacy, child, example].entries()) {
        yield* fs.writeFileString(
          path.join(transcripts, `session-${index}.jsonl`),
          JSON.stringify({
            type: "user",
            sessionId: `session-${index}`,
            cwd,
            message: { role: "user", content: "Hello" },
          }) + "\n",
        );
      }

      const saved = [project("legacy", legacy), project("ordinary", ordinary)];
      const stat = vi.fn(fs.stat);
      const realPath = vi.fn(fs.realPath);
      const services = Layer.mergeAll(
        config(repo, data),
        settings({
          providerInstances: {
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: { homePath: claudeHome },
            },
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: { homePath: path.join(temp, "codex") },
            },
            [ProviderInstanceId.make("pi")]: {
              driver: ProviderDriverKind.make("pi"),
              enabled: false,
              config: {},
            },
          },
        }),
        Layer.mock(ProjectStoreV2)({ listShells: () => Effect.succeed(saved) }),
        Layer.mock(ProjectService)({}),
        Layer.mock(ProviderSessionRuntimeRepository)({ list: () => Effect.succeed([]) }),
      );
      const scanner = AgentSessionScanner.layer.pipe(Layer.provide(services));
      const shells = ProjectShellViews.layer.pipe(Layer.provide(services));
      yield* Effect.gen(function* () {
        const { scan, recentThreads } = yield* AgentSessionScanner.AgentSessionScanner;
        const { candidates } = yield* scan;
        expect(candidates.map(({ path }) => path)).toEqual([example]);
        const store = yield* ProjectStoreV2;
        expect(yield* store.listShells()).toEqual([{ ...saved[0], legacyScratch: true }, saved[1]]);
        for (const root of [legacy, child, example]) yield* Stream.runDrain(recentThreads(root));
      }).pipe(
        Effect.provide(Layer.mergeAll(scanner, shells)),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(FileSystem.FileSystem, { ...fs, stat, realPath }),
      );
      for (const [target] of [...stat.mock.calls, ...realPath.mock.calls]) {
        expect(target === legacy || target.startsWith(legacy + path.sep)).toBe(false);
      }
    }),
  );

  it.effect("refuses to bootstrap scratch under the upstream data directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const legacy = path.join(home, ".t3");
      yield* fs.makeDirectory(legacy);
      const bases = [legacy, path.join(legacy, "subfolder")];
      if (symlinksSupported && (yield* HostProcess.Platform) !== "win32") {
        const alias = path.join(home, "alias");
        yield* fs.symlink(legacy, alias);
        bases.push(path.join(alias, "subfolder"));
      }
      for (const baseDir of bases) {
        const repositoryRoot = vi.fn(() => null);
        const bootstrap = vi.fn(() => Effect.die("Bootstrap must not run"));
        const folders = layerManagedProjectFolders.pipe(
          Layer.provide(
            Layer.mergeAll(
              config(home, baseDir),
              Layer.mock(GitWorkflowService)({ repositoryRoot: () => Effect.sync(repositoryRoot) }),
              Layer.mock(GitVcsDriver)({}),
              Layer.mock(ProjectService)({ bootstrap }),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const { ensureScratchProject, scratchRoot } =
            yield* ManagedProjectFolders.ManagedProjectFolders;
          expect(Option.isNone(yield* scratchRoot)).toBe(true);
          expect(yield* Effect.flip(ensureScratchProject)).toMatchObject({
            _tag: "ScratchUnavailableError",
            baseDir,
          });
        }).pipe(Effect.provide(folders), Effect.provideService(HostProcess.HomeDirectory, home));
        expect(repositoryRoot).not.toHaveBeenCalled();
        expect(bootstrap).not.toHaveBeenCalled();
        expect(yield* fs.exists(path.join(baseDir, "scratch"))).toBe(false);
      }
    }),
  );
});
