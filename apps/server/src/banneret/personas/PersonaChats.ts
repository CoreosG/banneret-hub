// Banneret Hub: personal chats with a company persona. A chat is an ordinary thread in its own No
// project folder, in the reserved `persona-chat-` id namespace that only this file creates. The relay
// admits every turn; only a reply the person shares or a memory note they write leaves the machine.
// States: docs/hub/map/orchestrators.md, "Personal persona sessions".
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  CommandId,
  MessageId,
  PERSONA_CHAT_PREFIX,
  isPersonaChatThread,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type PersonaHubAction,
  type PersonaHubChat,
  type PersonaHubModel,
  type PersonaHubResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";

import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { threadHasQueuedTurnStart } from "../../orchestration-v2/ThreadSettlementService.ts";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { configuredPoolHostId } from "../relay/Enrolment.ts";
import type { PersonaChatContext, PersonaDesk, Refused } from "../relay/Personas.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { isSandboxRuntime } from "../sandbox/control.ts";
import { withScratchWorkspace } from "../scratchCreation.ts";
import { readForMemory, workspacesFilePath } from "../Workspaces.ts";
import { writeBundleFiles } from "./bundleFiles.ts";
import {
  dutyLoopEnabled,
  type DutyMachine,
  type DutyTask,
  dutyRunState,
  dutyTitle,
  makeDutyLoop,
} from "./dutyLoop.ts";
import { installDutyUsage } from "./dutyUsage.ts";
import { makeSeatRunner, type SeatRunError } from "./seatRunner.ts";
import { installSeatRuns, makeSeatRuns, type SeatRunStart } from "./seatRuns.ts";
import { PERSONA_TEMPLATES } from "./templates.ts";
import { installPersonaTurnGate, revokePersona, type PersonaTurn } from "./turnGate.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Chat = Schema.Struct({
  relayOrigin: Schema.String,
  personaId: Schema.String,
  personaName: Schema.String,
  /** The chat's own folder. A turn anywhere else is refused, so no project file is overwritten. */
  folder: Schema.String,
  shared: Schema.Array(Schema.String),
  /** A run of the duty loop: admitted on the duty session, and nothing to share from it. */
  duty: Schema.optionalKey(Schema.Boolean),
  /** The duty session a loop run belongs to; no later one admits its turns. */
  dutySession: Schema.optionalKey(Schema.String),
  /** A duty run the holder's other machine sent here: who is on duty. */
  seatFor: Schema.optionalKey(Schema.String),
});
type Chat = typeof Chat.Type;
const ChatsFile = Schema.fromJsonString(
  Schema.Struct({ chats: Schema.Record(Schema.String, Chat) }),
);
const decodeChats = Schema.decodeUnknownEffect(ChatsFile);
const encodeChats = Schema.encodeEffect(ChatsFile);

const lock = Semaphore.makeUnsafe(1);
const chatsPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "persona-chats.json");
});

const readChats = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* chatsPath;
  if (!(yield* fs.exists(file))) return {} as Record<string, Chat>;
  return (yield* decodeChats(yield* fs.readFileString(file))).chats as Record<string, Chat>;
});

const saveChat = (threadId: string, change: (chat: Chat | undefined) => Chat) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* chatsPath;
      const chats = yield* readChats;
      const chat = change(chats[threadId]);
      yield* fs.writeFileString(
        file + ".new",
        yield* encodeChats({ chats: { ...chats, [threadId]: chat } }),
        { mode: 0o600 },
      );
      yield* retryLockedRename(fs.rename(file + ".new", file));
      return chat;
    }),
  );

const chatOf = (threadId: string) => Effect.map(readChats, (chats) => chats[threadId]);

const view = (threadId: string, chat: Chat): PersonaHubChat => ({
  threadId,
  personaId: chat.personaId,
  personaName: chat.personaName,
  shared: chat.shared,
  ...(chat.duty && { duty: true }),
});

const UNAVAILABLE = { kind: "unavailable" } as const;

