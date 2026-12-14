import { needsWorkspaceLookup } from "../NeedsWorkspace.ts";
import { Features, machineFeatureEnabled } from "../Features.ts";
import { readForMemory } from "../Workspaces.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
// oxlint-disable effecttsgo/node-builtin-import -- deletes exactly the files a saved patch holds.
// Banneret Hub: the part of worktree cleanup upstream does not have. It turns the shipped cleanup
// rules on once, writes every automatic removal to the server log, asks the owner about idle
// worktrees that hold unsaved work, and measures the disk worktrees use. Removal rules stay in
// storage cleanup; `guard.ts` is what keeps it away from unsaved work.
//
// One Needs you item per worktree. It is worked out on each read; only Keep is saved.
// "Unsaved work" is uncommitted, untracked or unpushed work, as `guard.ts` reads it.
//
// | state     | when                                              | saved          |
// | not asked | in use, not idle long enough, or nothing unsaved  | nothing        |
// | asking    | idle past the idle rule with unsaved work         | nothing        |
// | quiet     | Keep, while the worktree's fingerprint stays      | kept[path]     |
// Any change to the worktree changes the fingerprint: quiet goes back to asking.
//
// Archive patch and Delete run one at a time under the workspace lease, in this order. A step
// that fails stops the rest and moves the worktree back to its path.
//
// | step           | before it runs                                   | if it stops here               |
// | check          | same fingerprint, idle, no terminal, session or  | nothing changed                |
// |                | process, and everything fits in a patch          |                                |
// | set aside      | nothing is at `<path>.banneret-removing`         | nothing changed                |
// | check the copy | the moved folder passes the same check           | moved back                     |
// | save patch     | the patch replays to the same files              | moved back untouched           |
//   (no patch when a remote holds every commit and the tree is clean)
// | check again    | the moved folder passes the same check           | moved back, patch kept         |
// | clean          | every file still reads as the patch has it       | moved back; patch holds it     |
// | remove         | `git worktree remove` without --force            | moved back, patch kept         |
// | delete branch  | Delete only; never pushed, still at saved        | branch stays                   |
//
// A server that stops while the worktree is aside moves it back at its next start. When
// something else is at the path by then, both stay and the log names them (`setAside.ts`).
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  BANNERET_WORKTREES_WS_METHODS,
  BanneretWorktreeError,
  OrchestrationV2AppThreadJson,
  OrchestrationV2ProviderSessionJson,
  type KeptWorktree,
  type KeptWorktreeAction,
  type KeptWorktreeResult,
  type OrchestrationV2ThreadShell,
  type ServerSettings,
  type StorageCleanupReport,
  type TerminalSummary,
  type WorktreeDiskUsage,
  type ThreadId,
  type ProjectId,
} from "@t3tools/contracts";
import { resolveWorktreeT3Home } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import { forkParked } from "../../serverActivation.ts";
import * as Settings from "../../serverSettings.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { isLinkedWorktree, removeLinkedWorktree } from "../../vcs/worktreeRemoval.ts";
import { withWorkspaceLease } from "../../workspace/workspaceLease.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "../../worktreesDirectory.ts";
import { savePatch, stillHolds, unarchivableReason } from "./archive.ts";
import { createDiskReader } from "./disk.ts";
import {
  installHousekeepingScope,
  putBackDeletedFiles,
  runningProcessReason,
  unsavedWorkReason,
} from "./guard.ts";
import { occupied, putBack, recoverSetAside, SET_ASIDE_SUFFIX } from "./setAside.ts";
import { makeJanitorState } from "./state.ts";

const DAY_MS = 86_400_000;

/** The cleanup rules Banneret Hub ships on. A person or project may change any of them. */
export const SHIPPED_CLEANUP_RULES = {
  worktreeOnMerge: true,
  worktreeSettledAfterDays: 0,
  worktreeAfterDays: 7,
  worktreeOnDelete: true,
} as const;

const decodeThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);
const isWorktreeError = Schema.is(BanneretWorktreeError);
const refuse = (message: string) => new BanneretWorktreeError({ message });

interface Candidate {
  /** As the thread stored it; also the workspace lease's key. */
  readonly path: string;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly projectId: ProjectId;
  readonly idleSince: number;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
}

