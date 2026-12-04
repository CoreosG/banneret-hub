import {
  WORKSPACE_RELAY_WS_METHODS,
  WorkspaceRelayAccess,
  WorkspaceRelayError,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type RunId,
  ThreadId,
  type WorkspaceRelayState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import {
  ThreadManagementService,
  type ThreadManagementServiceShape,
} from "../../orchestration-v2/ThreadManagementService.ts";
import { answeringAsk } from "../chat/AnswerTurn.ts";
import { Features, featureEnabled } from "../Features.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";
import { readForMemory, workspacesFilePath } from "../Workspaces.ts";
import { toolkitSource } from "./levels.ts";
import { threadWorkspace } from "./workspace.ts";

const Stored = Schema.Struct({
  defaultValue: Schema.optionalKey(WorkspaceRelayAccess),
  threads: Schema.Record(Schema.String, WorkspaceRelayAccess),
});
type Stored = typeof Stored.Type;
const File = Schema.fromJsonString(Stored);
const decodeFile = Schema.decodeEffect(File);
const encodeFile = Schema.encodeEffect(File);
const isRelayError = Schema.is(WorkspaceRelayError);
const empty: Stored = { threads: {} };
const lock = Semaphore.makeUnsafe(1);
const listeners = new Set<Queue.Queue<void>>();

const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "workspace-relay.json");
});
// A missing or unreadable file means Ask first everywhere.
const read = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* location;
  if (!(yield* fs.exists(file))) return empty;
  return yield* decodeFile(yield* fs.readFileString(file));
}).pipe(Effect.orElseSucceed(() => empty));

const save = (edit: (stored: Stored) => Stored) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* location;
      yield* fs.makeDirectory((yield* Path.Path).dirname(file), { recursive: true });
      yield* fs.writeFileString(file + ".new", yield* encodeFile(edit(yield* read)));
      yield* fs.rename(file + ".new", file);
      for (const queue of listeners) Queue.offerUnsafe(queue, undefined);
    }),
  );

/** Delegated, linked, agent-made and agent-step threads start on Ask first: Allow is never inherited. */
const takesDefault = (shell: OrchestrationV2ThreadShell | null | undefined) =>
  !shell ||
  (!shell.linkOrigin &&
    shell.creationSource !== "mcp" &&
    shell.delegatedFrom == null &&
    shell.lineage.relationshipToParent !== "subagent" &&
    !shell.lineage.workflowStep &&
    !shell.workflowRun);

const environment = Effect.serviceOption(ServerEnvironmentIdentity).pipe(
  Effect.flatMap(
    Option.match({ onNone: () => Effect.succeed(null), onSome: (s) => s.getEnvironmentId }),
  ),
);

type Owner = { relay?: { origin: string } | undefined; id: string } | undefined;
const lockedOff = Effect.fn("WorkspaceRelay.lockedOff")(function* (
  owners: ReadonlyArray<Owner | null>,
) {
  for (const owner of owners) {
    if (owner === null) return "The Hub asks first until it knows this thread's workspace.";
    if (!(yield* featureEnabled("workspaceRelayAllow", owner?.relay?.origin, owner?.id)))
      return "Your company keeps Workspace & relay on Ask first in this workspace.";
  }
  return undefined;
});

const threadOwner = Effect.fn(function* (threadId: ThreadId, projectId: ProjectId) {
  const env = yield* environment;
  if (env === null) return null;
  const found = yield* threadWorkspace(threadId, projectId, env).pipe(
    Effect.orElseSucceed(() => null),
  );
  return found === null ? null : found.owner;
});

/** The owner of a project, for a move's destination. `undefined` is Personal; null is unknown. */
const projectOwner = Effect.fn(function* (projectId: ProjectId, env: EnvironmentId) {
  const project = yield* (yield* ProjectService).getShell(projectId);
  if (Option.isNone(project)) return null;
  return ownerOf(ownersByKey(yield* readForMemory), project.value, env);
});

type Target = { readonly threadId: ThreadId; readonly projectId?: ProjectId } | null;
type Threads = Pick<
  ThreadManagementServiceShape,
  "getThreadShell" | "getThreadRecords" | "getMessagesById"
>;

const stateFor = Effect.fn("WorkspaceRelay.state")(function* (threads: Threads, target: Target) {
  const stored = yield* read;
  const defaultValue = stored.defaultValue ?? "ask";
  if (target === null) return { value: defaultValue, chosen: defaultValue, defaultValue };
  const shell = yield* threads
    .getThreadShell(target.threadId)
    .pipe(Effect.orElseSucceed(() => undefined));
  const chosen = stored.threads[target.threadId] ?? (takesDefault(shell) ? defaultValue : "ask");
  const projectId = shell?.projectId ?? target.projectId;
  const lockedReason = yield* lockedOff([
    projectId === undefined ? null : yield* threadOwner(target.threadId, projectId),
  ]);
  return {
    value: lockedReason === undefined ? chosen : "ask",
    chosen,
    defaultValue,
    ...(lockedReason !== undefined && { lockedReason }),
  } satisfies WorkspaceRelayState;
});

const MAX_SENDER_HOPS = 3;