/** Why a turn did not start, in the chat. */
const TURN_REFUSALS: Partial<Record<PersonaHubResult["kind"], string>> = {
  forbidden: "You can no longer use this persona.",
  notHolding: "This machine no longer holds the persona's duty.",
  outdated: "This persona has no approved version this machine can run.",
  modelNotAllowed: "This model is not allowed for this persona. Pick one it allows.",
  off: "Company personas are off in this workspace.",
};
const turnRefusal = (result: PersonaHubResult) =>
  TURN_REFUSALS[result.kind] ?? "Couldn't check this persona with your company. Try again.";

class BundleWriteError extends Schema.TaggedError<BundleWriteError>()("BundleWriteError", {
  cause: Schema.Defect(),
}) {}

const writeFiles = (folder: string, context: PersonaChatContext, driver: string) =>
  Effect.tryPromise({
    try: () => writeBundleFiles(folder, context, driver),
    catch: (cause) => new BundleWriteError({ cause }),
  });

const modelOf = Effect.fn("PersonaChats.modelOf")(function* (
  selection: PersonaTurn["modelSelection"],
) {
  const providers = yield* (yield* ProviderRegistry).getProviders;
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return provider && { provider: provider.driver, id: selection.model };
});

const dutyMachine: DutyMachine = isSandboxRuntime
  ? "sandbox"
  : configuredPoolHostId()
    ? "shared"
    : "own";
/** A shared machine whose owner turned the duty loop on runs other machines' duty work. */
const takesSeatRuns = Effect.map(dutyLoopEnabled, (on) => on && dutyMachine === "shared");

/** What a duty run's thread is for: the duty session held here, or the person who holds it. */
type DutyRunFor = { readonly title: string } & (
  | { readonly session: string }
  | { readonly seatFor: string }
);

/**
 * Before every turn: the relay admits the session on the turn's own model and the approved version,
 * and the bundle files are written again.
 */
const admitTurn = Effect.fn("PersonaChats.admitTurn")(function* (turn: PersonaTurn) {
  const chat = yield* chatOf(turn.threadId);
  if (!chat) return { refusal: "This chat has no persona session. Start a new one." };
  const shell = yield* (yield* ThreadManagementService).getThreadShell(turn.threadId);
  if (shell?.worktreePath !== chat.folder)
    return { refusal: "This persona chat left its own folder. Start a new one." };
  const desk = yield* (yield* BanneretRelayFeed).personaDesk(chat.relayOrigin);
  if (!desk) return { refusal: turnRefusal({ kind: "off" }) };
  const model = yield* modelOf(turn.modelSelection);
  if (!model) return { refusal: turnRefusal({ kind: "modelNotAllowed" }) };
  if (chat.seatFor !== undefined && !(yield* takesSeatRuns))
    return { refusal: "This machine no longer takes duty runs." };
  const context =
    chat.seatFor !== undefined
      ? yield* desk.seat.open(turn.threadId, chat.personaId, model, chat.seatFor)
      : chat.duty
        ? yield* desk.duty.open(turn.threadId, chat.personaId, model, chat.dutySession ?? "")
        : yield* desk.personal.open(turn.threadId, chat.personaId, model);
  yield* writeFiles(chat.folder, context, model.provider);
  return {
    admitted: {
      ...(chat.duty && { duty: true }),
      personaName: context.personaName,
      bundleHash: context.bundleHash,
      tools: new Set(context.bundle.tools.map((tool) => tool.name)),
    },
  };
});

/**
 * A new persona thread in its own folder, admitted by the relay first: a personal chat, or one run
 * of the duty loop.
 */