type ReviewItem = KeptWorktree & { readonly projectId: ProjectId };

// The stored Keep decision tracks disk state. A card also names the owner who saw it.
// A project move need not touch a single file in the worktree.
const reviewFingerprint = (item: ReviewItem, workspaceId: string) =>
  NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([workspaceId, item.projectId, item.threadId, item.path, item.fingerprint]),
    )
    .digest("hex");

interface Decision {
  readonly path: string;
  readonly fingerprint: string;
  readonly action: KeptWorktreeAction;
  /** Recheck the inbox scope inside the decision lock, after inspecting the current candidate. */
  readonly currentReview?: (item: ReviewItem) => Effect.Effect<string, BanneretWorktreeError>;
}

interface JanitorShape {
  /** Moves back any worktree an interrupted action or process check left aside. */
  readonly recover: Effect.Effect<void>;
  readonly seedRules: Effect.Effect<void>;
  readonly needs: Effect.Effect<
    ReadonlyArray<KeptWorktree & { readonly projectId: ProjectId }>,
    BanneretWorktreeError
  >;
  readonly resolve: (input: Decision) => Effect.Effect<KeptWorktreeResult, BanneretWorktreeError>;
  readonly disk: Effect.Effect<WorktreeDiskUsage, BanneretWorktreeError>;
}

const notRunning = Effect.fail(refuse("Worktree cleanup is not running on this machine."));

// A reference, like the other fork services, so upstream's server tests need no new layer.
// serverWiring.test.ts boots the real server to catch a dropped provide line.
export class WorktreeJanitor extends Context.Reference<JanitorShape>(
  "t3/banneret/worktrees/Janitor/WorktreeJanitor",
  {
    defaultValue: () => ({
      recover: Effect.void,
      seedRules: Effect.void,
      needs: notRunning,
      resolve: () => notRunning,
      disk: notRunning,
    }),
  },
) {}

/** When the thread last did something. PR metadata refreshes do not reset the inactivity clock. */
const lastActivityAt = (thread: OrchestrationV2ThreadShell): number =>
  Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      thread.latestRunRequestedAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)])),
  );

