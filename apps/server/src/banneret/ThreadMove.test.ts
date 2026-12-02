import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { selection } from "./Orchestrator.ts";
import { designatedThreads, saveDesignations } from "./OrchestratorState.ts";
import { copy, move, plan } from "./ThreadMove.ts";
import * as Workspaces from "./Workspaces.ts";
import { enrolledAs, ME, ref } from "./lease/leaseTracker.testkit.ts";

const company = ProjectId.make("company-app");
const personal = ProjectId.make("personal-app");
const other = ProjectId.make("company-other");
const scratch = ProjectId.make("scratch");
const id = (name: string) => ThreadId.make(name);
const { relayOrigin } = ref;
const SETTLED_AT = DateTime.makeUnsafe("2026-11-20T10:00:00Z");

const shellOf = (projectId: ProjectId, root: string) =>
  ({
    id: projectId,
    title: projectId,
    workspaceRoot: root,
    deletedAt: null,
  }) as unknown as OrchestrationProjectShell;

interface Options {
  /** Threads that still have a run in progress. */
  readonly running?: ReadonlyArray<string>;
  /** Fail the second command of a move, to prove the folder goes back. */
  readonly failAdopt?: boolean;
}

/** A company with one project, a Personal project, and No project; threads change as commands run. */
function world(options: Options = {}) {
  const threads = new Map<string, OrchestrationV2ThreadShell>();
  const put = (
    name: string,
    projectId: ProjectId,
    patch: Partial<OrchestrationV2ThreadShell> = {},
  ) => threads.set(name, { ...liveThreadShell(id(name)), projectId, ...patch, status: "idle" });
  put("in-company", company);
  put("in-other", other);
  put("in-personal", personal);
  put("in-scratch", scratch, { worktreePath: "/scratch/f1" });
  put("in-worktree", company, { worktreePath: "/wt/feature", branch: "feature" });
  put("busy", company);
  const commands: Array<{ type: string; threadId?: string; [key: string]: unknown }> = [];
  const tasksMoved: Array<{ threadIds: ReadonlyArray<string>; projectId: string }> = [];
  const projects = [
    shellOf(company, "/company/app"),
    shellOf(other, "/company/other"),
    shellOf(personal, "/me/app"),
    shellOf(scratch, "/scratch"),
  ];
  const patch = (threadId: string, change: Partial<OrchestrationV2ThreadShell>) => {
    const thread = threads.get(threadId);
    if (thread) threads.set(threadId, { ...thread, ...change });
  };
  const infra = Layer.mergeAll(
    enrolledAs(ME),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
    }),
    Layer.mock(ProjectService)({
      getById: (projectId) =>
        Effect.succeed(
          Option.fromNullishOr(projects.find((project) => project.id === projectId)) as never,
        ),
      listShells: () => Effect.succeed(projects),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.succeed({ projectId: scratch }),
      isScratchProject: (projectId) => Effect.succeed(projectId === scratch),
      folderForThread: ({ threadId }) => Effect.succeedSome(`/scratch/new-${threadId}`),
    }),
    Layer.mock(ProviderRegistry)({}),
    Layer.mock(ServerSettingsService)({}),
    Layer.mock(ThreadLaunchService)({}),
    Layer.mock(ScheduledTaskService)({
      moveThreadTasks: (input) =>
        Effect.sync(() => void tasksMoved.push({ ...input, threadIds: [...input.threadIds] })),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(threads.get(threadId) ?? null),
      getThreadRecords: ((threadId: string) =>
        Effect.succeed({
          runs: options.running?.includes(threadId) ? [{ status: "running" }] : [],
          runtimeRequests: [],
        })) as never,
      dispatch: ((command: { type: string; threadId: string; [key: string]: unknown }) =>
        Effect.gen(function* () {
          commands.push(command);
          if (command.type === "thread.metadata.update")
            patch(command.threadId, {
              worktreePath: command["worktreePath"] as string | null,
              branch: command["branch"] as string | null,
            });
          else if (command.type === "thread.project.adopt-folder") {
            if (options.failAdopt) return yield* Effect.fail({ cause: "The project is busy." });
            patch(command.threadId, {
              projectId: command["projectId"] as ProjectId,
              worktreePath: (command["folder"] as string | undefined) ?? null,
            });
          } else if (command.type === "thread.fork") {
            const source = threads.get(command["sourceThreadId"] as string);
            threads.set(command["targetThreadId"] as string, {
              ...(source as OrchestrationV2ThreadShell),
              id: command["targetThreadId"] as ThreadId,
            });
          } else if (command.type === "thread.settle")
            patch(command.threadId, { settledAt: SETTLED_AT });
          else if (command.type === "thread.delete")
            patch(command.threadId, { deletedAt: SETTLED_AT });
          return { sequence: 1 } as never;
        })) as never,
    }),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof services>>) =>
    Workspaces.put({
      workspaces: [
        {
          id: "company",
          name: "Company",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: ["path:local:/company/app", "path:local:/company/other"],
          relay: { origin: relayOrigin, displayName: "Company" },
        },
      ],
    }).pipe(Effect.andThen(effect), Effect.provide(services));
  const services = infra.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "thread-move-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { run, threads, commands, tasksMoved };
}

