import { resolveWorkspacePolicy, type WorkspacePolicyTarget } from "./workspacePolicy.ts";
import {
  OrchestratorDesignations,
  ThreadHandoffError,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { ThreadId } from "@t3tools/contracts";
import * as ServerConfig from "../config.ts";
import { workspacesFilePath } from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

/** One lock for every change to the designations file, and for every move that rewrites it. */
export const designationLock = Semaphore.makeUnsafe(1);
const startingHandoffs = new Set<ThreadId>();
export const handoffIsStarting = (id: ThreadId) => startingHandoffs.has(id);

// Keep MAIN designation and handoff admission ordered until the handoff has a persisted state.
export const reserveHandoffStart = (id: ThreadId) =>
  Effect.acquireRelease(
    designationLock.withPermits(1)(
      Effect.gen(function* () {
        if (handoffIsStarting(id))
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: "This thread's move is already starting.",
          });
        startingHandoffs.add(id);
      }),
    ),
    () =>
      Effect.sync(() => {
        startingHandoffs.delete(id);
      }),
  );
export const mainOrchestratorRequestRequired = (target: WorkspacePolicyTarget) =>
  Effect.map(resolveWorkspacePolicy("deviceConfirmation", target), (confirmation) =>
    confirmation
      ? "Only a confirmed device of the person can change the main orchestrator."
      : "Ask your person to make this main orchestrator change.",
  );

/** A replay of an exact change that the person authorized. */
export const ConfirmedMainChange = Context.Reference<"set" | "clear" | undefined>(
  "banneret/ConfirmedMainChange",
  { defaultValue: () => undefined },
);
const subscribers = new Map<string, Set<Queue.Queue<void>>>();
const anySubscribers = new Set<Queue.Queue<void>>();
const subscriptionKey = (file: string, workspaceId: string) => file + "\0" + workspaceId;
let revision = 0;

const fileSchema = Schema.fromJsonString(Schema.Record(Schema.String, OrchestratorDesignations));
const decode = Schema.decodeEffect(fileSchema);
const encode = Schema.encodeEffect(fileSchema);
export const emptyDesignations: OrchestratorDesignations = { main: null, projects: {} };
const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  const dir = path.dirname(yield* workspacesFilePath);
  return { dir, file: path.join(dir, "orchestrators.json") };
});
/** Whether a thread can still hold a role: not archived, deleted, settled or moved to another machine. */
export const isActiveThread = (
  thread: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "deletedAt" | "settledAt" | "settledOverride" | "handoff"
  >,
) =>
  !thread.archivedAt &&
  !thread.deletedAt &&
  !thread.settledAt &&
  thread.settledOverride !== "settled" &&
  thread.handoff?.state !== "departed";

export const readDesignations = Effect.gen(function* () {
  const { file } = yield* location;
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(file))
    ? yield* fs.readFileString(file).pipe(Effect.flatMap(decode))
    : {};
});

/** Every saved change to any workspace's designations: a thread's role, and its defaults, follow it. */
export const anyDesignationChange = Stream.unwrap(
  Effect.gen(function* () {
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => anySubscribers.add(queue)),
      () => Effect.sync(() => anySubscribers.delete(queue)),
    );
    return Stream.fromQueue(queue);
  }),
);

export const designationChanges = (workspaceId: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { file } = yield* location;
      const key = subscriptionKey(file, workspaceId);
      const queue = yield* Queue.sliding<void>(1);
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const workspace = subscribers.get(key) ?? new Set<Queue.Queue<void>>();
          workspace.add(queue);
          subscribers.set(key, workspace);
          return workspace;
        }),
        (workspace) =>
          Effect.sync(() => {
            workspace.delete(queue);
            if (workspace.size === 0) subscribers.delete(key);
          }),
      );
      return Stream.fromQueue(queue).pipe(
        Stream.prepend([undefined]),
        Stream.map(() => ++revision),
      );
    }),
  );

/** A main clears the setup choice. Losing it reopens setup unless the caller supplies a choice. */
export function designationView(
  before: OrchestratorDesignations,
  next: OrchestratorDesignations,
): OrchestratorDesignations {
  const choice =
    next.main !== null ? undefined : (next.choice ?? (before.main ? "deferred" : before.choice));
  return { main: next.main, projects: next.projects, ...(choice ? { choice } : {}) };
}
const writeDesignations = Effect.fn(function* (
  workspaceId: string,
  all: Readonly<Record<string, OrchestratorDesignations>>,
  saved: OrchestratorDesignations,
) {
  const { file, dir } = yield* location;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(file + ".new", yield* encode({ ...all, [workspaceId]: saved }));
  yield* retryLockedRename(fs.rename(file + ".new", file)).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        const workspace = subscribers.get(subscriptionKey(file, workspaceId));
        if (workspace) for (const queue of workspace) Queue.offerUnsafe(queue, undefined);
        for (const queue of anySubscribers) Queue.offerUnsafe(queue, undefined);
      }),
    ),
    Effect.uninterruptible,
  );
  return saved;
});

export const saveDesignations = Effect.fn(function* (
  workspaceId: string,
  next: OrchestratorDesignations,
) {
  const all = yield* readDesignations;
  return yield* writeDesignations(
    workspaceId,
    all,
    designationView(all[workspaceId] ?? emptyDesignations, next),
  );
});

