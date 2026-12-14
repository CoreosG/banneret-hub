import {
  anyWorkspacePolicy,
  resolveWorkspacePolicy,
  type WorkspacePolicy,
  workspacePolicyChanges,
  workspacePolicyFor,
} from "../workspacePolicy.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { currentWorkAuthority } from "../workAuthority.ts";
// Banneret Hub: the per-thread Banneret settings (docs/hub/map/safety.md#banneret-settings). The Relay
// row and one row per tool that writes, resolved by `resolveSetting` for the approval hold and for every
// screen alike.
import { isLinkedThread } from "../linkedThread.ts";
import {
  BANNERET_SETTINGS_WS_METHODS,
  BanneretSettingsError,
  type BanneretSettingsState,
  type CompanyMemoryPolicy,
  type CompanyMemoryRule,
  type EnvironmentId,
  type CompanyToolPolicy,
  type MemoryBox,
  MemoryBoxes,
  MemoryRole,
  type MemorySetting,
  capMemoryBoxes,
  memoryAllowed,
  memoryBoxes,
  memoryChoices,
  memorySettingId,
  normalizeBoxes,
  resolveMemoryBoxes,
  sameBoxes,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type RunId,
  type SafeguardedTool,
  type SettingGroup,
  type SettingKind,
  type SettingRow,
  type SettingSource,
  ThreadId,
  ToolSettingValue,
  isDelegatedAppThread,
  relaySettingId,
  resolveSetting,
  settingChoices,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { anyDesignationChange } from "../OrchestratorState.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import {
  ThreadManagementService,
  type ThreadManagementServiceShape,
} from "../../orchestration-v2/ThreadManagementService.ts";
import { answeringAsk } from "../chat/AnswerTurn.ts";
import { isLaneWake, isRecipeRunThread } from "../chat/LaneWake.ts";
import * as AgentRelays from "../agents/AgentRelays.ts";
import { toolFeatureAvailable, toolOffered } from "../agents/mcp.ts";
import { Features, readCompanyPolicy } from "../Features.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { levelFor, pluginSource, setLevel, toolkitSource } from "./levels.ts";
import { pluginsForThread } from "./session.ts";
import { strictRepositoryIdentity } from "./strictIdentity.ts";
import { threadOwner, threadWorkspace } from "./workspace.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Values = Schema.Record(Schema.String, ToolSettingValue);
const Stored = Schema.Struct({
  personal: Values,
  threads: Schema.Record(Schema.String, Values),
  /** Memory defaults by role, and Memory per thread. Optional: older files have neither. */
  memoryPersonal: Schema.optionalKey(
    Schema.Struct({
      ordinary: Schema.optionalKey(MemoryBoxes),
      projectOrchestrator: Schema.optionalKey(MemoryBoxes),
      globalOrchestrator: Schema.optionalKey(MemoryBoxes),
    }),
  ),
  memoryThreads: Schema.optionalKey(Schema.Record(Schema.String, MemoryBoxes)),
});
type Stored = typeof Stored.Type;
const File = Schema.fromJsonString(Stored);
const decodeFile = Schema.decodeEffect(File);
const encodeFile = Schema.encodeEffect(File);
const isSettingsError = Schema.is(BanneretSettingsError);
const empty: Stored = { personal: {}, threads: {} };
const lock = Semaphore.makeUnsafe(1);
const listeners = new Set<Queue.Queue<void>>();
const notify = () => {
  for (const queue of listeners) Queue.offerUnsafe(queue, undefined);
};
/** Memory values decide which memory tools a chat lists, so a change relists them. */
const memoryListeners = new Set<Queue.Queue<void>>();
const notifyMemory = () => {
  for (const queue of memoryListeners) Queue.offerUnsafe(queue, undefined);
};
export const memorySettingChanges = Stream.unwrap(
  Effect.gen(function* () {
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => memoryListeners.add(queue)),
      () => Effect.sync(() => memoryListeners.delete(queue)),
    );
    return Stream.fromQueue(queue);
  }),
);