const openThread = Effect.fn("PersonaChats.openThread")(function* (
  relayOrigin: string,
  personaId: string,
  model: PersonaHubModel,
  run?: DutyRunFor,
) {
  const desk = yield* (yield* BanneretRelayFeed).personaDesk(relayOrigin);
  if (!desk) return { kind: "off" } as const;
  const providers = yield* (yield* ProviderRegistry).getProviders;
  const provider = providers.find(
    (entry) =>
      entry.driver === model.provider &&
      entry.enabled &&
      entry.installed &&
      entry.auth.status !== "unauthenticated" &&
      entry.models.some(({ slug }) => slug === model.id),
  );
  if (!provider) return { kind: "noProvider" } as const;
  const workspace = (yield* readForMemory).find(
    (entry) => !entry.deleted && entry.relay?.origin === relayOrigin,
  );
  if (!workspace) return UNAVAILABLE;
  const random = yield* SecureRandom.SecureRandom;
  const threadId = ThreadId.make(PERSONA_CHAT_PREFIX + (yield* random.uuidV4()));
  const context = !run
    ? yield* desk.personal.open(threadId, personaId, model)
    : "seatFor" in run
      ? yield* desk.seat.open(threadId, personaId, model, run.seatFor)
      : yield* desk.duty.open(threadId, personaId, model, run.session);
  const { projectId } = yield* (yield* ManagedProjectFolders).ensureScratchProject;
  yield* (yield* ThreadLaunchService)
    .launch({
      commandId: CommandId.make(`persona-chat:${yield* random.uuidV4()}`),
      threadId,
      projectId,
      title: run ? `${context.personaName}: ${run.title}` : context.personaName,
      titleRenamed: true,
      modelSelection: { instanceId: provider.instanceId, model: model.id },
      // Persona turns are always supervised (narrowing.ts); the chat shows it from the start.
      runtimeMode: "approval-required",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      createdBy: "user",
      creationSource: "web",
    })
    .pipe(withScratchWorkspace(workspace.id));
  const folder = (yield* (yield* ThreadManagementService).getThreadShell(threadId))?.worktreePath;
  if (!folder) return UNAVAILABLE;
  yield* writeFiles(folder, context, model.provider);
  yield* saveChat(threadId, () => ({
    relayOrigin,
    personaId,
    personaName: context.personaName,
    folder,
    shared: [],
    ...(run && {
      duty: true,
      ...("seatFor" in run ? { seatFor: run.seatFor } : { dutySession: run.session }),
    }),
  }));
  return { kind: "chatStarted", threadId, projectId } as const;
});

const start = (relayOrigin: string, personaId: string, model: PersonaHubModel) =>
  openThread(relayOrigin, personaId, model).pipe(
    Effect.map((result) =>
      result.kind === "chatStarted"
        ? ({ kind: "chatStarted", threadId: result.threadId } as const)
        : result,
    ),
  );

class DutyRunError extends Schema.TaggedError<DutyRunError>()("DutyRunError", {
  reason: Schema.String,
}) {}

/** A new thread for one duty run, with its prompt sent. */
const startRun = Effect.fn("PersonaChats.startDutyRun")(function* (
  relayOrigin: string,
  personaId: string,
  model: PersonaHubModel,
  run: DutyRunFor,
  prompt: string,
) {
  const thread = yield* openThread(relayOrigin, personaId, model, run);
  if (thread.kind !== "chatStarted") return yield* new DutyRunError({ reason: thread.kind });
  const random = yield* SecureRandom.SecureRandom;
  const key = `persona-duty:${yield* random.uuidV4()}`;
  yield* (yield* ThreadManagementService).sendToThread({
    projectId: thread.projectId,
    threadId: thread.threadId,
    commandId: CommandId.make(key),
    messageId: MessageId.make(key),
    text: prompt,
    attachments: [],
    mode: "queue",
    createdBy: "agent",
    creationSource: "server",
  });
  return thread.threadId;
});

/** Duty runs as threads: one new thread for each. */
const threadRunner = (relayOrigin: string) => ({
  start: (task: DutyTask) =>
    startRun(
      relayOrigin,
      task.personaId,
      task.model,
      { title: dutyTitle(task), session: task.session },
      task.prompt,
    ),
  read: Effect.fn("PersonaChats.readDutyRun")(function* (threadId: string) {
    const threads = yield* ThreadManagementService;
    const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
    // A run the holder deleted is over, with nothing to send.
    if (!shell) return { ended: true };
    const { runs, messages } = yield* threads.getThreadRecords(ThreadId.make(threadId), [
      "runs",
      "messages",
    ]);
    const queuedTurn = threadHasQueuedTurnStart(shell, yield* Clock.currentTimeMillis);
    return dutyRunState({ ...shell, queuedTurn }, runs, messages);
  }),
  stop: Effect.fn("PersonaChats.stopDutyRun")(function* (id: string) {
    const threadId = ThreadId.make(id);
    // Its tools go first, so nothing is offered while the agent process is being ended.
    revokePersona(threadId);
    const threads = yield* ThreadManagementService;
    if (yield* threads.getThreadShell(threadId)) yield* threads.forceStopThread({ threadId });
  }),
});