/** The caller holds designationLock. Use the stored record so unresolvable slots survive unchanged. */
export const saveProjectDesignationLocked = Effect.fn(function* (
  workspaceId: string,
  projectId: string,
  holder: ThreadId | null,
) {
  const all = yield* readDesignations;
  const stored = all[workspaceId] ?? emptyDesignations;
  const projects = { ...stored.projects, ...(holder === null ? {} : { [projectId]: holder }) };
  if (holder === null) delete projects[projectId];
  return yield* writeDesignations(workspaceId, all, { ...stored, projects });
});

/** The caller holds designationLock. Puts the main slot and the setup answer back as they were. */
export const restoreMainLocked = Effect.fn(function* (
  workspaceId: string,
  before: OrchestratorDesignations,
) {
  const all = yield* readDesignations;
  const { projects } = all[workspaceId] ?? emptyDesignations;
  return yield* writeDesignations(workspaceId, all, { ...before, projects });
});

// Roles the relay refused for good in a background publish, one per relay and slot, so that no later
// sync or restart sends the same one again. A change to the slot through the app or a tool forgets it.
// The caller holds designationLock. States: docs/hub/map/orchestrators.md, "A role the relay refuses".
const RefusedRecord = Schema.Struct({
  threadId: Schema.String,
  revision: Schema.NullOr(Schema.String),
});
const refusalsSchema = Schema.fromJsonString(Schema.Record(Schema.String, RefusedRecord));
const refusalsFile = Effect.gen(function* () {
  const path = yield* Path.Path;
  const { dir } = yield* location;
  return { dir, file: path.join(dir, "orchestrator-refusals.json") };
});
/** A file that cannot be read counts as empty: the cost is one more refused call. */
const readRefusals = Effect.gen(function* () {
  const { file } = yield* refusalsFile;
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeEffect(refusalsSchema)),
    Effect.orElseSucceed((): typeof refusalsSchema.Type => ({})),
  );
});
const writeRefusals = Effect.fn(function* (next: typeof refusalsSchema.Type) {
  const { dir, file } = yield* refusalsFile;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(file + ".new", yield* Schema.encodeEffect(refusalsSchema)(next));
  yield* retryLockedRename(fs.rename(file + ".new", file));
});
const refusalKey = (relayOrigin: string, slot: string) => `${relayOrigin} ${slot}`;

export const wasRefused = Effect.fn(function* (
  relayOrigin: string,
  slot: string,
  record: typeof RefusedRecord.Type,
) {
  const refused = (yield* readRefusals)[refusalKey(relayOrigin, slot)];
  return refused?.threadId === record.threadId && refused.revision === record.revision;
});

export const rememberRefusal = Effect.fn(function* (
  relayOrigin: string,
  slot: string,
  record: typeof RefusedRecord.Type,
) {
  yield* writeRefusals({ ...(yield* readRefusals), [refusalKey(relayOrigin, slot)]: record });
});

export const forgetRefusal = Effect.fn(function* (relayOrigin: string, slot: string) {
  const { [refusalKey(relayOrigin, slot)]: refused, ...rest } = yield* readRefusals;
  if (refused !== undefined) yield* writeRefusals(rest);
});

/** Takes every role a thread holds out of one workspace's designations, or of all of them. */
export const dropThreadRoles = Effect.fn("BanneretOrchestrator.dropThreadRoles")(function* (
  threadId: ThreadId,
  keeps: (workspace: string, role: "main" | { readonly project: string }) => boolean = () => false,
) {
  const all = yield* readDesignations;
  for (const [workspace, state] of Object.entries(all)) {
    const main = state.main === threadId && !keeps(workspace, "main");
    const projects = Object.entries(state.projects).filter(
      ([project, id]) => id === threadId && !keeps(workspace, { project }),
    );
    if (!main && projects.length === 0) continue;
    yield* saveDesignations(workspace, {
      main: main ? null : state.main,
      projects: Object.fromEntries(
        Object.entries(state.projects).filter(
          ([project]) => !projects.some(([p]) => p === project),
        ),
      ),
    });
  }
});

/** Where the designated threads come from instead of the file; only tests set it. */
export const DesignationsSource = Context.Reference<Effect.Effect<ReadonlySet<ThreadId>> | null>(
  "t3/banneret/DesignationsSource",
  { defaultValue: () => null },
);

/**
 * Built once, with the services at hand: a reader of the threads that hold an orchestrator role.
 * T3's automatic settlement leaves them alone: a person settles an orchestrator by hand, or answers
 * Settle when replacing it. Where the server's files cannot be read, none is excluded, since a
 * missed exclusion is the lesser harm.
 */
export const designatedThreads = Effect.gen(function* () {
  const source = yield* DesignationsSource;
  if (source !== null) return source;
  const services = yield* Effect.context<never>();
  const config = Context.getOption(services, ServerConfig.ServerConfig);
  const fs = Context.getOption(services, FileSystem.FileSystem);
  const path = Context.getOption(services, Path.Path);
  return Effect.gen(function* () {
    const held = new Set<ThreadId>();
    if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path)) return held;
    const all = yield* readDesignations.pipe(
      Effect.provideService(ServerConfig.ServerConfig, config.value),
      Effect.provideService(FileSystem.FileSystem, fs.value),
      Effect.provideService(Path.Path, path.value),
      Effect.orElseSucceed(() => ({})),
    );
    for (const state of Object.values(all)) {
      if (state.main) held.add(state.main);
      for (const id of Object.values(state.projects)) held.add(id);
    }
    return held as ReadonlySet<ThreadId>;
  });
});