/**
 * Whether the person started this thread's active turn: their own message, or a message from one of
 * their local agent threads whose own latest turn they started. Answer turns, review threads, relay
 * deliveries from other people, messages from linked environments and guest-shared threads are
 * someone else's.
 */
export const personStartedTurn = Effect.fn("WorkspaceRelay.personStartedTurn")(function* (
  threads: Threads,
  threadId: ThreadId,
  /** The thread's turn to check, when it is not the active one. */
  turn?: RunId,
) {
  let current = threadId;
  for (let hops = 0; hops <= MAX_SENDER_HOPS; hops++) {
    if (current.startsWith("review-")) return false;
    const shell = yield* threads.getThreadShell(current);
    if (!shell || shell.linkOrigin) return false;
    // A sender thread may have finished the turn that sent the message.
    const runId =
      hops === 0 ? (turn ?? shell.activeRunId) : (shell.activeRunId ?? shell.latestRunId);
    if (!runId) return false;
    const records = yield* threads.getThreadRecords(current, ["runs"], { runIds: [runId] });
    // A guest's message reaches the thread as the host's own, so a shared thread never counts.
    if (records.thread?.guestShare) return false;
    const messageId = records.runs.find((run) => run.id === runId)?.userMessageId;
    if (!messageId || answeringAsk(messageId)) return false;
    const message = (yield* threads.getMessagesById(current, [messageId])).get(messageId);
    if (!message || message.linkedSender) return false;
    if (message.senderThreadId === undefined) return message.createdBy === "user";
    if (message.senderThreadId === current) return false;
    current = message.senderThreadId;
  }
  return false;
});

/** The calls the control covers: built-in Hub writes that are not sensitive and carry no masked secret. */
export const coveredCall = (source: string, sensitive: boolean, masked: boolean) =>
  source === toolkitSource && !sensitive && !masked;

/** Why a call Allow let run did not run at its turn's end. */
export const allowWithdrawn =
  "Workspace & relay changed to Ask first, so this move did not run. Ask for it again to approve it.";

/**
 * The Workspace & relay check at the approval hold, and again when a call it let run waits for its
 * turn's end (`turn`): true runs a non-sensitive Hub write without a card. Every unknown answers
 * false, so the call waits for a person.
 */
export const allowsWithoutCard = Effect.fn("WorkspaceRelay.allowsWithoutCard")(
  function* (threads: Threads, threadId: ThreadId, name: string, args: unknown, turn?: RunId) {
    const state = yield* stateFor(threads, { threadId });
    if (state.value !== "allow") return false;
    if (!(yield* personStartedTurn(threads, threadId, turn))) return false;
    if (name !== "banneret_thread_move") return true;
    // A move needs Allow in every workspace it touches.
    const input = args as { projectId?: unknown; threadId?: unknown } | null;
    const env = yield* environment;
    if (env === null) return false;
    const owners: Array<Owner | null> = [];
    if (typeof input?.projectId === "string")
      owners.push(yield* projectOwner(ProjectId.make(input.projectId), env));
    if (typeof input?.threadId === "string" && input.threadId !== threadId) {
      // Moving another thread also needs that thread on Allow.
      const moved = ThreadId.make(input.threadId);
      if ((yield* stateFor(threads, { threadId: moved })).value !== "allow") return false;
      const shell = yield* threads.getThreadShell(moved);
      owners.push(shell ? yield* threadOwner(shell.id, shell.projectId) : null);
    }
    return (yield* lockedOff(owners)) === undefined;
  },
  Effect.orElseSucceed(() => false),
);

const workspaceRelayState = (target: Target) =>
  Effect.flatMap(ThreadManagementService, (threads) => stateFor(threads, target));

const changes = Stream.unwrap(
  Effect.gen(function* () {
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => listeners.add(queue)),
      () => Effect.sync(() => listeners.delete(queue)),
    );
    const features = yield* Features;
    return Stream.merge(Stream.fromQueue(queue), features.changes);
  }),
);

const unavailable = () =>
  new WorkspaceRelayError({ message: "Could not save Workspace & relay for this thread." });

export const rpcHandlers = {
  [WORKSPACE_RELAY_WS_METHODS.watch]: ({ target }: { readonly target: Target }) =>
    changes.pipe(
      Stream.mapEffect(() => workspaceRelayState(target)),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      Stream.orDie,
    ),
  [WORKSPACE_RELAY_WS_METHODS.set]: Effect.fn("WorkspaceRelay.set")(
    function* ({
      target,
      value,
    }: {
      readonly target: Target;
      readonly value: WorkspaceRelayAccess;
    }) {
      if (target === null) yield* save((stored) => ({ ...stored, defaultValue: value }));
      else {
        const current = yield* workspaceRelayState(target);
        if (value === "allow" && current.lockedReason !== undefined)
          return yield* new WorkspaceRelayError({ message: current.lockedReason });
        yield* save((stored) => ({
          ...stored,
          threads: { ...stored.threads, [target.threadId]: value },
        }));
      }
      return yield* workspaceRelayState(target);
    },
    Effect.mapError((error) => (isRelayError(error) ? error : unavailable())),
  ),
};