it.effect("a thread in a project moves to another project and keeps its id", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      expect((yield* plan({ threadId: id("in-company"), projectId: personal })).mode).toBe("move");
      yield* move({ threadId: id("in-company"), projectId: personal });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: personal,
        worktreePath: null,
      });
      expect(w.tasksMoved).toEqual([{ threadIds: ["in-company"], projectId: personal }]);
      // Folder first, then the project: a failure between the two has a way back.
      expect(w.commands.map((command) => command.type)).toEqual([
        "thread.metadata.update",
        "thread.project.adopt-folder",
      ]);
      expect(w.commands[0]).toMatchObject({ worktreePath: "/me/app", branch: null });
    }),
  );
});

it.effect("a thread moves into No project with a folder of its own", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-company"), projectId: null });
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: scratch,
        worktreePath: "/scratch/new-in-company",
      });
    }),
  );
});

it.effect("moving one No project thread leaves the others where they are", () => {
  const w = world();
  w.threads.set("also-scratch", {
    ...liveThreadShell(id("also-scratch")),
    projectId: scratch,
    worktreePath: "/scratch/f2",
  });
  return w.run(
    Effect.gen(function* () {
      yield* move({ threadId: id("in-scratch"), projectId: personal });
      expect(w.threads.get("in-scratch")?.projectId).toBe(personal);
      expect(w.threads.get("also-scratch")).toMatchObject({
        projectId: scratch,
        worktreePath: "/scratch/f2",
      });
    }),
  );
});

it.effect("a thread with a worktree is offered a copy, and a move is refused", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      expect((yield* plan({ threadId: id("in-worktree"), projectId: personal })).mode).toBe("copy");
      const error = yield* Effect.flip(move({ threadId: id("in-worktree"), projectId: personal }));
      expect(error.message).toContain("Copy it into the project");
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("a No project thread is copied only when its folder holds files", () => {
  const w = world();
  return w.run(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "thread-move-" });
        w.threads.set("in-scratch", {
          ...(w.threads.get("in-scratch") as OrchestrationV2ThreadShell),
          worktreePath: folder,
        });
        const modeOf = Effect.map(
          plan({ threadId: id("in-scratch"), projectId: personal }),
          (result) => result.mode,
        );
        expect(yield* modeOf).toBe("move");
        yield* fs.makeDirectory(`${folder}/node_modules`);
        expect(yield* modeOf).toBe("move");
        yield* fs.writeFileString(`${folder}/notes.md`, "work in progress");
        expect(yield* modeOf).toBe("copy");
        yield* fs.remove(folder, { recursive: true });
        expect(yield* modeOf).toBe("move");
      }),
    ),
  );
});

it.effect("a move is refused while the thread has unfinished work", () => {
  const w = world({ running: ["busy"] });
  return w.run(
    Effect.gen(function* () {
      expect(yield* plan({ threadId: id("busy"), projectId: personal })).toMatchObject({
        mode: "refused",
        reason: "Finish or stop the current turn first.",
      });
      yield* Effect.flip(move({ threadId: id("busy"), projectId: personal }));
      expect(w.commands).toEqual([]);
    }),
  );
});

it.effect("a failed project change puts the folder back", () => {
  const w = world({ failAdopt: true });
  return w.run(
    Effect.gen(function* () {
      const before = w.threads.get("in-company");
      const error = yield* Effect.flip(move({ threadId: id("in-company"), projectId: personal }));
      expect(error.message).toContain("The project is busy.");
      expect(w.threads.get("in-company")).toMatchObject({
        projectId: company,
        worktreePath: before?.worktreePath,
        branch: before?.branch,
      });
      expect(w.tasksMoved).toEqual([]);
    }),
  );
});