/** This shared machine's side of a run another machine sends: the same threads, admitted here. */
const seatMachine = {
  open: (input: SeatRunStart) =>
    startRun(
      input.relayOrigin,
      input.personaId,
      input.model,
      { title: input.title, seatFor: input.operatorId },
      input.prompt,
    ),
  read: Effect.fn("PersonaChats.readSeatRun")(function* (threadId: string) {
    const chat = yield* chatOf(threadId);
    if (chat?.seatFor === undefined) return null;
    return yield* threadRunner(chat.relayOrigin).read(threadId);
  }),
  stop: Effect.fn("PersonaChats.stopSeatRun")(function* (threadId: string) {
    const chat = yield* chatOf(threadId);
    if (chat) yield* threadRunner(chat.relayOrigin).stop(threadId);
  }),
  held: Effect.fn("PersonaChats.seatRunHeld")(function* (input: SeatRunStart) {
    const desk = yield* (yield* BanneretRelayFeed).personaDesk(input.relayOrigin);
    return desk ? yield* desk.seat.held(input.personaId, input.operatorId) : false;
  }),
};

/** Takes duty runs from linked environments, and ends the ones their holder stopped following. */
const runSeat = Effect.gen(function* () {
  const context = yield* Effect.context<Effect.Services<SeatCall>>();
  const runs = makeSeatRuns<Effect.Error<SeatCall>>({
    open: (input) => seatMachine.open(input).pipe(Effect.provideContext(context)),
    read: (id) => seatMachine.read(id).pipe(Effect.provideContext(context)),
    stop: (id) => seatMachine.stop(id).pipe(Effect.provideContext(context)),
    held: (input) => seatMachine.held(input).pipe(Effect.provideContext(context)),
  });
  yield* installSeatRuns(runs);
  yield* Effect.sleep(DUTY_LOOP_INTERVAL).pipe(
    Effect.andThen(runs.sweep),
    Effect.forever,
    Effect.forkScoped,
  );
});
type SeatCall = ReturnType<(typeof seatMachine)[keyof typeof seatMachine]>;

/**
 * Runs the duty loop for every company this machine joined. Off unless the machine's owner turns it
 * on: it starts agent runs on their provider usage without being asked.
 */