/** Built-in tools the approval hold covers, as `holdWrite` registers them. */
const builtinTools = new Set<string>();
export const registerBuiltinTool = (name: string) => {
  builtinTools.add(name);
};
/** Plugin write tools seen in a tools/list, per source key. */
const pluginTools = new Map<string, ReadonlySet<string>>();
export const rememberPluginTools = (
  source: string,
  tools: ReadonlyArray<{ readonly name: string }>,
) => {
  const next = new Set(tools.map((tool) => tool.name));
  const known = pluginTools.get(source);
  if (known && JSON.stringify([...known]) === JSON.stringify([...next])) return;
  pluginTools.set(source, next);
  notify();
};
/** The role-list entry a held call or settings row stands for. */
export const safeguardedTool = (source: string, name: string): SafeguardedTool =>
  source === toolkitSource
    ? { tool: name }
    : { server: source.slice(pluginSource("").length), tool: name, surface: "plugin" };

const plainNames: Record<string, string> = {
  banneret_board: "Change a board",
  banneret_chat_ask: "Ask a person in chat",
  banneret_chat_post: "Post to a channel",
  banneret_chat_progress: "Post a progress update",
  banneret_chat_reply: "Reply in a channel thread",
  banneret_handoff_offer: "Offer a hand-off",
  banneret_lease_release: "Release a task lease",
  banneret_lease_take: "Take a task lease",
  banneret_lease_withdraw: "Withdraw a lease request",
  banneret_memory_flag: "Flag a memory",
  banneret_memory_propose: "Propose a memory",
  banneret_memory_triage: "Triage memory candidates",
  banneret_memory_use: "Record a memory as used",
  banneret_needs: "Change Needs you",
  banneret_orchestrator: "Change orchestrators",
  banneret_pause: "Pause or resume work",
  banneret_project_orchestrator: "Offer a project orchestrator",
  banneret_sandbox_cancel: "Cancel a sandbox",
  banneret_sandbox_request: "Request a sandbox",
  banneret_skills_propose: "Propose a skill",
  banneret_task: "Change a task",
};
const plainToolName = (name: string, prefix = "banneret_") =>
  plainNames[name] ??
  (name.startsWith(prefix) ? name.slice(prefix.length) : name)
    .replace(/[_-]+/g, " ")
    .replace(/^./, (first) => first.toUpperCase());

const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "banneret-settings.json");
});
/** What the settings screens say while the file cannot be read. */
const unreadableSettingsWarning =
  "Your Banneret settings could not be read, so Memory stays at This chat only and tools ask first. Nothing can be changed until the file is readable again.";

/**
 * A missing file means no thread or personal settings. An unreadable one fails closed: the caller
 * gets no stored values and `unreadable`, so nothing it held (an Off, an Ask) is widened to a default.
 */
let warnedUnreadable = false;
const readState = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* location;
  if (!(yield* fs.exists(file))) return { stored: empty, unreadable: false };
  const stored = yield* decodeFile(yield* fs.readFileString(file));
  warnedUnreadable = false;
  return { stored, unreadable: false };
}).pipe(
  Effect.catch((error) =>
    Effect.gen(function* () {
      // Every turn reads these settings, so warn once per unreadable spell.
      if (!warnedUnreadable)
        yield* Effect.logWarning("Banneret settings are unreadable; failing closed.", error);
      warnedUnreadable = true;
      return { stored: empty, unreadable: true };
    }),
  ),
);
const read = Effect.map(readState, (state) => state.stored);

/** Refuses to write over an unreadable file, which would silently drop every value it held. */
const save = (edit: (stored: Stored) => Stored) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* location;
      const current = yield* readState;
      if (current.unreadable)
        return yield* new BanneretSettingsError({ message: unreadableSettingsWarning });
      yield* fs.makeDirectory((yield* Path.Path).dirname(file), { recursive: true });
      yield* fs.writeFileString(file + ".new", yield* encodeFile(edit(current.stored)));
      yield* retryLockedRename(fs.rename(file + ".new", file));
      notify();
    }),
  );