it.effect(
  "a move ends the roles the thread held in the workspace it leaves, and says so first",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        yield* selection({ action: "set", relayOrigin, threadId: id("in-company") });
        yield* selection({
          action: "set",
          relayOrigin,
          projectId: company,
          threadId: id("in-company"),
        });
        expect(
          (yield* plan({ threadId: id("in-company"), projectId: personal })).endedRoles,
        ).toEqual([
          { role: "main", workspace: "Company" },
          { role: "project", project: company },
        ]);
        yield* move({ threadId: id("in-company"), projectId: personal });
        expect(yield* selection({ action: "get", relayOrigin })).toEqual({
          main: null,
          projects: {},
        });
      }),
    );
  },
);

it.effect("a move inside the workspace keeps the main role and ends the project role", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", relayOrigin, threadId: id("in-company") });
      yield* selection({
        action: "set",
        relayOrigin,
        projectId: company,
        threadId: id("in-company"),
      });
      yield* move({ threadId: id("in-company"), projectId: other });
      expect(yield* selection({ action: "get", relayOrigin })).toEqual({
        main: id("in-company"),
        projects: {},
      });
    }),
  );
});

it.effect("a copy is a new thread in the project and leaves the original in place", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const result = yield* copy({ threadId: id("in-worktree"), projectId: personal });
      expect(result.threadId).not.toBe(id("in-worktree"));
      expect(w.threads.get("in-worktree")).toMatchObject({
        projectId: company,
        worktreePath: "/wt/feature",
      });
      expect(w.threads.get(result.threadId)).toMatchObject({
        projectId: personal,
        worktreePath: null,
        branch: null,
      });
    }),
  );
});

it.effect("a copy that cannot be placed is removed, not left as a stray", () => {
  const w = world({ failAdopt: true });
  return w.run(
    Effect.gen(function* () {
      yield* Effect.flip(copy({ threadId: id("in-worktree"), projectId: personal }));
      const removed = w.commands.find((command) => command.type === "thread.delete");
      expect(removed).toBeDefined();
    }),
  );
});

it.effect(
  "Personal designates a main orchestrator, and a designated thread is never auto-settled",
  () => {
    const w = world();
    return w.run(
      Effect.gen(function* () {
        const result = yield* selection({ action: "set", threadId: id("in-personal") });
        expect(result.main).toBe(id("in-personal"));
        expect((yield* yield* designatedThreads).has(id("in-personal"))).toBe(true);
        yield* selection({ action: "set", threadId: null });
        expect((yield* yield* designatedThreads).has(id("in-personal"))).toBe(false);
      }),
    );
  },
);

it.effect("designating a thread outside the workspace needs the person to say it may move", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        selection({ action: "set", relayOrigin, threadId: id("in-personal") }),
      );
      expect(refused.message).toBe("Move this thread into Company first.");
      const moved = yield* selection({
        action: "set",
        relayOrigin,
        threadId: id("in-personal"),
        moveIn: true,
      });
      expect(moved.main).toBe(id("in-personal"));
      expect(w.threads.get("in-personal")?.projectId).toBe(scratch);
    }),
  );
});

it.effect("replacing a main orchestrator asks, and each answer gives its result", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", threadId: id("in-personal") });
      w.threads.set("second", { ...liveThreadShell(id("second")), projectId: scratch });
      const asked = yield* Effect.flip(selection({ action: "set", threadId: id("second") }));
      expect(asked.message).toContain("Choose whether to settle");
      expect((yield* selection({ action: "get" })).main).toBe(id("in-personal"));

      yield* selection({ action: "set", threadId: id("second"), replace: "keep" });
      expect((yield* selection({ action: "get" })).main).toBe(id("second"));
      expect(w.threads.get("in-personal")?.settledAt ?? null).toBeNull();

      yield* selection({ action: "set", threadId: id("in-personal"), replace: "settle" });
      expect((yield* selection({ action: "get" })).main).toBe(id("in-personal"));
      expect(w.threads.get("second")?.settledAt).toBeTruthy();
    }),
  );
});

it.effect("a replace that would settle a working thread changes nothing", () => {
  const w = world({ running: ["in-personal"] });
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", threadId: id("in-personal") });
      w.threads.set("second", { ...liveThreadShell(id("second")), projectId: scratch });
      const error = yield* Effect.flip(
        selection({ action: "set", threadId: id("second"), replace: "settle" }),
      );
      expect(error.message).toContain("still working");
      expect((yield* selection({ action: "get" })).main).toBe(id("in-personal"));
    }),
  );
});

it.effect("a thread is the main orchestrator of one workspace only", () => {
  const w = world();
  return w.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", relayOrigin, threadId: id("in-company") });
      const error = yield* Effect.flip(
        selection({ action: "set", threadId: id("in-company"), moveIn: true }),
      );
      expect(error.message).toContain("Retire this thread as main orchestrator for Company first.");
      yield* saveDesignations("personal", { main: null, projects: {} });
    }),
  );
});
