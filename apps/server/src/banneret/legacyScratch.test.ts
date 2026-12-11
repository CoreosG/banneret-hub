import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  type RepositoryIdentity,
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import { layerTest as config, ServerConfig } from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProviderSessionRuntimeRepository } from "../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { layerTest as settings } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import * as ManagedScratch from "./managedScratch.ts";
import * as ProjectShellViews from "./projectShellViews.ts";
import { makeLegacyScratchClassifier } from "./projectShellViews.ts";
import { put, workspacesFilePath } from "./Workspaces.ts";

const project = (id: string, workspaceRoot: string): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: "No project",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const withConfiguredBase = (cwd: string, fixtureData: string, baseDir: string) =>
  Layer.effect(
    ServerConfig,
    Effect.gen(function* () {
      const fixture = yield* ServerConfig;
      const path = yield* Path.Path;
      return { ...fixture, baseDir, worktreesDir: path.join(baseDir, "worktrees") };
    }),
  ).pipe(Layer.provide(config(cwd, fixtureData)));

const local = EnvironmentId.make("local");
const environment = Layer.mock(ServerEnvironmentIdentity)({
  getEnvironmentId: Effect.succeed(local),
});
const identity = {
  canonicalKey: "github.com/acme/site",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "git@github.com:acme/site.git",
  },
} as unknown as RepositoryIdentity;
const configured = (temp: string, baseDir: string) =>
  withConfiguredBase(temp, `${temp}/fixture`, baseDir);