export const logRemovals = (report: StorageCleanupReport) =>
  Effect.forEach(
    report.entries.filter((entry) => entry.kind === "worktree" && entry.outcome === "removed"),
    (entry) =>
      Effect.logInfo("banneret worktree removed by cleanup", {
        path: entry.path,
        reason: entry.reason,
        trigger: report.trigger,
        threadId: entry.threadId,
      }),
    { discard: true },
  );

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const terminals = yield* TerminalManager.TerminalManager;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const home = yield* HostProcess.HomeDirectory;
  // Windows refuses to move a folder with an open file or a running program in it, and Git's
  // own message does not say so.
  const moveHint = (yield* HostProcess.isWindows)
    ? " A program may have a file open in it, or be running there. Close it and try again."
    : "";
  const state = yield* makeJanitorState(config.stateDir);
  const actions = yield* Semaphore.make(1);
  const clock = yield* Clock.Clock;
  const disk = createDiskReader(() => clock.currentTimeMillisUnsafe());
  const withFiles = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  // A missing path resolves through the nearest folder that exists, so a worktree moved aside
  // still compares equal to itself under a linked parent.
  const realPath = (target: string): Effect.Effect<string> =>
    fs.realPath(target).pipe(
      Effect.catch(() => {
        const resolved = path.resolve(target);
        const parent = path.dirname(resolved);
        return parent === resolved
          ? Effect.succeed(resolved)
          : realPath(parent).pipe(Effect.map((real) => path.join(real, path.basename(resolved))));
      }),
    );
  const within = (root: string, target: string) => {
    const relative = path.relative(root, target);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  // As in storage cleanup: a git worktree's dev home is seeded from real data, so only its own
  // worktree folder is ever touched or measured.
  const worktreeDirectories = Effect.fnUntraced(function* (settings: ServerSettings) {
    const devHome =
      (yield* withFiles(resolveWorktreeT3Home(config.baseDir))) === path.resolve(config.baseDir);
    return devHome
      ? [config.worktreesDir]
      : managedWorktreesDirectories(settings, config.worktreesDir, path, home);
  });

  const boundThreads = Effect.fnUntraced(function* () {
    const snapshot = yield* projections.getShellSnapshot().pipe(NodeSqliteClient.readOnly);
    return [...snapshot.threads, ...snapshot.archivedThreads].filter(
      (thread) => thread.worktreePath !== null && thread.deletedAt === null,
    );
  });

  const deletedThreads = Effect.fnUntraced(function* () {
    const rows = yield* sql<{ payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NOT NULL AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
    `.pipe(NodeSqliteClient.readOnly);
    return yield* Effect.forEach(rows, (row) => decodeThread(row.payload_json));
  });

  const features = yield* Features;
  const environment = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const scopeServices = yield* Effect.context<Effect.Services<typeof readForMemory>>();
  const housekeepingAllowed = Effect.fn("BanneretWorktrees.scope")(function* (
    ids: ReadonlyArray<ProjectId>,
  ) {
    if (environment._tag === "None") return yield* features.enabled("worktreeHousekeeping");
    const id = yield* environment.value.getEnvironmentId;
    const owners = ownersByKey(yield* readForMemory);
    const projects = (yield* projectStore.listShells()).filter((project) =>
      ids.includes(project.id),
    );
    if (projects.length === 0) return yield* features.enabled("worktreeHousekeeping");
    for (const project of projects) {
      const owner = ownerOf(owners, project, id);
      if (
        owner === null ||
        !(yield* features.enabled("worktreeHousekeeping", owner?.relay?.origin, owner?.id))
      )
        return false;
    }
    return true;
  }, Effect.provideContext(scopeServices));
  const allowPath = Effect.fn("BanneretWorktrees.allowPath")(
    function* (cwd: string) {
      const bound = [...(yield* boundThreads()), ...(yield* deletedThreads())].filter(
        (thread) =>
          thread.worktreePath !== null && path.resolve(thread.worktreePath) === path.resolve(cwd),
      );
      return yield* housekeepingAllowed(bound.map((thread) => thread.projectId));
    },
    Effect.provideContext(scopeServices),
    Effect.orElseSucceed(() => false),
  );

  /** Worktrees whose threads have all been quiet for longer than the idle rule. */
  const candidates = Effect.fnUntraced(function* (settings: ServerSettings, now: number) {
    const found = new Map<string, Candidate>();
    const groups = new Map<string, OrchestrationV2ThreadShell[]>();
    for (const thread of yield* boundThreads()) {
      const key = yield* realPath(thread.worktreePath!);
      groups.set(key, [...(groups.get(key) ?? []), thread]);
    }
    const idle = (projectId: ProjectId, since: number) => {
      const days = resolveWorktreeCleanup(settings, projectId).worktreeAfterDays;
      return days !== null && since < now - days * DAY_MS;
    };
    for (const [key, threads] of groups) {
      const owner =
        threads.find((thread) => thread.lineage.relationshipToParent !== "subagent") ?? threads[0]!;
      const since = Math.max(...threads.map(lastActivityAt));
      if (!idle(owner.projectId, since)) continue;
      if (
        !threads.every((thread) => StorageCleanup.storageCleanupThreadIdle(thread, now, settings))
      )
        continue;
      found.set(key, {
        path: path.resolve(owner.worktreePath!),
        threadId: owner.id,
        threadTitle: owner.title,
        projectId: owner.projectId,
        idleSince: since,
        threads,
      });
    }
    // A deleted thread's worktree with unsaved work has nobody else to ask about it.
    for (const thread of yield* deletedThreads()) {
      if (thread.worktreePath === null || thread.deletedAt === null) continue;
      const key = yield* realPath(thread.worktreePath);
      if (groups.has(key) || found.has(key)) continue;
      const since = DateTime.toEpochMillis(thread.deletedAt);
      if (
        !idle(thread.projectId, since) ||
        !resolveWorktreeCleanup(settings, thread.projectId).worktreeOnDelete
      )
        continue;
      found.set(key, {
        path: path.resolve(thread.worktreePath),
        threadId: thread.id,
        threadTitle: thread.title,
        projectId: thread.projectId,
        idleSince: since,
        threads: [],
      });
    }
    return [...found.values()];
  });

  const run = Effect.fnUntraced(function* (cwd: string, args: ReadonlyArray<string>) {
    const result = yield* git.execute({
      operation: "BanneretWorktrees.janitor",
      cwd,
      args,
      maxOutputBytes: 8 * 1024 * 1024,
      appendTruncationMarker: true,
    });
    return result.stdout;
  });
  const branchOf = (cwd: string) =>
    run(cwd, ["branch", "--show-current"]).pipe(Effect.map((text) => text.trim() || null));

  /** What an owner saw: the commit, the branch, and each changed file's size and time. */
  const fingerprintOf = Effect.fnUntraced(function* (cwd: string) {
    const head = yield* run(cwd, ["rev-parse", "HEAD"]);
    const branch = yield* branchOf(cwd);
    const status = yield* run(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const hash = NodeCrypto.createHash("sha256").update(`${head}\0${branch}\0${status}`);
    for (const record of status.split("\0").filter(Boolean)) {
      const file = /^.. /.test(record) ? record.slice(3) : record;
      const stat = yield* Effect.promise(() =>
        NodeFSP.lstat(NodePath.join(cwd, file)).then(
          (info) => `${info.size}:${info.mtimeMs}`,
          () => "gone",
        ),
      );
      hash.update(`\0${stat}`);
    }
    return hash.digest("hex");
  });

  const managedRoots = Effect.fnUntraced(function* (settings: ServerSettings) {
    const roots: string[] = [];
    for (const directory of yield* worktreeDirectories(settings)) {
      const root = yield* fs.realPath(directory).pipe(Effect.orElseSucceed(() => null));
      if (root !== null && !isFilesystemRoot(root, path)) roots.push(root);
    }
    return roots;
  });

  /** The item for a candidate, or null when there is nothing to ask. */
  const inspect = Effect.fnUntraced(
    function* (candidate: Candidate, roots: ReadonlyArray<string>, now: number) {
      const real = yield* fs.realPath(candidate.path);
      const parent = yield* fs.realPath(path.dirname(candidate.path));
      if (real !== path.join(parent, path.basename(candidate.path))) return null;
      if (!roots.some((root) => root !== real && within(root, real))) return null;
      // Task folders with several repositories are not linked worktrees and are not asked about.
      if (!(yield* withFiles(isLinkedWorktree(candidate.path)))) return null;
      const reason = yield* unsavedWorkReason(git, candidate.path);
      if (reason === null) return null;
      return {
        path: candidate.path,
        threadId: candidate.threadId,
        projectId: candidate.projectId,
        threadTitle: candidate.threadTitle,
        branch: yield* branchOf(candidate.path),
        reason: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}`,
        idleDays: Math.floor((now - candidate.idleSince) / DAY_MS),
        fingerprint: yield* fingerprintOf(candidate.path),
      } satisfies KeptWorktree & { readonly projectId: ProjectId };
    },
    // Gone, or not readable as a worktree: there is nothing to ask about.
    Effect.orElseSucceed(() => null),
  );

  const asFailure = (message: string) => (cause: unknown) =>
    isWorktreeError(cause)
      ? Effect.fail(cause)
      : Effect.logWarning(message, { cause }).pipe(
          Effect.andThen(
            Effect.fail(refuse(cause instanceof Error ? `${message}: ${cause.message}` : message)),
          ),
        );

  const needs = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings;
    const now = yield* Clock.currentTimeMillis;
    const roots = yield* managedRoots(settings);
    const { kept } = yield* state.read;
    const items: Array<KeptWorktree & { projectId: ProjectId }> = [];
    for (const candidate of yield* candidates(settings, now)) {
      if (!(yield* housekeepingAllowed(candidate.threads.map((thread) => thread.projectId))))
        continue;
      const item = yield* inspect(candidate, roots, now);
      if (item !== null && kept[item.path] !== item.fingerprint) items.push(item);
    }
    return items.toSorted((a, b) => b.idleDays - a.idleDays);
  }).pipe(Effect.catch(asFailure("Worktrees could not be checked")));

  /** The terminals open now: the first thing a new metadata listener is told. */
  const openTerminals = Effect.suspend(() => {
    let open: ReadonlyArray<TerminalSummary> = [];
    return terminals
      .subscribeMetadata((event) =>
        Effect.sync(() => {
          if (event.type === "snapshot") open = event.terminals;
        }),
      )
      .pipe(
        Effect.map((unsubscribe) => {
          unsubscribe();
          return open.filter(
            (terminal) => terminal.status === "starting" || terminal.status === "running",
          );
        }),
      );
  });

  /**
   * Why the worktree cannot be removed right now, whatever it holds. Threads, terminals and
   * sessions name its own path; processes are looked for in `folder`, where its files are now.
   */
  const inUseReason = Effect.fnUntraced(function* (
    worktreePath: string,
    folder: string,
    settings: ServerSettings,
  ) {
    const real = yield* realPath(worktreePath);
    const now = yield* Clock.currentTimeMillis;
    const bound: OrchestrationV2ThreadShell[] = [];
    for (const thread of yield* boundThreads())
      if ((yield* realPath(thread.worktreePath!)) === real) bound.push(thread);
    if (!bound.every((thread) => StorageCleanup.storageCleanupThreadIdle(thread, now, settings)))
      return "A thread in it is running or has pending work.";
    if (
      bound.filter(
        (thread) =>
          thread.lineage.relationshipToParent !== "subagent" && thread.lineage.sideChat !== true,
      ).length > 1
    )
      return "Several threads share it.";
    for (const project of yield* projectStore.listShells())
      if (within(real, yield* realPath(project.workspaceRoot)))
        return "It contains a project checkout.";
    for (const terminal of yield* openTerminals)
      for (const used of [terminal.worktreePath, terminal.cwd])
        if (used !== null && within(real, yield* realPath(used)))
          return "A terminal is open in it.";
    const sessions = yield* sql<{ payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_provider_sessions
      WHERE status != 'stopped'
    `.pipe(NodeSqliteClient.readOnly);
    for (const row of sessions) {
      const session = yield* decodeSession(row.payload_json);
      if (
        within(real, yield* realPath(session.cwd)) &&
        (yield* providerSessions.isLive(session.id))
      )
        return "A provider session is still open in it.";
    }
    const running = yield* runningProcessReason(folder);
    return running === null ? null : `It cannot be removed: ${running}.`;
  });

  /** True when the branch was never pushed and may go with its worktree. */
  const deleteLocalBranch = Effect.fnUntraced(function* (
    repository: string,
    branch: string,
    savedHead: string,
  ) {
    const pushed = yield* run(repository, [
      "for-each-ref",
      "--format=%(refname)",
      `refs/remotes/*/${branch}`,
    ]);
    const remoteHeads = yield* run(repository, [
      "for-each-ref",
      "--format=%(symref:lstrip=3)",
      "refs/remotes/*/HEAD",
    ]);
    const defaults = new Set(["main", "master", ...remoteHeads.split("\n")]);
    if (pushed.trim() !== "" || defaults.has(branch)) return false;
    const tip = yield* run(repository, ["rev-parse", `refs/heads/${branch}`]);
    if (tip.trim() !== savedHead) return false;
    // Git still refuses a branch that another worktree or the project has checked out.
    yield* run(repository, ["branch", "-D", "--", branch]);
    return true;
  });

  const remove = Effect.fnUntraced(function* (
    item: KeptWorktree,
    action: "archive" | "delete",
    settings: ServerSettings,
    projectRoot: string | undefined,
  ) {
    const original = item.path;
    const aside = `${original}${SET_ASIDE_SUFFIX}`;
    const changed = Effect.fn("BanneretWorktrees.changed")(function* (folder: string) {
      if ((yield* fingerprintOf(folder)) !== item.fingerprint)
        return "The worktree changed. Look at it again before deciding.";
      return yield* inUseReason(original, folder, settings);
    });
    const before = yield* changed(original);
    if (before !== null) return yield* refuse(before);
    const unarchivable = yield* unarchivableReason(git, original);
    if (unarchivable !== null) return yield* refuse(`Nothing was removed. ${unarchivable}`);
    if (yield* occupied(aside))
      return yield* refuse(`Nothing was removed. ${aside} already exists.`);
    const commonDir = path.resolve(
      original,
      (yield* run(original, ["rev-parse", "--git-common-dir"])).trim(),
    );
    const repository = path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir;

    /** Saves and removes the moved folder. Nothing here reaches the worktree's own path. */
    const removeSetAside = Effect.gen(function* () {
      const moved = yield* changed(aside);
      if (moved !== null) return yield* refuse(`Nothing was removed. ${moved}`);
      const stamp = DateTime.formatIso(yield* DateTime.now).replace(/[-:.]/g, "");
      const name = (item.branch ?? path.basename(original))
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .slice(0, 80);
      const saved = yield* savePatch(git, {
        cwd: aside,
        directory: path.join(config.baseDir, "archive", "worktrees"),
        name: `${name}-${stamp}`,
      });
      const savedAt = saved.path === null ? "" : ` The patch is saved at ${saved.path}.`;
      if (saved.path !== null)
        yield* Effect.logInfo("banneret worktree patch saved", {
          path: original,
          patch: saved.path,
        });
      const kept = (why: string) => refuse(`${why}${savedAt}`);

      const again = yield* changed(aside);
      if (again !== null) return yield* kept(`Nothing was removed. ${again}`);
      const branch = yield* branchOf(aside);

      // Make the tree clean by deleting only what the patch holds, so the removal needs no
      // --force. A file that appeared meanwhile stays, and Git then refuses to remove the tree.
      yield* Effect.gen(function* () {
        const untracked = (yield* run(aside, ["ls-files", "--others", "--exclude-standard", "-z"]))
          .split("\0")
          .filter(Boolean);
        // Last before anything is discarded: every file still reads as the patch holds it.
        if (!(yield* stillHolds(git, aside, saved)))
          return yield* refuse("A file changed while the patch was saved.");
        yield* run(aside, ["reset", "--hard", "--quiet", "HEAD"]);
        yield* Effect.tryPromise({
          try: async () => {
            for (const file of untracked)
              await NodeFSP.rm(NodePath.join(aside, file), { force: true });
          },
          catch: (cause) =>
            refuse(cause instanceof Error ? cause.message : "A saved file could not be deleted"),
        });
        yield* withFiles(
          removeLinkedWorktree({
            operation: "BanneretWorktrees.remove",
            cwd: repository,
            worktreePath: aside,
            force: false,
            execute: git.execute,
            run: (args) => run(repository, args),
          }).pipe(
            Effect.tapError((error) => putBackDeletedFiles(git, aside, error)),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        );
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("banneret worktree removal failed", { path: original, cause }).pipe(
            Effect.andThen(
              Effect.fail(kept(`The worktree could not be removed: ${(cause as Error).message}.`)),
            ),
          ),
        ),
      );
      return { saved, branch };
    });

    const moveBack = putBack(git, aside, original).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("banneret worktree is still set aside", {
          path: original,
          at: aside,
          cause,
        }),
      ),
    );
    const { saved, branch } = yield* Effect.acquireUseRelease(
      run(repository, ["worktree", "move", "--", original, aside]).pipe(
        Effect.tapError(() => moveBack),
        Effect.mapError((cause) =>
          refuse(
            `Nothing was removed. The worktree could not be set aside: ${cause.message}${moveHint}`,
          ),
        ),
      ),
      () => removeSetAside,
      // After a removal there is nothing left to move.
      () => moveBack,
    ).pipe(
      Effect.catch((cause) =>
        occupied(aside).pipe(
          Effect.flatMap((left) =>
            Effect.fail(left ? refuse(`${cause.message} The worktree is now at ${aside}.`) : cause),
          ),
        ),
      ),
    );

    const deletedBranch =
      action === "delete" && branch !== null
        ? yield* deleteLocalBranch(repository, branch, saved.head).pipe(
            Effect.map((deleted) => (deleted ? branch : null)),
            Effect.catch((cause) =>
              Effect.logWarning("banneret worktree branch was kept", { branch, cause }).pipe(
                Effect.as(null),
              ),
            ),
          )
        : null;
    yield* Effect.logInfo("banneret worktree removed", {
      path: original,
      action,
      branch,
      deletedBranch,
      patch: saved.path,
    });
    if (projectRoot !== undefined) yield* gitManager.invalidateStatus(projectRoot);
    return { archivePath: saved.path, deletedBranch } satisfies KeptWorktreeResult;
  });

  const decide = Effect.fn("BanneretWorktrees.decide")(function* (input: Decision) {
    const settings = yield* settingsService.getSettings;
    const now = yield* Clock.currentTimeMillis;
    // The client names a path; only a worktree that is being asked about can be acted on.
    const candidate = (yield* candidates(settings, now)).find((entry) => entry.path === input.path);
    if (
      candidate &&
      !(yield* housekeepingAllowed(candidate.threads.map((thread) => thread.projectId)))
    )
      return yield* new BanneretWorktreeError({
        code: "feature_unavailable",
        message: "Worktree housekeeping is off in this workspace.",
      });
    const item =
      candidate === undefined
        ? null
        : yield* inspect(candidate, yield* managedRoots(settings), now);
    if (candidate === undefined || item === null)
      return yield* refuse("This worktree no longer waits for a decision.");
    const current = input.currentReview ? yield* input.currentReview(item) : item.fingerprint;
    if (current !== input.fingerprint)
      return yield* refuse("The worktree changed. Look at it again before deciding.");
    if (input.action === "keep") {
      yield* state.update((current) => ({
        ...current,
        kept: { ...current.kept, [item.path]: item.fingerprint },
      }));
      return { archivePath: null, deletedBranch: null };
    }
    const project = (yield* projectStore.listShells()).find(
      (entry) => entry.id === candidate.projectId,
    );
    const result = yield* withWorkspaceLease(
      item.path,
      remove(item, input.action, settings, project?.workspaceRoot),
    );
    yield* state.update((current) => {
      const { [item.path]: _removed, ...kept } = current.kept;
      return { ...current, kept };
    });
    return result;
  });

  const seedRules = Effect.gen(function* () {
    if ((yield* state.read).rulesSeeded) return;
    const rules = (yield* settingsService.getSettings).storageCleanup;
    // Rules someone already turned on are theirs; they stay as they are.
    if (
      rules.worktreeAfterDays === null &&
      rules.worktreeSettledAfterDays === null &&
      !rules.worktreeOnMerge &&
      !rules.worktreeOnDelete &&
      !rules.worktreeUnchanged
    ) {
      yield* settingsService.updateSettings({
        storageCleanup: {
          ...SHIPPED_CLEANUP_RULES,
          // "Edited tracked files" also deletes the files of scratch folders, which Git does not
          // hold. Turning the rules on must not start that.
          ...(rules.worktreeKeepWhen === "tracked-changes"
            ? { worktreeKeepWhen: "uncommitted-changes" as const }
            : {}),
        },
      });
      yield* Effect.logInfo("banneret worktree cleanup turned on", SHIPPED_CLEANUP_RULES);
    }
    yield* state.update((current) => ({ ...current, rulesSeeded: true }));
  }).pipe(
    // Tried again at the next start.
    Effect.catchCause((cause) =>
      Effect.logWarning("banneret worktree cleanup rules were not set", { cause }),
    ),
  );

  const recover = Effect.gen(function* () {
    const roots = yield* managedRoots(yield* settingsService.getSettings);
    const recorded: string[] = [];
    for (const thread of [...(yield* boundThreads()), ...(yield* deletedThreads())]) {
      if (thread.worktreePath === null) continue;
      // As in cleanup: nothing outside the managed folders is ever touched.
      const real = yield* realPath(thread.worktreePath);
      if (roots.some((root) => root !== real && within(root, real))) recorded.push(real);
    }
    yield* recoverSetAside(git, roots, recorded);
  }).pipe(
    actions.withPermit,
    // Never in the way of a start; tried again at the next one.
    Effect.catchCause((cause) =>
      Effect.logWarning("banneret set-aside worktrees were not checked", { cause }),
    ),
  );

  const diskUsage = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings;
    const directories = yield* worktreeDirectories(settings);
    // The current location is where new worktrees go; its disk is the one that fills.
    const current =
      managedWorktreesDirectories(
        { worktreesDirectory: settings.worktreesDirectory, previousWorktreesDirectories: [] },
        config.worktreesDir,
        path,
        home,
      ).at(-1) ?? config.worktreesDir;
    return yield* Effect.tryPromise({
      try: () =>
        disk.read(directories.includes(current) ? current : config.worktreesDir, directories),
      catch: () => refuse("Disk use could not be read"),
    });
  }).pipe(Effect.catch(asFailure("Disk use could not be read")));

  return {
    recover,
    seedRules,
    scope: installHousekeepingScope(config.stateDir, allowPath),
    needs,
    resolve: Effect.fn("BanneretWorktrees.resolve")(function* (input) {
      return yield* actions
        .withPermit(decide(input))
        .pipe(Effect.catch(asFailure("The action failed")));
    }),
    disk: diskUsage,
  } satisfies JanitorShape & { scope: Effect.Effect<unknown, never, import("effect/Scope").Scope> };
});