const runDutyLoops = Effect.gen(function* () {
  const loops = new Map<PersonaDesk, ReturnType<typeof makeDutyLoop<DutyFailure, DutyServices>>>();
  const scope = yield* Effect.scope;
  return yield* Effect.gen(function* () {
    yield* Effect.sleep(DUTY_LOOP_INTERVAL);
    for (const workspace of yield* readForMemory) {
      const origin = !workspace.deleted && workspace.relay?.origin;
      if (!origin) continue;
      const desk = yield* (yield* BanneretRelayFeed).personaDesk(origin);
      if (!desk) continue;
      let loop = loops.get(desk);
      if (!loop) {
        // Named, or the types are taken from `start` alone and `stop` can fail in more ways.
        loop = makeDutyLoop<DutyFailure, DutyServices>(
          desk.duty,
          threadRunner(origin),
          dutyMachine,
          makeSeatRunner({
            links: yield* PeerLinks,
            http: yield* HttpClient.HttpClient,
            relayOrigin: origin,
            operator: desk.duty.operator,
          }),
        );
        loops.set(desk, loop);
        // A released or reassigned duty stops its run at once, not at the next look.
        yield* desk.duty.ended.pipe(
          Effect.andThen(loop.reconcile),
          Effect.forever,
          Effect.forkIn(scope),
        );
      }
      yield* loop.tick;
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("The persona duty loop failed", cause)),
    Effect.forever,
  );
});
const DUTY_LOOP_INTERVAL = "1 minute";
type DutyRunnerOf = ReturnType<typeof threadRunner>;
type DutyCall = ReturnType<DutyRunnerOf[keyof DutyRunnerOf]>;
type DutyFailure = Effect.Error<DutyCall> | SeatRunError;
type DutyServices = Effect.Services<DutyCall>;

/** Posts one reply to the persona's reports. The text is read here, never taken from the client. */
const share = Effect.fn("PersonaChats.share")(function* (threadId: string, messageId: string) {
  const chat = yield* chatOf(threadId);
  if (!chat || chat.duty) return UNAVAILABLE;
  if (chat.shared.includes(messageId))
    return { kind: "shared", chat: view(threadId, chat) } as const;
  const { thread, messages } = yield* (yield* ThreadManagementService).getThreadRecords(
    ThreadId.make(threadId),
    ["messages"],
  );
  const reply = messages.find((message) => message.id === messageId);
  if (reply?.role !== "assistant" || reply.streaming || !reply.text.trim()) return UNAVAILABLE;
  const desk = yield* (yield* BanneretRelayFeed).personaDesk(chat.relayOrigin);
  if (!desk) return { kind: "off" } as const;
  const model = yield* modelOf(thread.modelSelection);
  if (!model) return { kind: "modelNotAllowed" } as const;
  yield* desk.personal.report(threadId, chat.personaId, model, reply.text);
  const saved = yield* saveChat(threadId, (current) => ({
    ...(current ?? chat),
    shared: [...new Set([...(current ?? chat).shared, messageId])],
  }));
  return { kind: "shared", chat: view(threadId, saved) } as const;
});

/** Proposes the note the person wrote. Nothing is shared until a persona manager accepts it. */
const propose = Effect.fn("PersonaChats.propose")(function* (threadId: string, text: string) {
  const chat = yield* chatOf(threadId);
  // A duty run works unattended on what someone else wrote; only a person's own chat proposes.
  if (!chat || chat.duty) return UNAVAILABLE;
  const shell = yield* (yield* ThreadManagementService).getThreadShell(ThreadId.make(threadId));
  if (!shell) return UNAVAILABLE;
  const desk = yield* (yield* BanneretRelayFeed).personaDesk(chat.relayOrigin);
  if (!desk) return { kind: "off" } as const;
  const model = yield* modelOf(shell.modelSelection);
  if (!model) return { kind: "modelNotAllowed" } as const;
  yield* desk.personal.propose(threadId, chat.personaId, model, text.trim());
  return { kind: "proposed" } as const;
});

/** A chat knows its own relay, so the screens name only the thread. */
const info = Effect.fn("PersonaChats.info")(function* (threadId: string) {
  const chat = yield* chatOf(threadId);
  return chat ? ({ kind: "chat", chat: view(threadId, chat) } as const) : UNAVAILABLE;
});

const TEMPLATES = {
  kind: "templates",
  items: PERSONA_TEMPLATES.map(({ id, name, description }) => ({ id, name, description })),
} as const;

const useTemplate = Effect.fn("PersonaChats.useTemplate")(function* (
  relayOrigin: string,
  templateId: string,
) {
  const template = PERSONA_TEMPLATES.find(({ id }) => id === templateId);
  if (!template) return UNAVAILABLE;
  const desk = yield* (yield* BanneretRelayFeed).personaDesk(relayOrigin);
  return desk ? yield* desk.create(template) : ({ kind: "off" } as const);
});

/**
 * The actions that only read; every other one needs the person, never an agent. A persona's
 * settings are not here: they hold the instructions and the audit log. Nor are proposed memory
 * notes, which people write in their private chats.
 */
const READS: ReadonlySet<PersonaHubAction["kind"]> = new Set([
  "catalog",
  "models",
  "queue",
  "reports",
  "approvals",
  "templates",
]);

const isRefused = (error: unknown): error is Refused =>
  typeof error === "object" && error !== null && "_tag" in error && error._tag === "Refused";

export const personaRpcHandlers = (person: Effect.Effect<boolean>) => ({
  [BANNERET_RELAY_FEED_WS_METHODS.personas]: Effect.fn("PersonaChats.rpc")(function* (input: {
    readonly relayOrigin: string;
    readonly action: PersonaHubAction;
  }) {
    const { relayOrigin, action } = input;
    if (!READS.has(action.kind) && !(yield* person)) return { kind: "forbidden" } as const;
    // One generator, so the branches' errors and services add up to one type.
    const run = Effect.gen(function* () {
      switch (action.kind) {
        case "startChat":
          return yield* start(relayOrigin, action.personaId, action.model);
        case "chat":
          return yield* info(action.threadId);
        case "shareReply":
          return yield* share(action.threadId, action.messageId);
        case "proposeMemory":
          return yield* propose(action.threadId, action.text);
        case "templates":
          return TEMPLATES;
        case "useTemplate":
          return yield* useTemplate(relayOrigin, action.templateId);
        default:
          return yield* (yield* BanneretRelayFeed).personas(relayOrigin, action);
      }
    });
    return yield* run.pipe(
      Effect.catch((error) =>
        isRefused(error)
          ? Effect.succeed(error.result)
          : Effect.as(Effect.logWarning("Persona chat action failed", error), UNAVAILABLE),
      ),
    );
  }),
});

/** The tool a completed turn item used, or null when the item is not a tool call. */
function toolOfItem(item: { readonly type: string; readonly toolName?: string | null }) {
  switch (item.type) {
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "subagent":
      return item.type;
    case "dynamic_tool":
      return item.toolName ?? item.type;
    default:
      return null;
  }
}

/**
 * Records each finished tool call of a persona chat, and of the threads it delegates to, in the
 * persona's audit log, by name only.
 */
export const makePersonaAudit = Effect.sync(() => {
  const recorded = new Set<string>();
  // The chat each delegated thread records under, or null. A thread's lineage never changes.
  const delegated = new Map<string, string | null>();
  const keep = (full: Set<string> | Map<string, unknown>) => {
    if (full.size > 2000) full.delete(full.keys().next().value!);
  };
  const chatIdFor = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (isPersonaChatThread(threadId)) return threadId;
    const known = delegated.get(threadId);
    if (known !== undefined) return known;
    const shell = yield* (yield* ThreadManagementService).getThreadShell(threadId);
    if (!shell) return null;
    // A delegated thread keeps the root of the thread that started it, however deep.
    const { rootThreadId } = shell.lineage;
    const chatId = isPersonaChatThread(rootThreadId) ? rootThreadId : null;
    delegated.set(threadId, chatId);
    keep(delegated);
    return chatId;
  });
  return Effect.fn("PersonaChats.audit")(function* (event: OrchestrationV2DomainEvent) {
    if (event.type !== "turn-item.updated") return;
    const item = event.payload;
    const tool = toolOfItem(item);
    if (!tool || (item.status !== "completed" && item.status !== "failed")) return;
    // A provider's item ids repeat between threads, so a call is named by its thread and run too.
    const use = [event.threadId, item.runId, item.id].join(" ");
    if (recorded.has(use)) return;
    const chatId = yield* chatIdFor(event.threadId);
    if (!chatId) return;
    recorded.add(use);
    keep(recorded);
    const chat = yield* chatOf(chatId);
    if (!chat) return;
    const desk = yield* (yield* BanneretRelayFeed).personaDesk(chat.relayOrigin);
    // Under the chat's own relay session: a delegated thread has none.
    if (desk) yield* desk.personal.toolUsed(chatId, tool, use);
  });
});

export const setupPersonaChats = Effect.gen(function* () {
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof admitTurn>>>();
  yield* installPersonaTurnGate((turn) =>
    admitTurn(turn).pipe(
      Effect.catch((error) =>
        isRefused(error)
          ? Effect.succeed({ refusal: turnRefusal(error.result) })
          : Effect.as(Effect.logWarning("Could not admit a persona turn", error), {
              refusal: turnRefusal(UNAVAILABLE),
            }),
      ),
      Effect.provideContext(context),
    ),
  );
  yield* installDutyUsage(yield* ProviderRegistry);
  if (yield* dutyLoopEnabled) yield* Effect.forkScoped(runDutyLoops);
  if (yield* takesSeatRuns) yield* runSeat;
  const audit = yield* makePersonaAudit;
  const orchestrator = yield* OrchestratorV2;
  yield* orchestrator.streamDomainEvents.pipe(
    Stream.runForEach((event) =>
      audit(event).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record a persona tool call", cause),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});