/** Delegated, linked, agent-made and agent-step threads skip the personal and company defaults. */
const takesDefaults = (shell: OrchestrationV2ThreadShell | null | undefined) =>
  !shell ||
  (!isLinkedThread(shell) &&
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

/**
 * The company layer of a thread. `policy` null fails closed: an unknown workspace, an unreadable
 * repository identity or an unreadable policy makes every row Ask. Personal has no company layer.
 */
const companyOf = Effect.fn("ThreadSettings.company")(function* (
  threadId: ThreadId,
  projectId: ProjectId | undefined,
  /** The memory code knows its environment; the settings screens read it from the identity. */
  knownEnvironment?: EnvironmentId,
) {
  const env = knownEnvironment ?? (yield* environment);
  const unknown = {
    policy: null,
    memory: null,
    role: "ordinary" as MemoryRole,
    hasProject: false,
    name: undefined,
  };
  if (env === null || projectId === undefined) return unknown;
  const found = yield* threadWorkspace(threadId, projectId, env, strictRepositoryIdentity).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (found === null) return unknown;
  const role: MemoryRole = found.main
    ? "globalOrchestrator"
    : found.orchestrator
      ? "projectOrchestrator"
      : "ordinary";
  const known = { role, hasProject: !found.scratch };
  const owner = found.owner;
  if (owner === undefined || owner.kind !== "enterprise")
    return { ...known, policy: undefined, memory: undefined, name: undefined };
  const features = yield* Features;
  const policy: CompanyToolPolicy | null | undefined = yield* features.toolPolicy(
    owner.relay?.origin,
    owner.id,
  );
  const memory: CompanyMemoryPolicy | null | undefined = yield* features.memoryPolicy(
    owner.relay?.origin,
    owner.id,
  );
  return { ...known, policy, memory, name: owner.name };
});

type Threads = Pick<
  ThreadManagementServiceShape,
  "getThreadShell" | "getThreadRecords" | "getMessagesById"
>;
type Target = { readonly threadId: ThreadId; readonly projectId?: ProjectId } | null;
interface Context {
  readonly stored: Stored;
  /** The settings file exists but cannot be read: thread and personal layers are unknown. */
  readonly unreadable: boolean;
  readonly thread: Readonly<Record<string, ToolSettingValue>> | undefined;
  readonly policy: CompanyToolPolicy | null | undefined;
  readonly company?: string | undefined;
  /** The role's approval list for this thread's workspace. */
  readonly approvals?: WorkspacePolicy["approvals"];
  readonly takesDefaults: boolean;
  /** Undefined for personal defaults, which have no thread. */
  readonly memory?: {
    readonly threadId: ThreadId;
    readonly role: MemoryRole;
    readonly hasProject: boolean;
    readonly policy: CompanyMemoryPolicy | null | undefined;
  };
}

const contextFor = Effect.fn("ThreadSettings.context")(function* (
  threads: Threads,
  target: Target,
  knownEnvironment?: EnvironmentId,
) {
  const { stored, unreadable } = yield* readState;
  if (target === null)
    return {
      stored,
      unreadable,
      thread: undefined,
      policy: undefined,
      takesDefaults: true,
    } as Context;
  const shell = yield* threads
    .getThreadShell(target.threadId)
    .pipe(Effect.orElseSucceed(() => undefined));
  const company = yield* companyOf(
    target.threadId,
    shell?.projectId ?? target.projectId,
    knownEnvironment,
  );
  const env = knownEnvironment ?? (yield* environment);
  const safeguards = yield* workspacePolicyFor({
    ...(env !== null && { environmentId: env }),
    threadId: target.threadId,
    ...(target.projectId && { projectId: target.projectId }),
  });
  return {
    stored,
    unreadable,
    approvals: safeguards?.approvals,
    thread: stored.threads[target.threadId] ?? {},
    policy: company.policy,
    company: company.name,
    takesDefaults: takesDefaults(shell),
    memory: {
      threadId: target.threadId,
      role: company.role,
      hasProject: company.hasProject,
      policy: company.memory,
    },
  } as Context;
});

/** Unreadable settings: This chat only, or fewer boxes when the company allows fewer. */
const unreadableMemory = (company: CompanyMemoryRule | null | undefined) => ({
  boxes: resolveMemoryBoxes({
    role: "ordinary",
    company,
    thread: ["chat"],
    takesDefaults: false,
    hasProject: false,
  }).boxes,
  source: "unavailable" as const,
});

/** The thread's Memory row (docs/hub/map/memory.md#memory-boxes), or one row per role for defaults. */
const memoryFor = (context: Context): MemorySetting[] => {
  const memory = context.memory;
  if (memory === undefined && context.unreadable)
    return MemoryRole.literals.map((role) => ({
      role,
      ...unreadableMemory(undefined),
      choices: [],
    }));
  if (memory === undefined)
    return MemoryRole.literals.map((role) => {
      const personal = context.stored.memoryPersonal?.[role];
      const layers = { role, company: undefined, personal, takesDefaults: true, hasProject: true };
      const resolved = resolveMemoryBoxes(layers);
      return {
        role,
        ...resolved,
        choices: memoryChoices(layers),
        ...(personal !== undefined && {
          resetTo: resolveMemoryBoxes({ ...layers, personal: undefined }).boxes,
        }),
      };
    });
  const company = memory.policy === null ? null : memory.policy?.[memory.role];
  const allowed = memoryAllowed(company);
  const limited = allowed.length < memoryBoxes.length ? { allowed } : {};
  if (context.unreadable)
    return [
      {
        role: memory.role,
        ...unreadableMemory(company),
        choices: [],
        ...limited,
      },
    ];
  const layers = {
    role: memory.role,
    company,
    thread: context.stored.memoryThreads?.[memory.threadId],
    personal: context.stored.memoryPersonal?.[memory.role],
    takesDefaults: context.takesDefaults,
    hasProject: memory.hasProject,
  };
  return [
    {
      role: memory.role,
      ...resolveMemoryBoxes(layers),
      choices: memoryChoices(layers),
      ...limited,
      ...(layers.thread !== undefined && {
        resetTo: resolveMemoryBoxes({ ...layers, thread: undefined }).boxes,
      }),
    },
  ];
};

/**
 * What a thread's agent may remember, for the memory hooks, tools and capture: the resolved boxes
 * and the thread's role. An unreadable settings file or policy fails closed to This chat only.
 */
export const threadMemoryBoxes = Effect.fn("ThreadSettings.memoryBoxes")(
  function* (threadId: ThreadId, knownEnvironment?: EnvironmentId) {
    const context = yield* contextFor(
      yield* ThreadManagementService,
      { threadId },
      knownEnvironment,
    );
    const [row] = memoryFor(context);
    return { boxes: row!.boxes as ReadonlyArray<MemoryBox>, role: row!.role };
  },
  Effect.orElseSucceed(() => ({
    boxes: ["chat"] as ReadonlyArray<MemoryBox>,
    role: "ordinary" as MemoryRole,
  })),
);

/**
 * Whether This chat is known to be ticked for a thread. Settings or a company rule that cannot be
 * read count as not ticked, where `threadMemoryBoxes` falls back to This chat.
 */
export const chatBoxKnownTicked = Effect.fn("ThreadSettings.chatBoxKnownTicked")(
  function* (threadId: ThreadId, environment: EnvironmentId) {
    const context = yield* contextFor(yield* ThreadManagementService, { threadId }, environment);
    if (context.unreadable || !context.memory || context.memory.policy === null) return false;
    return memoryFor(context)[0]!.boxes.includes("chat");
  },
  Effect.orElseSucceed(() => false),
);

/** The boxes a thread's own setting holds, or undefined when it has none. */
export const storedThreadMemory = (threadId: ThreadId) =>
  Effect.map(read, (stored) => stored.memoryThreads?.[threadId]);

/** Sets or clears (null) a thread's own boxes. `[]` is Off and stays distinct from no value. */
export const saveThreadMemory = Effect.fn("ThreadSettings.saveThreadMemory")(function* (
  threadId: ThreadId,
  boxes: ReadonlyArray<MemoryBox> | null,
) {
  const current = (yield* read).memoryThreads?.[threadId];
  if (boxes === null ? current === undefined : current !== undefined && sameBoxes(current, boxes))
    return;
  yield* save((stored) => {
    const { [threadId]: _, ...rest } = stored.memoryThreads ?? {};
    return {
      ...stored,
      memoryThreads: boxes === null ? rest : { ...rest, [threadId]: normalizeBoxes(boxes) },
    };
  });
  notifyMemory();
});

/**
 * The boxes an agent-made thread gets: what was asked, capped at the creator's own boxes and at what
 * the company allows the new thread. Stored as the new thread's own setting; what was dropped is
 * returned so the tool result can say so.
 */
export const grantCreatedMemory = Effect.fn("ThreadSettings.grantCreatedMemory")(function* (input: {
  /** Absent for a call outside a thread: only the company's boxes cap it. */
  readonly creator?: ThreadId | undefined;
  readonly created: ThreadId;
  readonly projectId: ProjectId | undefined;
  readonly requested: ReadonlyArray<MemoryBox>;
  readonly environment?: EnvironmentId;
}) {
  const creator =
    input.creator === undefined
      ? { boxes: memoryBoxes }
      : yield* threadMemoryBoxes(input.creator, input.environment);
  const company = yield* companyOf(input.created, input.projectId, input.environment);
  const rule = company.memory === null ? null : company.memory?.[company.role];
  const { boxes, dropped } = capMemoryBoxes(
    input.requested,
    creator.boxes,
    memoryChoices({ company: rule, hasProject: company.hasProject }),
  );
  yield* saveThreadMemory(input.created, boxes);
  return { boxes, dropped };
});

/** Drops a deleted thread's own Memory value. */
export const forgetThreadMemorySetting = Effect.fn("ThreadSettings.forgetMemory")(
  function* (threadId: ThreadId) {
    if ((yield* read).memoryThreads?.[threadId] === undefined) return;
    yield* save((stored) => {
      const { [threadId]: _, ...rest } = stored.memoryThreads ?? {};
      return { ...stored, memoryThreads: rest };
    });
  },
  (effect) => Effect.ignoreCause(effect),
);

const rowFor = (
  context: Context,
  id: string,
  kind: SettingKind,
  /** The group the row belongs to; the Relay row has none. */
  source?: string,
  relay?: ToolSettingValue,
) => {
  const layers = {
    kind,
    asksFirst:
      source !== undefined && context.approvals?.asksFirst(safeguardedTool(source, id)) === true,
    company: context.policy === null ? null : context.policy?.[id],
    thread: context.thread?.[id],
    personal: context.stored.personal[id],
    takesDefaults: context.takesDefaults,
    relay,
  };
  // Unreadable settings: a company lock still holds, everything else asks first.
  if (context.unreadable) {
    const locked = resolveSetting({
      ...layers,
      thread: undefined,
      personal: undefined,
      takesDefaults: false,
    });
    return locked.source === "lock"
      ? locked
      : { value: "ask" as ToolSettingValue, source: "unavailable" as SettingSource };
  }
  const resolved = resolveSetting(layers);
  return {
    ...resolved,
    ...(resolved.source === "thread" && {
      resetTo: resolveSetting({ ...layers, thread: undefined }).value,
    }),
  };
};

const rowsFor = (
  context: Context,
  pluginGroups: ReadonlyArray<string>,
  /** The built-in tools this thread is offered; undefined (Personal defaults) lists every one. */
  offered?: ReadonlySet<string>,
): SettingRow[] => {
  const relay = rowFor(context, relaySettingId, "relay");
  const rows: SettingRow[] = [
    {
      id: relaySettingId,
      name: "Relay",
      group: relaySettingId,
      choices: settingChoices("relay"),
      ...relay,
    },
  ];
  for (const name of [...builtinTools].toSorted((a, b) => a.localeCompare(b))) {
    const row: SettingRow = {
      id: name,
      name: plainToolName(name),
      group: toolkitSource,
      choices: settingChoices("tool"),
      ...rowFor(context, name, "tool", toolkitSource, relay.value),
    };
    // A company lock stays listed so the person sees it, even for a tool this thread is not offered.
    if (!offered || offered.has(name) || row.source === "lock") rows.push(row);
  }
  for (const source of pluginGroups)
    for (const name of pluginTools.get(source) ?? [])
      rows.push({
        id: name,
        name: plainToolName(name, ""),
        group: source,
        choices: settingChoices("plugin"),
        ...rowFor(context, name, "plugin", source),
      });
  return rows;
};

const groupsFor = Effect.fn("ThreadSettings.groups")(function* (threadId: ThreadId) {
  const env = yield* environment;
  const records = yield* (yield* ThreadManagementService).getThreadRecords(threadId, []);
  const plugins = env === null ? [] : yield* pluginsForThread(records.thread, env);
  const sources = [
    { id: toolkitSource, name: "Banneret tools" },
    ...plugins.map((p) => ({ id: pluginSource(p.manifest.source), name: p.manifest.description })),
  ];
  return yield* Effect.forEach(sources, (source) =>
    Effect.map(levelFor(threadId, source.id), (level): SettingGroup => ({
      ...source,
      on: level !== "none",
    })),
  );
});

/** The built-in tools this thread's agent is offered: the MCP listing's own rules. Any failure hides a tool. */
const offeredBuiltins = Effect.fn("ThreadSettings.offered")(function* (threadId: ThreadId) {
  const env = yield* environment;
  if (env === null) return new Set<string>();
  // The MCP listing's own two checks: who offers the tool, then the workspace's features.
  const available = Effect.fn("ThreadSettings.toolOffered")(function* (name: string) {
    return (
      (yield* toolOffered({ environmentId: env }, { threadId }, name, "tools/list")) &&
      (yield* toolFeatureAvailable(threadId, name))
    );
  });
  const names = [...builtinTools];
  const flags = yield* Effect.forEach(names, (name) =>
    available(name).pipe(Effect.catchCause(() => Effect.succeed(false))),
  );
  return new Set(names.filter((_, index) => flags[index]));
});

/**
 * What a thread's agent is offered, set once by the server and captured into each WebSocket session.
 * Unset, a thread is offered nothing, so its feed lists only company locks and never the whole catalog.
 */
export class OfferedBuiltins extends Context.Reference<
  (threadId: ThreadId) => Effect.Effect<ReadonlySet<string>>
>("t3/banneret/ThreadSettings/OfferedBuiltins", {
  defaultValue: () => () => Effect.succeed(new Set<string>()),
}) {}

// Suspended: the relay layer's module imports this one, so it is not readable while this one loads.
export const offeredLayer = Layer.suspend(() =>
  Layer.effect(
    OfferedBuiltins,
    Effect.gen(function* () {
      const context = yield* Effect.context<Effect.Services<ReturnType<typeof offeredBuiltins>>>();
      return (threadId: ThreadId) => offeredBuiltins(threadId).pipe(Effect.provideContext(context));
    }),
  ).pipe(Layer.provide(AgentRelays.layer)),
);

const stateFor = Effect.fn("ThreadSettings.state")(function* (target: Target) {
  const threads = yield* ThreadManagementService;
  const context = yield* contextFor(threads, target);
  const groups =
    target === null
      ? []
      : yield* groupsFor(target.threadId).pipe(Effect.orElseSucceed((): SettingGroup[] => []));
  // Personal defaults have no thread: they show once any workspace asks first for something.
  const gated = yield* target === null
    ? anyWorkspacePolicy("approvals")
    : resolveWorkspacePolicy("approvals", target);
  const pluginGroups =
    target === null
      ? [...pluginTools.keys()]
      : groups.filter((group) => group.id !== toolkitSource).map((group) => group.id);
  const offered =
    gated && target !== null ? yield* (yield* OfferedBuiltins)(target.threadId) : undefined;
  return {
    rows: gated ? rowsFor(context, pluginGroups, offered) : [],
    groups,
    ...(context.company !== undefined && { company: context.company }),
    memory: memoryFor(context),
    ...(context.unreadable && { warning: unreadableSettingsWarning }),
  } satisfies BanneretSettingsState;
});

const unreadableRow: { readonly value: ToolSettingValue; readonly source: SettingSource } = {
  value: "ask",
  source: "unavailable",
};

/**
 * One call's resolved row, for the approval hold. A tool no list or setting names runs on its own;
 * a row that cannot be read asks.
 */
export const callSetting = Effect.fn("ThreadSettings.callSetting")(
  function* (threads: Threads, threadId: ThreadId, source: string, name: string) {
    const context = yield* contextFor(threads, { threadId });
    const row =
      source === toolkitSource
        ? rowFor(context, name, "tool", source, rowFor(context, relaySettingId, "relay").value)
        : rowFor(context, name, "plugin", source);
    return { value: row.value, source: row.source as SettingSource };
  },
  Effect.orElseSucceed(() => unreadableRow),
);

/**
 * Whether this thread's company has a feature policy that cannot be read, so which tools it turned
 * off is unknown. A thread whose owner cannot be told counts; a personal one does not.
 */
const ownerPolicyUnreadable = Effect.fn("ThreadSettings.ownerPolicyUnreadable")(
  function* (threads: Threads, threadId: ThreadId) {
    const env = yield* environment;
    const shell = yield* threads.getThreadShell(threadId);
    if (env === null || !shell) return true;
    // Not `threadWorkspace`: a broken orchestrator file says nothing about who owns the thread.
    const found = yield* threadOwner(threadId, shell.projectId, env, strictRepositoryIdentity);
    if (found === null) return true;
    const owner = found.owner;
    if (owner?.kind !== "enterprise") return false;
    return (yield* readCompanyPolicy(owner.relay?.origin, owner.id)).policy === null;
  },
  Effect.orElseSucceed(() => true),
);

/**
 * What to tell the agent when the company turns this tool off here, or may have: while its policy
 * cannot be read every tool is refused. That holds with or without an approval list. Undefined when
 * the company does not refuse it.
 */
export const companyRefusal = Effect.fn("ThreadSettings.companyRefusal")(function* (
  threads: Threads,
  threadId: ThreadId,
  source: string,
  name: string,
) {
  const enrolment = yield* BanneretEnrolment;
  const views = yield* enrolment.list;
  const unreadable =
    views.some((view) => view.featurePolicy === null) ||
    (yield* enrolment.unreadableWorkspaces).length > 0;
  if (unreadable && (yield* ownerPolicyUnreadable(threads, threadId)))
    return unreadablePolicyMessage;
  // No company turns this tool off: nothing about the thread needs reading.
  if (!views.some((view) => view.featurePolicy?.tools?.[name] !== undefined)) return undefined;
  const row = yield* callSetting(threads, threadId, source, name);
  return row.value === "off" && (row.source === "lock" || row.source === "company")
    ? offMessage(name)
    : undefined;
});

export const personTurnRevision = Effect.fn("ThreadSettings.personTurnRevision")(function* (
  threads: Threads,
  threadId: ThreadId,
  /** The thread's turn to check, when it is not the active one. */
  turn?: RunId,
) {
  if (threadId.startsWith("review-") || isRecipeRunThread(threadId)) return undefined;
  const shell = yield* threads.getThreadShell(threadId);
  if (!shell || isLinkedThread(shell) || isDelegatedAppThread(shell)) return undefined;
  const runId = turn ?? shell.activeRunId;
  if (!runId) return undefined;
  const records = yield* threads.getThreadRecords(threadId, ["runs", "messages"], {
    runIds: [runId],
    messageRunIds: [runId],
    messageRoles: ["user"],
  });
  if (records.thread?.guestShare || records.messages.some((m) => m.context?.guest))
    return undefined;
  const messageId = records.runs.find((run) => run.id === runId)?.userMessageId;
  if (
    !messageId ||
    messageId.startsWith("chat-") ||
    answeringAsk(messageId) ||
    isLaneWake(messageId)
  )
    return undefined;
  const message = (yield* threads.getMessagesById(threadId, [messageId])).get(messageId);
  if (!message || message.linkedSender) return undefined;
  const authority = yield* currentWorkAuthority(threadId, runId).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  return authority?.personVerified ? authority.revision : undefined;
});

export const personStartedTurn = (threads: Threads, threadId: ThreadId, turn?: RunId) =>
  personTurnRevision(threads, threadId, turn).pipe(
    Effect.map((revision) => revision !== undefined),
  );

/** What the agent and the person hear while the company's policy cannot be read. */
const unreadablePolicyMessage =
  "Your company's settings couldn't be read, so this is blocked until they can. Try again shortly or ask an admin.";

/** What an Off row tells the agent. */
export const offMessage = (name: string) =>
  `${name} is off for this thread. Ask the person to change it in Banneret settings.`;

const changes = Stream.unwrap(
  Effect.gen(function* () {
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => listeners.add(queue)),
      () => Effect.sync(() => listeners.delete(queue)),
    );
    const features = yield* Features;
    // A thread made or unmade an orchestrator gets that role's Memory default.
    return Stream.mergeAll(
      [Stream.fromQueue(queue), features.changes, anyDesignationChange, workspacePolicyChanges],
      { concurrency: "unbounded" },
    );
  }),
);