export const layer = Layer.effect(
  WorktreeJanitor,
  Effect.gen(function* () {
    const janitor = yield* make;
    yield* janitor.scope;
    const cleanup = yield* StorageCleanup.StorageCleanup;
    // Before the server resumes any thread, so none finds its worktree missing.
    yield* janitor.recover;
    yield* forkParked(janitor.seedRules);
    yield* forkParked(
      Stream.runForEach(cleanup.reports, (report) =>
        report === null ? Effect.void : logRemovals(report),
      ),
    );
    return janitor;
  }),
);

type Place = Pick<OrchestrationV2ThreadShell, "id" | "projectId">;

/** Listing and deciding must use the same workspace resolver, with a fresh lookup on each action. */
export const worktreeReviewHandlers = <E, R>(
  lookup: (
    threads: ReadonlyArray<Place>,
  ) => Effect.Effect<(thread: Place) => string | undefined, E, R>,
) => ({
  [BANNERET_WORKTREES_WS_METHODS.needs]: Effect.fn(
    function* ({ workspaceId }: { workspaceId: string }) {
      const items = yield* (yield* WorktreeJanitor).needs;
      if (items.length === 0) return [];
      const shells = items.map(({ threadId: id, projectId }) => ({ id, projectId }));
      const workspaceOf = yield* lookup(shells);
      return items.flatMap((item) => {
        const { projectId, ...card } = item;
        return workspaceOf({ id: item.threadId, projectId }) === workspaceId
          ? [{ ...card, fingerprint: reviewFingerprint(item, workspaceId) }]
          : [];
      });
    },
    Effect.mapError((cause) =>
      isWorktreeError(cause) ? cause : refuse("Worktree ownership could not be read."),
    ),
  ),
  [BANNERET_WORKTREES_WS_METHODS.resolve]: Effect.fn(function* (
    input: Omit<Decision, "currentReview">,
  ) {
    const services = yield* Effect.context<R>();
    const janitor = yield* WorktreeJanitor;
    return yield* janitor.resolve({
      ...input,
      currentReview: (item) => {
        const thread = { id: item.threadId, projectId: item.projectId };
        return lookup([thread]).pipe(
          Effect.provideContext(services),
          Effect.mapError(() => refuse("Worktree ownership could not be read.")),
          Effect.flatMap((workspaceOf) => {
            const workspaceId = workspaceOf(thread);
            return workspaceId === undefined
              ? Effect.fail(refuse("Worktree ownership could not be read."))
              : Effect.succeed(reviewFingerprint(item, workspaceId));
          }),
        );
      },
    });
  }),
});

export const rpcHandlers = {
  ...worktreeReviewHandlers(needsWorkspaceLookup),
  [BANNERET_WORKTREES_WS_METHODS.disk]: ({
    workspaceId,
  }: {
    readonly workspaceId?: string | null;
  }) =>
    Effect.flatMap(machineFeatureEnabled("worktreeHousekeeping", workspaceId), (on) =>
      on
        ? Effect.flatMap(WorktreeJanitor, (janitor) => janitor.disk)
        : Effect.fail(
            new BanneretWorktreeError({
              code: "feature_unavailable",
              message: "Worktree housekeeping is off in this workspace.",
            }),
          ),
    ),
};