/** The classifier for a fake account home on a given platform, with workspaces kept under `temp`. */
const classifier = (home: string, platform: NodeJS.Platform, baseDir: string, temp: string) =>
  makeLegacyScratchClassifier.pipe(
    Effect.provide(Layer.mergeAll(configured(temp, baseDir), environment)),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Platform, platform),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("legacy scratch", (it) => {
  it.effect(
    "flags exactly the account's scratch roots, never by suffix, a repository or a claim",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.makeTempDirectoryScoped();
        const home = path.join(temp, "account");
        const legacy = path.join(home, ".t3", "scratch");
        const earlier = path.join(home, ".banneret", "scratch");
        const claimed = project("claimed", legacy);
        const elsewhere = project("elsewhere", earlier);
        const classify = yield* classifier(home, "linux", path.join(temp, "hub"), temp);
        // A Windows folder is the same one in any case, even to the Linux rules.
        const cased = project("cased", path.join(home, ".T3", "scratch"));
        const windows = HostProcess.Platform.defaultValue() === "win32";
        const flagged = [
          project("legacy", legacy + path.sep),
          project("earlier", earlier),
          ...(windows ? [cased] : []),
        ];
        const ordinary = [
          project("other", path.join(temp, "other", ".t3", "scratch")),
          project("company", path.join(temp, "work", "company", ".t3", "scratch")),
          ...(windows ? [] : [cased]),
          project("child", path.join(legacy, "thread")),
          project("notes", legacy + "-notes"),
          project("home", path.join(temp, "hub", "scratch")),
          { ...project("repo", legacy), repositoryIdentity: identity },
        ];
        expect(yield* classify([...flagged, ...ordinary])).toEqual([
          ...flagged.map((saved) => ({ ...saved, legacyScratch: true })),
          ...ordinary,
        ]);
        yield* put({
          workspaces: [
            {
              id: "company",
              name: "Company",
              kind: "solo",
              projectKeys: [
                `path:${local}:${normalizeProjectPathForComparison(legacy)}`,
                `path:other-machine:${normalizeProjectPathForComparison(earlier)}`,
              ],
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }).pipe(Effect.provide(configured(temp, path.join(temp, "hub"))));
        // A workspace's claim on this machine keeps the root an ordinary project; another machine's does not.
        expect(yield* classify([claimed, elsewhere])).toEqual([
          claimed,
          { ...elsewhere, legacyScratch: true },
        ]);
        // An unreadable workspaces file is unknown claims: the roots are hidden, never shown as ordinary.
        const claims = yield* workspacesFilePath.pipe(
          Effect.provide(configured(temp, path.join(temp, "hub"))),
        );
        yield* fs.writeFileString(claims, "{not json");
        expect(yield* classify([claimed, elsewhere])).toEqual([]);
        const ordinaryOnly = [project("other", path.join(temp, "other", ".t3", "scratch"))];
        expect(yield* classify(ordinaryOnly)).toEqual(ordinaryOnly);
        expect(yield* fs.exists(legacy)).toBe(false);
      }),
  );

  it.effect.each([
    [
      "win32",
      "C:\\Users\\user-a",
      ["c:\\users\\USER-A\\.T3\\Scratch\\", "C:/Users/user-a/.banneret/scratch"],
    ],
    ["win32", "\\\\server\\share\\user-a", ["\\\\SERVER\\share\\user-a\\.t3\\scratch\\"]],
    ["darwin", "/Users/user-a", ["/Users/USER-A/.T3/Scratch/", "/users/user-a/.banneret/scratch"]],
  ] as const)(
    "on %s matches %s's roots in any case, with a trailing separator",
    ([platform, home, roots]) =>
      Effect.gen(function* () {
        const temp = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const classify = yield* classifier(home, platform, `${home}/hub-data`, temp);
        const saved = roots.map((root, index) => project(`root-${index}`, root));
        expect(yield* classify(saved)).toEqual(
          saved.map((root) => ({ ...root, legacyScratch: true })),
        );
        const other = project(
          "other",
          platform === "win32" ? "D:\\work\\.t3\\scratch" : "/work/.t3/scratch",
        );
        expect(yield* classify([other])).toEqual([other]);
        // A macOS home needs POSIX paths, also when the host is Windows.
      }).pipe(Effect.provide(platform === "darwin" ? Path.layer : Layer.empty)),
  );

  it.effect("leaves the home the server uses now to its own flag", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped();
      const home = path.join(temp, "account");
      const current = project("home", path.join(home, ".banneret", "scratch"));
      const classify = yield* classifier(home, "linux", path.join(home, ".banneret"), temp);
      expect(yield* classify([current])).toEqual([current]);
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
        const classify = yield* classifier(alias, "linux", path.join(temp, "hub"), temp);
        for (const home of [account, alias]) {
          const saved = project("saved", path.join(home, ".t3", "scratch"));
          expect(yield* classify([saved])).toEqual([{ ...saved, legacyScratch: true }]);
        }
        expect(yield* fs.readDirectory(account)).toEqual([]);
      }),
  );

  it.effect.each([false, true])(
    "avoids probing legacy paths with a legacy base configured: %s",
    (legacyBase) =>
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
          withConfiguredBase(repo, data, legacyBase ? legacy : data),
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
          environment,
          Layer.mock(ProviderSessionRuntimeRepository)({ list: () => Effect.succeed([]) }),
        );
        const scanner = AgentSessionScanner.layer.pipe(Layer.provide(services));
        const shells = ProjectShellViews.layer.pipe(Layer.provide(services));
        yield* Effect.gen(function* () {
          const { scan, recentThreads } = yield* AgentSessionScanner.AgentSessionScanner;
          const { candidates } = yield* scan;
          expect(candidates.map(({ path }) => path)).toEqual([example]);
          const store = yield* ProjectStoreV2;
          expect(yield* store.listShells()).toEqual([
            { ...saved[0], legacyScratch: true },
            saved[1],
          ]);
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

  it.effect.each(symlinksSupported ? [false, true] : [false])(
    "refuses to bootstrap scratch under the upstream data directory (symlink: %s)",
    (symlink) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const home = path.join(temp, "account");
        const legacy = path.join(home, ".t3");
        const physical = path.join(temp, "data", "t3");
        yield* fs.makeDirectory(home);
        const bases = [legacy, path.join(legacy, "subfolder")];
        if (symlink) {
          yield* fs.makeDirectory(physical, { recursive: true });
          yield* fs.symlink(physical, legacy);
          const alias = path.join(home, "alias");
          yield* fs.symlink(legacy, alias);
          bases.push(physical, path.join(physical, "subfolder"), path.join(alias, "subfolder"));
        } else {
          yield* fs.makeDirectory(legacy);
        }
        for (const baseDir of bases) {
          const baseExisted = yield* fs.exists(baseDir);
          const repositoryRoot = vi.fn(() => null);
          const bootstrap = vi.fn(() => Effect.die("Bootstrap must not run"));
          const folders = ManagedScratch.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                withConfiguredBase(home, path.join(temp, "fixture"), baseDir),
                Layer.mock(GitWorkflowService)({
                  repositoryRoot: () => Effect.sync(repositoryRoot),
                }),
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
          expect(yield* fs.exists(baseDir)).toBe(baseExisted);
          expect(yield* fs.exists(path.join(baseDir, "scratch"))).toBe(false);
        }
      }),
  );
});