const unavailable = () =>
  new BanneretSettingsError({ message: "Could not save this Banneret setting." });

const groupPrefix = "group:";

const setMemory = Effect.fn("ThreadSettings.setMemory")(function* (
  target: Target,
  id: string,
  value: ToolSettingValue | MemoryBoxes | null,
) {
  const role = id.slice(memorySettingId.length + 1);
  if ((target === null) !== (id !== memorySettingId)) return yield* unavailable();
  const current = (yield* stateFor(target)).memory?.find(
    (row) => target !== null || row.role === role,
  );
  if (!current) return yield* unavailable();
  if (value !== null && !Array.isArray(value))
    return yield* new BanneretSettingsError({ message: "Memory takes a list of boxes." });
  const boxes = value === null ? null : normalizeBoxes(value as MemoryBoxes);
  if (boxes !== null && !boxes.every((box) => current.choices.includes(box)))
    return yield* new BanneretSettingsError({
      message:
        current.source === "unavailable"
          ? "Company settings are unavailable, so Memory stays at This chat only."
          : "Your company does not allow this Memory setting here.",
    });
  const apply = <K extends string>(
    values: Readonly<Partial<Record<K, ReadonlyArray<MemoryBox>>>>,
    key: K,
  ) => {
    const { [key]: _, ...rest } = values;
    return boxes === null ? rest : { ...rest, [key]: boxes };
  };
  if (target !== null) yield* saveThreadMemory(target.threadId, boxes);
  else
    yield* save((stored) => ({
      ...stored,
      memoryPersonal: apply(stored.memoryPersonal ?? {}, current.role),
    })).pipe(Effect.tap(() => Effect.sync(notifyMemory)));
  return yield* stateFor(target);
});

/** `personSession`: whether the calling session is a person's; only a person changes these settings. */
export const rpcHandlers = (personSession: Effect.Effect<boolean>) => ({
  [BANNERET_SETTINGS_WS_METHODS.watch]: ({ target }: { readonly target: Target }) =>
    changes.pipe(
      Stream.mapEffect(() => stateFor(target)),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      Stream.orDie,
    ),
  [BANNERET_SETTINGS_WS_METHODS.set]: Effect.fn("ThreadSettings.set")(
    function* ({
      target,
      id,
      value,
    }: {
      readonly target: Target;
      readonly id: string;
      readonly value: ToolSettingValue | MemoryBoxes | null;
    }) {
      if (!(yield* personSession))
        return yield* new BanneretSettingsError({
          message: "Only a person can change Banneret settings, from the Hub on their device.",
        });
      if ((yield* readState).unreadable)
        return yield* new BanneretSettingsError({ message: unreadableSettingsWarning });
      if (id === memorySettingId || id.startsWith(memorySettingId + ":"))
        return yield* setMemory(target, id, value);
      if (id.startsWith(groupPrefix)) {
        if (target === null || (value !== null && value !== "off")) return yield* unavailable();
        const source = id.slice(groupPrefix.length);
        const groups = yield* groupsFor(target.threadId);
        if (!groups.some((group) => group.id === source)) return yield* unavailable();
        yield* setLevel(target.threadId, source, value === "off" ? "none" : "read_write");
        notify();
        return yield* stateFor(target);
      }
      const current = (yield* stateFor(target)).rows.find((row) => row.id === id);
      if (!current) return yield* unavailable();
      if (current.source === "unavailable")
        return yield* new BanneretSettingsError({ message: unreadablePolicyMessage });
      if (current.source === "lock")
        return yield* new BanneretSettingsError({
          message: "Set by your company. Ask a workspace admin to change it.",
        });
      if (
        value !== null &&
        (typeof value !== "string" || !(current.choices as ReadonlyArray<string>).includes(value))
      )
        return yield* unavailable();
      const toolValue = value as ToolSettingValue | null;
      const apply = (values: Readonly<Record<string, ToolSettingValue>>) => {
        const { [id]: _, ...rest } = values;
        return toolValue === null ? rest : { ...rest, [id]: toolValue };
      };
      yield* save((stored) =>
        target === null
          ? { ...stored, personal: apply(stored.personal) }
          : {
              ...stored,
              threads: {
                ...stored.threads,
                [target.threadId]: apply(stored.threads[target.threadId] ?? {}),
              },
            },
      );
      return yield* stateFor(target);
    },
    Effect.mapError((error) => (isSettingsError(error) ? error : unavailable())),
  ),
});
