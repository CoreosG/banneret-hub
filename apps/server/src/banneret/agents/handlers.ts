import { callOutsideTool } from "../sandbox/OutsideChat.ts";
import {
  isOutsideThread,
  readOutsideBinding,
  OUTSIDE_READ_TOOL,
  OUTSIDE_WRITE_TOOL,
} from "../sandbox/OutsideThread.ts";
import { ServerConfig as OutsideServerConfig } from "../../config.ts";
import { remoteTarget } from "../../peer/PeerForwarding.ts";
import { linkedDesignationRequest, linkedMoveRequest } from "./linkedOrganization.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { trackThreadTake, withThreadLeaseLock } from "../lease/ThreadLeaseOwnership.ts";
import { currentReviewHead, reviewSource } from "../chat/ReviewCheckout.ts";
import { Trackers } from "../trackers.ts";
import { answerInboxAsks } from "../chat/Deliveries.ts";
import { makePauseStore } from "../PauseStore.ts";
import { makeAnswerRuns } from "../chat/AnswerRuns.ts";
import { makeLaneBriefs } from "../chat/LaneBriefs.ts";
import { laneDeliveryText, laneNonce } from "../chat/LaneText.ts";
import {
  reviewThreadId,
  activeRun,
  answeringAsk,
  runReceipt,
  capReached,
} from "../chat/AnswerTurn.ts";
import { featureEnabled } from "../Features.ts";
import { pauseRelayOrigin } from "./pause.ts";
import { makePause } from "../Pause.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as DateTime from "effect/DateTime";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { searchKnowledge, knowledgeLabel } from "../memory/KbIndex.ts";
import { personalMessage, sameRule, sentences } from "../memory/corrections.ts";
import * as Schema from "effect/Schema";
import { skillCatalog, describeSkill } from "../skills/catalog.ts";
import { hubServes, memoryAccess, unavailable } from "../memory/access.ts";
import { readPointer } from "../memory/pointer.ts";
import { agentAccess } from "../memory/agentAccess.ts";
import { chooseProposalBox, inNoteLayer, searchLayers } from "../memory/layers.ts";
import {
  funnelRoute,
  newNoteKey,
  noOrchestrator,
  propose as funnelPropose,
  roleKey,
  triage,
} from "../memory/funnel.ts";
import { parseSkill } from "../skills/format.ts";
import type { MemoryBox } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ModelNoteScope, NoteStore, Proposal } from "../memory/store.ts";
import { modelOutput } from "../memory/modelOutput.ts";
// Banneret Hub: the agent toolkit's handlers. Every call first finds the company the calling thread works for;
// a thread outside one is refused before anything is asked of a relay or a tracker. Lease calls run through
// LeaseService with the same reference the Board builds, so the claim grammar, the settle window, the read-back
// and the account and triage checks are the ones the Take and Release buttons get.
import {
  AGENT_ASK_ROUTING_FLAG,
  allBoardCards,
  CHAT_SEARCH_TOO_LONG,
  chatSearchFits,
  type SandboxAction,
  type BanneretBoardCard,
  type BanneretFeedNeedsItem,
  type BanneretFeedState,
  type IssueRef,
  OrchestratorMcpFailure,
  IssueTrackerKind,
  offeredReleaseReasons,
  TaskLeaseError,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as IssueService from "../../issue/IssueService.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadIssueService from "../../orchestration-v2/ThreadIssueService.ts";
import { updateTaskLink } from "../sources/taskLink.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import {
  checkTask,
  LeaseService,
  releaseTask,
  takeTask,
  withdrawTask,
} from "../lease/LeaseService.ts";
import { follow, hasHandoff } from "./SandboxHandoff.ts";
import { poolResources, sandboxBooking, BanneretEnrolment, relayHash } from "../relay/Enrolment.ts";
import { SANDBOX_CLAIM_REQUIRED } from "../relay/WorkflowDocument.ts";
import { OutsideClaimAuthority, readSandboxPolicy } from "../lease/SandboxAdmission.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { type AgentRelay, BanneretAgentRelays } from "./AgentRelays.ts";
import { verifyPushedWork } from "../chat/pushedWork.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { handoffNote } from "../chat/handoffNote.ts";
import { invalid, providerName, threadChat } from "../chat/AgentChat.ts";
import { makeProgressWriter } from "../chat/ProgressWriter.ts";
import { AgentToolkit, NamedAskPr } from "./tools.ts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { moveHandler, orchestratorHandler, reason, usageSwitchHandler } from "./threadHandlers.ts";
import { openItemHandler } from "./openItemHandler.ts";
import { recipeApprovalHandler } from "./recipeApproval.ts";
import { recipeProposalHandler } from "./recipeProposal.ts";
import { projectOrchestratorHandler } from "../ProjectOrchestratorLive.ts";
import { TurnEndMoves } from "./turnEndMoves.ts";

const DEFAULT_BOARD_LIMIT = 50;
const isTaskLeaseError = Schema.is(TaskLeaseError);

/**
 * Needs kinds whose titles are fixed words or board content. The relay reads Needs only as the person, so
 * no agent read rule applies to it. The contract keeps message text, review questions and hand-off goals out
 * of titles, and this list is a second guard. Kinds are an open set, so an agent gets the title of a listed
 * kind only. `needView` names each field it passes on, so `ask` and `goal` never reach an agent.
 */
const AGENT_NEEDS_KINDS = new Set([
  "thread_question",
  "thread_approval",
  "pull_request",
  "pr_approval",
  "waiting_for_approver",
  "review_question",
  "promotion",
  "health",
  "recommendation",
]);
const HIDDEN_NEED = "Not shown to agents. Your person can open it in Needs you.";

const needView = (item: BanneretFeedNeedsItem) => {
  const shown = AGENT_NEEDS_KINDS.has(item.kind) && item.chatRead === undefined;
  return {
    id: item.id,
    kind: item.kind,
    title: shown ? item.title : HIDDEN_NEED,
    ...(shown && item.recommendation !== undefined && { recommendation: item.recommendation }),
    ...(shown && item.from !== undefined && { from: item.from.login }),
    ...(shown && item.url !== undefined && { url: item.url }),
    createdAt: item.createdAt,
  };
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const notInCompany = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "This thread's project is not in an Enterprise workspace this machine has joined, so it has no company board or leases.",
});

/**
 * The claim's `<agent>`: the provider and the start of the thread id, such as `claude-1a2b3c4d`. Never the
 * thread title, which stays on the machine.
 */
const agentLabel = (provider: string, threadId: string): string => {
  const slug = (text: string) => text.replace(/[^A-Za-z0-9._-]+/g, "").slice(0, 32);
  const label = [
    slug(provider) || "agent",
    slug(threadId.replace(/^thread[:_-]?/i, "")).slice(0, 8),
  ]
    .filter((part) => part !== "")
    .join("-");
  return label.slice(0, 64);
};

// Review checkout takes only a full 40-character head, in the lower case the relay keeps.
const REVIEW_HEAD = /^[0-9a-f]{40}$/i;
const isNamedAskPr = Schema.is(NamedAskPr);

/** The pull request as `banneret_agent_ask` names it, only when its own URL and head say so. */
const reviewOf = ({ url, number, headSha }: BanneretBoardCard["prs"][number]) => {
  const parsed = sourceControlDefinitions.parseChangeRequestUrl(url);
  if (parsed?.link.number !== number || headSha === undefined || !REVIEW_HEAD.test(headSha))
    return undefined;
  const review = {
    tracker: String(parsed.definition.kind),
    host: new URL(url).host.toLowerCase(),
    repo: parsed.link.repository,
    number,
    headSha: headSha.toLowerCase(),
  };
  return isNamedAskPr(review) ? review : undefined;
};

const cardView = (card: BanneretBoardCard) => ({
  id: card.task.id,
  title: card.task.title,
  url: card.task.ref.url,
  repo: card.task.ref.scope,
  column: card.column,
  status: card.status,
  statusWhy: card.statusWhy,
  ...(card.lease === undefined
    ? {}
    : { holder: card.lease.holder.login, leaseState: card.lease.state }),
  assignees: card.assignees.map((person) => person.login),
  ...(card.lastRelease === undefined
    ? {}
    : {
        lastRelease: {
          by: card.lastRelease.by.login,
          at: card.lastRelease.at,
          reason: card.lastRelease.reason,
          freeToContinue: card.lastRelease.freeToContinue,
          ...(card.lastRelease.reasonText === undefined
            ? {}
            : { reasonText: card.lastRelease.reasonText }),
          ...(card.lastRelease.note === undefined ? {} : { note: card.lastRelease.note }),
        },
      }),
  prs: card.prs.map((pr) => {
    const review = reviewOf(pr);
    return {
      number: pr.number,
      url: pr.url,
      state: pr.state,
      ...(pr.checks === undefined ? {} : { checks: pr.checks.state }),
      ...(review === undefined ? {} : { review }),
    };
  }),
  restsOn: card.restsOn,
});

const problemOf = (read: { readonly problem?: { readonly message: string } | undefined }) =>
  read.problem === undefined ? {} : { problem: read.problem.message };

const encodeMemory = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const enrolment = yield* BanneretEnrolment;
  const outsideConfig = yield* OutsideServerConfig;
  const relays = yield* BanneretAgentRelays;
  const feed = yield* BanneretRelayFeed;
  const projects = yield* Effect.serviceOption(ProjectService);
  const leases = yield* LeaseService;
  const issues = yield* IssueService.IssueService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const threads = yield* ThreadManagementService;
  const providers = yield* Effect.serviceOption(ProviderRegistry);
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const writesOrganization = <
    P extends {
      readonly environmentId?: EnvironmentId | undefined;
      readonly threadId?: ThreadId | undefined;
    },
    A,
    E,
    R,
  >(
    handle: (input: P) => Effect.Effect<A, E, R>,
  ) =>
    McpToolAccess.either(
      (input: P) => input.environmentId === undefined || input.environmentId === environmentId,
      McpToolAccess.writesThreads((input: P) => [input.threadId], handle),
      McpToolAccess.writesThreads(() => [], handle),
    );

  const callerThread = Effect.map(
    McpInvocationContext.McpInvocationContext,
    (scope) => scope.thread,
  );

  const threadContext =
    yield* Effect.context<
      Exclude<
        Effect.Services<
          | ReturnType<typeof linkedMoveRequest>
          | ReturnType<typeof linkedDesignationRequest>
          | ReturnType<typeof moveHandler>
          | ReturnType<typeof orchestratorHandler>
          | ReturnType<typeof checkTask>
          | ReturnType<typeof takeTask>
          | ReturnType<typeof releaseTask>
          | ReturnType<typeof withdrawTask>
        >,
        McpInvocationContext.McpInvocationContext
      >
    >();
  const openItemContext =
    yield* Effect.context<
      Exclude<Effect.Services<ReturnType<typeof openItemHandler>>, SqlClient.SqlClient>
    >();
  const recipeApprovalContext =
    yield* Effect.context<
      Exclude<Effect.Services<ReturnType<typeof recipeApprovalHandler>>, SqlClient.SqlClient>
    >();
  const recipeProposalContext =
    yield* Effect.context<
      Exclude<Effect.Services<ReturnType<typeof recipeProposalHandler>>, SqlClient.SqlClient>
    >();
  const projectOfferContext =
    yield* Effect.context<
      Exclude<Effect.Services<ReturnType<typeof projectOrchestratorHandler>>, SqlClient.SqlClient>
    >();
  const usageGuard = yield* UsageGuard;
  const turnEnd = yield* Effect.serviceOption(TurnEndMoves);
  if (Option.isSome(turnEnd))
    yield* turnEnd.value.register((caller, args) =>
      moveHandler(caller, args as Parameters<typeof moveHandler>[1], false).pipe(
        Effect.mapError(reason),
        Effect.provideContext(threadContext),
      ),
    );
  const callerThreadId = Effect.flatMap(callerThread, (thread) =>
    thread === undefined
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "A Hub thread is required.",
          }),
        )
      : Effect.succeed(thread.threadId),
  );

  /** The company the calling thread works for, read now. */
  const requireRelay = Effect.gen(function* () {
    const thread = yield* callerThread;
    const relay = thread === undefined ? null : yield* relays.forThread(thread.threadId);
    if (thread === undefined || relay === null) return yield* notInCompany;
    return { thread, relay };
  });

  /** The relay's current feed state, from memory: the board and its flags as last read. */
  const feedState = (relay: AgentRelay) =>
    Stream.runHead(feed.events(relay.relayOrigin)).pipe(
      Effect.map(Option.getOrUndefined<BanneretFeedState>),
    );

  const companyOf = (relay: AgentRelay) => ({ company: relay.company, me: relay.me.login });

  const agentFor = Effect.fn("BanneretAgentTools.agentFor")(function* (thread: {
    readonly threadId: ThreadId;
    readonly providerInstanceId: string;
  }) {
    const known = Option.isNone(providers)
      ? undefined
      : (yield* providers.value.getProviders).find(
          (provider) => provider.instanceId === thread.providerInstanceId,
        );
    return agentLabel(providerName(known?.driver ?? "agent"), thread.threadId);
  });

  /**
   * The board names the issue directly. Only the relay supplies the person for the lease.
   */
  const leaseRef = Effect.fn("BanneretAgentTools.leaseRef")(function* (
    relay: AgentRelay,
    taskId: string,
  ) {
    const state = yield* feedState(relay);
    const board = state?.board ?? null;
    const owner = state?.elsewhere?.tasks ?? (yield* feed.elsewhere(relay.relayOrigin))?.tasks;
    const provider = owner?.owner === "external" && owner.leases !== "unsupported";
    if (board === null && !provider) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `${relay.company}'s relay does not offer a board, so tasks cannot be taken here.`,
      });
    }
    if (!provider && !board?.leases) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `${relay.company}'s relay does not read leases, so take and release are off.`,
      });
    }
    const card = allBoardCards(board?.value).find((candidate) => candidate.task.id === taskId);
    const task = card?.task ?? (yield* feed.task(relay.relayOrigin, taskId)).value?.task;
    if (task === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "task_not_found",
        message: `${relay.company}'s board has no task ${taskId}.`,
      });
    }
    return {
      tracker: IssueTrackerKind.make(provider ? "external" : task.ref.tracker),
      host: task.ref.host,
      scope: task.ref.scope,
      key: task.ref.key,
      relayOrigin: relay.relayOrigin,
      taskId,
      ...(provider && { sourceTask: task }),
    };
  });

  /**
   * Links the thread to the task's issue after a take, so its heartbeat names the task and keeps the lease
   * fresh while the agent works. Best effort: a take that succeeded never fails for it.
   */
  const linkThread = Effect.fn("BanneretAgentTools.linkThread")(
    function* (threadId: ThreadId, ref: IssueRef & { readonly host: string }) {
      const issue = yield* issues.linkMetadata(ref);
      yield* threadIssues.link({
        threadId,
        ref,
        url: issue.url,
        displayKey: issue.displayKey,
        title: issue.title,
        source: "agent",
      });
    },
    (effect) => Effect.ignoreCause(effect),
  );

  const getChat = Effect.fn(function* (register: boolean, content?: object) {
    const { thread, relay } = yield* requireRelay;
    const client = yield* threadChat({
      enrolment,
      providers,
      thread,
      relayOrigin: relay.relayOrigin,
    });
    if (content) yield* client.checkSecrets(content);
    if (register) yield* client.ensure;
    return client;
  });
  const chat = getChat(true);
  const writeProgress = yield* makeProgressWriter<OrchestratorMcpFailure>();
  const watchContext = yield* Effect.context<Effect.Services<ReturnType<typeof follow>>>();
  const poolFailure = (error: { message: string }) =>
    new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
  const sandboxContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof sandboxBooking>>>();
  const sandbox = Effect.fn("BanneretAgentTools.sandbox")(function* (
    action: typeof SandboxAction.Type,
  ) {
    const { relay } = yield* requireRelay;
    return yield* sandboxBooking({
      relayOrigin: relay.relayOrigin,
      action,
    }).pipe(Effect.provideContext(sandboxContext), Effect.mapError(poolFailure));
  });
  const pauseDatabase = yield* Effect.serviceOption(SqlClient.SqlClient);
  const memoryContext =
    yield* Effect.context<
      Effect.Services<
        | ReturnType<typeof memoryAccess>
        | ReturnType<typeof agentAccess>
        | ReturnType<typeof skillCatalog>
      >
    >();
  const accessForCaller = Effect.fn("BanneretMemory.caller")(function* (
    capability: "memory" | "search" = "memory",
  ) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (!scope.thread) return yield* unavailable();
    const thread = scope.thread.threadId;
    if (
      !(yield* hubServes(thread, scope.environmentId, capability).pipe(
        Effect.provideContext(memoryContext),
      ))
    )
      return yield* unavailable();
    const access = yield* memoryAccess(thread, scope.environmentId, capability).pipe(
      Effect.provideContext(memoryContext),
    );
    return { thread, access };
  });
  const memoryModel = Effect.fn("BanneretMemory.callerOutput")(function* <A, E, R>(
    render: (
      access: Effect.Success<ReturnType<typeof agentAccess>>,
      context: ModelNoteScope,
    ) => Effect.Effect<A, E, R>,
  ) {
    const caller = yield* McpInvocationContext.McpInvocationContext;
    if (!caller.thread) return yield* unavailable();
    const { threadId, providerInstanceId } = caller.thread;
    const result = yield* modelOutput(threadId, caller.environmentId, (access) =>
      Effect.gen(function* () {
        const current = access.providerInstanceId === providerInstanceId;
        const driver =
          !current || Option.isNone(providers)
            ? undefined
            : (yield* providers.value.getProviders).find(
                (provider) => provider.instanceId === providerInstanceId,
              )?.driver;
        return yield* render(access, { thread: threadId, driver });
      }),
    ).pipe(Effect.provideContext(memoryContext));
    return { data: result.serialized };
  });
  /** Runs `run` in the note layer that holds `key`, project and workspace before Personal. */
  const memory = Effect.fn("BanneretMemory.invoke")(function* <T>(
    key: string,
    run: (store: NoteStore, scope: ModelNoteScope) => T,
  ) {
    return yield* memoryModel((access, scope) =>
      inNoteLayer(access, key, (store) => run(store, scope)),
    );
  });
  const requireNote = (store: NoteStore, key: string, scope: ModelNoteScope) => {
    const note = store.modelNote(key, scope);
    if (!note) throw unavailable();
    return note;
  };
  /** The one ticked note box a proposal goes to, or why it cannot. */
  const proposalBox = Effect.fn("BanneretMemory.proposalBox")(function* (
    boxes: ReadonlyArray<MemoryBox>,
    asked: "project" | "workspace" | "personal" | undefined,
  ) {
    const chosen = chooseProposalBox(boxes, asked);
    return "box" in chosen ? chosen.box : yield* invalid(chosen.refused);
  });
  const proposeInBox = <T>(
    access: Effect.Success<ReturnType<typeof agentAccess>>,
    target: Proposal["scope"],
    run: (store: NoteStore) => T,
  ) => (target === "personal" ? access.openPersonal(run) : access.open(run));
  const proposalOrigin = Effect.fn("BanneretMemory.proposalOrigin")(function* (threadId: ThreadId) {
    const shell = yield* (yield* ThreadManagementService)
      .getThreadShell(threadId)
      .pipe(Effect.mapError(() => unavailable()));
    return {
      threadId,
      title: shell?.title ?? "Untitled thread",
      ...(shell?.activeRunId ? { turn: shell.activeRunId } : {}),
    };
  });
  const catalog = Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (!scope.thread) return yield* unavailable();
    const thread = scope.thread.threadId;
    const result = yield* skillCatalog(thread, scope.environmentId).pipe(
      Effect.provideContext(memoryContext),
    );
    return { ...result, thread };
  });
  return {
    banneret_skills_list: McpToolAccess.readsAsCaller(() =>
      Effect.map(catalog, ({ skills }) => ({ skills: Array.from(skills.values(), describeSkill) })),
    ),
    banneret_skills_get: McpToolAccess.readsAsCaller(({ name }) =>
      Effect.gen(function* () {
        const { skills, open, openPersonal, thread } = yield* catalog;
        const skill = skills.get(name);
        if (!skill)
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Unknown skill.",
          });
        const key = skill.key;
        if (key)
          yield* skill.layer === "personal"
            ? openPersonal((s) => s.use(key, thread))
            : open((s) => s.use(key, thread));
        return { ...describeSkill(skill), text: skill.text };
      }),
    ),
    banneret_skills_propose: McpToolAccess.actsAsCaller(({ text, why, box }) =>
      Effect.gen(function* () {
        const { thread } = yield* accessForCaller();
        yield* catalog;
        // A skill proposal is a note, so the thread's boxes decide whether and where it goes.
        const caller = yield* McpInvocationContext.McpInvocationContext;
        const access = yield* agentAccess(thread, caller.environmentId).pipe(
          Effect.provideContext(memoryContext),
        );
        const target = yield* proposalBox(access.boxes, box);
        // A chat's skill proposal is a candidate for its orchestrator, like any note.
        const route = yield* funnelRoute(thread, caller.environmentId).pipe(
          Effect.provideContext(memoryContext),
        );
        const sent = yield* funnelPropose(access.raw, route, {
          key: newNoteKey("skill"),
          text,
          kind: "skill",
          scope: target,
          source: parseSkill(text).name,
          why,
        });
        if (sent.status === "none") return yield* invalid(noOrchestrator);
        return {
          key: sent.key,
          status:
            sent.status === "sent" ? ("sent_to_orchestrator" as const) : ("proposed" as const),
        };
      }),
    ),
    banneret_thread_move: writesOrganization((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const destination = remoteTarget(scope, input.environmentId);
        if (destination !== undefined) return yield* linkedMoveRequest(destination, input);
        return yield* moveHandler(yield* callerThreadId, input);
      }).pipe(Effect.mapError(reason), Effect.provideContext(threadContext)),
    ),
    banneret_orchestrator: writesOrganization((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const destination = remoteTarget(scope, input.environmentId);
        if (destination !== undefined) return yield* linkedDesignationRequest(destination, input);
        return yield* orchestratorHandler(yield* callerThreadId, input);
      }).pipe(Effect.mapError(reason), Effect.provideContext(threadContext)),
    ),
    banneret_open_item: McpToolAccess.actsAsCaller((input) =>
      Option.isNone(pauseDatabase)
        ? Effect.fail(
            new OrchestratorMcpFailure({
              code: "feature_unavailable",
              message: "Open items are unavailable.",
            }),
          )
        : callerThreadId.pipe(
            Effect.flatMap((caller) => openItemHandler(caller, input)),
            Effect.mapError(reason),
            Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
            Effect.provideContext(openItemContext),
          ),
    ),
    banneret_recipe_approval: McpToolAccess.actsAsCaller((input) =>
      Option.isNone(pauseDatabase)
        ? Effect.fail(invalid("Recipe approvals are unavailable."))
        : callerThreadId.pipe(
            Effect.flatMap((caller) => recipeApprovalHandler(caller, input)),
            Effect.mapError(reason),
            Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
            Effect.provideContext(recipeApprovalContext),
          ),
    ),
    banneret_recipe_propose: McpToolAccess.actsAsCaller((input) =>
      Option.isNone(pauseDatabase)
        ? Effect.fail(invalid("Recipe setup is unavailable."))
        : callerThreadId.pipe(
            Effect.flatMap((caller) => recipeProposalHandler(caller, input)),
            Effect.mapError(reason),
            Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
            Effect.provideContext(recipeProposalContext),
          ),
    ),
    banneret_project_orchestrator: McpToolAccess.actsAsCaller((input) =>
      Option.isNone(pauseDatabase)
        ? Effect.fail(
            new OrchestratorMcpFailure({
              code: "feature_unavailable",
              message: "Project orchestrators are unavailable.",
            }),
          )
        : callerThreadId.pipe(
            Effect.flatMap((caller) => projectOrchestratorHandler(caller, input)),
            Effect.mapError(reason),
            Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
            Effect.provideContext(projectOfferContext),
          ),
    ),
    banneret_usage_switch: McpToolAccess.writesThreads(
      () => [],
      (input) =>
        callerThreadId.pipe(
          Effect.flatMap((caller) => usageSwitchHandler(caller, input)),
          Effect.mapError(reason),
          Effect.provideContext(threadContext),
          Effect.provideService(UsageGuard, usageGuard),
        ),
    ),
    banneret_pause: McpToolAccess.actsAsCaller(({ action = "pause" }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const relayOrigin = !scope.thread
          ? undefined
          : yield* pauseRelayOrigin(scope.thread.threadId, scope.environmentId).pipe(
              Effect.provideContext(memoryContext),
            );
        if (relayOrigin === undefined || Option.isNone(pauseDatabase))
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only a local company orchestrator can change pause.",
          });
        if (
          !(yield* featureEnabled("pause", relayOrigin).pipe(Effect.provideContext(memoryContext)))
        )
          return yield* new OrchestratorMcpFailure({
            code: "feature_unavailable",
            message: "Pause is off in this workspace.",
          });
        const service = yield* makePause(relays.workspaceRelay).pipe(
          Effect.provideContext(memoryContext),
          Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
          Effect.provideService(BanneretEnrolment, enrolment),
        );
        const company = action === "pauseCompany" || action === "resumeCompany";
        const status = yield* service
          .change(
            company
              ? { kind: "company", relayOrigin, paused: action === "pauseCompany" }
              : { kind: action, relayOrigin },
          )
          .pipe(Effect.mapError(reason));
        return {
          paused: company ? (status.company?.paused ?? action === "pauseCompany") : status.paused,
        };
      }),
    ),
    banneret_kb_search: McpToolAccess.readsAsCaller(({ query }) =>
      Effect.gen(function* () {
        const { access } = yield* accessForCaller("search");
        const folders = yield* access.open((s) => s.folders());
        if (!folders.length) return yield* unavailable();
        const hits = yield* Effect.tryPromise({
          try: () => searchKnowledge(folders, query),
          catch: () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Could not read the configured knowledge folders.",
            }),
        });
        return {
          data:
            knowledgeLabel +
            "\n" +
            (yield* encodeMemory(hits).pipe(Effect.mapError(() => unavailable()))),
        };
      }),
    ),
    banneret_memory_read: McpToolAccess.readsAsCaller(({ key }) =>
      memoryModel((access, scope) =>
        Effect.gen(function* () {
          const note = yield* inNoteLayer(access, key, (store) => requireNote(store, key, scope));
          if (!note.file || !["confirmed", "trusted", "pinned"].includes(String(note.trust)))
            return note;
          if (!access.root) return yield* unavailable();
          const scan = yield* access.secretScan;
          const platform = yield* HostProcess.Platform;
          const file = yield* Effect.tryPromise({
            try: () => readPointer(access.root!, note.file!, scan, platform),
            catch: () => unavailable(),
          });
          const current = yield* inNoteLayer(access, key, (store) =>
            requireNote(store, key, scope),
          );
          if (
            current.file !== note.file ||
            !["confirmed", "trusted", "pinned"].includes(String(current.trust))
          )
            return yield* unavailable();
          return Object.assign({}, current, file);
        }),
      ),
    ),
    banneret_memory_search: McpToolAccess.readsAsCaller(({ query }) =>
      memoryModel((access, scope) => searchLayers(access, query, scope)),
    ),
    banneret_memory_use: McpToolAccess.actsAsCaller(({ key }) =>
      memory(key, (s, scope) => {
        requireNote(s, key, scope);
        s.use(key, scope.thread!);
        return requireNote(s, key, scope);
      }),
    ),
    banneret_memory_propose: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread } = yield* accessForCaller();
        const origin = yield* proposalOrigin(thread);
        const caller = yield* McpInvocationContext.McpInvocationContext;
        // The agent names one ticked box; the Hub refuses any other and says why.
        const { box, raisedAgain, ...note } = input;
        if (!raisedAgain)
          return yield* memoryModel((access) =>
            Effect.gen(function* () {
              const target = yield* proposalBox(access.boxes, box);
              if (target === "personal" && note.file)
                return yield* invalid(
                  "A Personal note applies in every workspace, so it cannot point to a project file.",
                );
              // Anyone but an orchestrator sends a candidate to the orchestrator above, not the person.
              const route = yield* funnelRoute(thread, caller.environmentId).pipe(
                Effect.provideContext(memoryContext),
              );
              const sent = yield* funnelPropose(
                access.raw,
                route,
                { ...note, scope: target },
                origin.turn,
              );
              if (sent.status === "none") return yield* invalid(noOrchestrator);
              return sent.status === "sent"
                ? { key: sent.key, sentTo: sent.to }
                : { key: sent.key };
            }),
          );
        const records = yield* (yield* ThreadManagementService)
          .getThreadRecords(thread, ["messages"], { messageRoles: ["user"] })
          .pipe(Effect.mapError(() => unavailable()));
        const evidence = records.messages.filter(personalMessage).flatMap((message) =>
          sentences(message.text)
            .filter((sentence) => sameRule(sentence, input.source))
            .map((sentence) => ({
              thread,
              origin,
              id: message.id,
              sentence,
              at: DateTime.toEpochMillis(message.createdAt),
            })),
        );
        if (!evidence.some((row) => row.sentence === input.source))
          return yield* invalid("Quote the exact instruction sentence from your person's message.");
        return yield* memoryModel((access) =>
          Effect.gen(function* () {
            const target = yield* proposalBox(access.boxes, box);
            return yield* proposeInBox(access, target, (store) =>
              evidence.map((row) => store.correction(row, input.key, target)),
            );
          }),
        );
      }),
    ),
    banneret_memory_triage: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread } = yield* accessForCaller();
        const { title } = yield* proposalOrigin(thread);
        const shell = yield* (yield* ThreadManagementService)
          .getThreadShell(thread)
          .pipe(Effect.mapError(() => unavailable()));
        if (!shell) return yield* unavailable();
        return yield* memoryModel((access) =>
          // Held candidates belong to the role, so a reassigned orchestrator inherits them.
          triage(
            access.raw,
            access,
            { thread, title, holder: roleKey(access.main, shell.projectId) },
            input,
          ),
        );
      }),
    ),
    banneret_memory_flag: McpToolAccess.actsAsCaller(({ key, reason }) =>
      memory(key, (s, scope) => {
        requireNote(s, key, scope);
        s.flag(key, reason, scope.thread);
        return requireNote(s, key, scope);
      }),
    ),
    banneret_chat_read: McpToolAccess.readsAsCaller(({ conversation, thread, after, limit }) =>
      Effect.gen(function* () {
        if (!!conversation === !!thread)
          return yield* invalid("Choose one conversation or one thread.");
        return yield* (yield* chat).read(
          thread ? `threads/${thread}` : `conversations/${conversation!}/messages`,
          { limit: String(limit ?? 50), ...(after ? { cursor: after } : {}) },
        );
      }),
    ),
    banneret_chat_search: McpToolAccess.readsAsCaller(({ query, limit }) =>
      Effect.gen(function* () {
        // All words must match, so cutting words would change what is found. The agent chooses.
        if (!chatSearchFits(query))
          return yield* invalid(CHAT_SEARCH_TOO_LONG + " Nothing was sent.");
        return yield* (yield* chat).read("search", { q: query, limit: String(limit ?? 50) });
      }),
    ),
    banneret_chat_handles: McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        return yield* (yield* chat).askable;
      }),
    ),
    banneret_chat_post: McpToolAccess.actsAsCaller(({ conversation, text, key, card, task }) =>
      Effect.gen(function* () {
        const result = yield* (yield* chat).write("POST", "messages", {
          conversationId: conversation,
          text,
          key,
          card,
          taskRef: task,
        });
        return { messageId: result.id };
      }),
    ),
    banneret_chat_reply: McpToolAccess.actsAsCaller(({ thread, text, key, card }) =>
      Effect.gen(function* () {
        const client = yield* getChat(true, { thread, text, key, card });
        const root = yield* client.root(thread);
        const result = yield* client.write("POST", "messages", {
          conversationId: root.conversationId,
          threadRootId: thread,
          text,
          key,
          card,
        });
        return { messageId: result.id };
      }),
    ),
    banneret_chat_progress: McpToolAccess.actsAsCaller(({ thread, conversation, ...progress }) =>
      Effect.gen(function* () {
        if (!!conversation === !!thread) return yield* invalid("Choose one thread or DM.");
        const client = yield* chat;
        const { relay } = yield* requireRelay;
        yield* client.checkSecrets({ text: progress.text, steps: progress.steps });
        const messageId = yield* writeProgress(
          relay.relayOrigin + " " + client.asHandle,
          (thread ?? conversation)!,
          progress,
          (target, update) => client.write("PUT", "messages/" + target + "/progress", update),
        );
        return { messageId };
      }),
    ),
    banneret_agent_ask: McpToolAccess.actsAsCaller(({ to, toPerson, thread, ...ask }) =>
      Effect.gen(function* () {
        if ((to === undefined) === (toPerson === undefined))
          return yield* invalid(
            "Give exactly one of to (an agent's handle) or toPerson (a login).",
          );
        const client = yield* getChat(false, { to, toPerson, thread, ...ask });
        if (
          toPerson !== undefined &&
          (ask.pr ||
            !(yield* feedState((yield* requireRelay).relay))?.chatFlags?.includes(
              AGENT_ASK_ROUTING_FLAG,
            ))
        )
          return yield* new OrchestratorMcpFailure({
            code: "feature_unavailable",
            message: ask.pr
              ? "A review is asked of a named agent: use to."
              : "This company's relay cannot route a question to a person. Name an agent with to.",
          });
        if (
          ask.pr &&
          !(yield* featureEnabled("reviewRequests", (yield* requireRelay).relay.relayOrigin))
        )
          return yield* new OrchestratorMcpFailure({
            code: "feature_unavailable",
            message: "Review requests are off in this workspace.",
          });
        yield* client.ensure;
        const threads = yield* ThreadManagementService;
        const run = yield* activeRun(threads, (yield* requireRelay).thread.threadId).pipe(
          Effect.mapError(() => invalid("Cannot identify the asking turn.")),
        );
        const parentAskId = run && answeringAsk(run.userMessageId);
        if (run?.userMessageId.startsWith("chat-dm:")) {
          const message = (yield* threads
            .getMessagesById(run.threadId, [run.userMessageId])
            .pipe(Effect.mapError(() => invalid("Cannot identify the original DM.")))).get(
            run.userMessageId,
          );
          yield* client.checkDmHome(
            thread,
            message?.createdBy === "user"
              ? message.text.split("\n---\n").slice(1).join("\n---\n")
              : "",
          );
        }
        const offered = yield* relays.offered((yield* requireRelay).thread.threadId);
        const target =
          to === undefined
            ? undefined
            : yield* client.resolveHandle(
                to,
                offered.has("banneret_chat_handles") ? "banneret_chat_handles" : undefined,
              );
        const receipt =
          run &&
          (yield* runReceipt(threads, run, client.asHandle).pipe(
            Effect.mapError(() => invalid("Cannot read this turn's usage.")),
          ));
        const result = yield* client.write(
          "POST",
          "asks",
          {
            ...ask,
            kind: ask.pr ? "review" : "question",
            to: target
              ? { kind: "agent", handle: target.id }
              : { kind: "routed", person: toPerson! },
            threadRootId: thread,
            parentAskId,
            receipt,
          },
          client.asHandle,
          target
            ? {
                ownerLogin: target.owner.login,
                noHome: client.missingStep(thread, {
                  handle: target.owner.login + "/" + (target.shortName ?? target.claimName),
                  ownerLogin: target.owner.login,
                }),
              }
            : {
                // Their own agents are theirs to name: the refusal says only who must reply.
                ownerLogin: toPerson!,
                noHome: Effect.succeed(
                  `${toPerson!} must be a member who may reply in this thread's channel, and the thread id must be its first message.`,
                ),
              },
        );
        return { askId: result.id };
      }),
    ),
    banneret_agent_answer: McpToolAccess.actsAsCaller(({ text, choice, verdict, findings }) =>
      Effect.gen(function* () {
        const threads = yield* ThreadManagementService;
        const run = yield* activeRun(threads, (yield* requireRelay).thread.threadId).pipe(
          Effect.mapError(() => invalid("Cannot identify the answering turn.")),
        );
        const askId = run && answeringAsk(run.userMessageId);
        if (!run || !askId)
          return yield* invalid("Only the turn answering this question can post an answer.");
        const { relay } = yield* requireRelay;
        const reviewing = run.threadId === reviewThreadId(relay.relayOrigin, askId);
        const requireReviewFeatures = Effect.gen(function* () {
          if (
            !(yield* featureEnabled("reviewRequests", relay.relayOrigin)) ||
            !(yield* featureEnabled("providerIntegrations", relay.relayOrigin))
          )
            return yield* invalid(
              "feature_unavailable: Review requests or Provider integrations are off.",
            );
        });
        if (reviewing) yield* requireReviewFeatures;
        let reviewCaps: { maxTokens: number; maxSeconds: number } | undefined;
        if (reviewing) {
          if (Option.isNone(pauseDatabase)) return yield* invalid("Cannot verify the review run.");
          const bound = yield* pauseDatabase.value<{
            maxTokens: number;
            maxSeconds: number;
          }>`SELECT maxTokens,maxSeconds FROM banneret_answer_runs WHERE origin=${relay.relayOrigin} AND ask=${askId} AND thread=${run.threadId} AND run=${run.id}`.pipe(
            Effect.mapError(() => invalid("Cannot verify the review run.")),
          );
          reviewCaps = bound[0];
          if (!reviewCaps) return yield* invalid("This run is not assigned to that review.");
        }
        const client = yield* getChat(!reviewing);
        const review = reviewing ? yield* client.review(askId) : undefined;
        if (review && (!review.pr || review.to.kind !== "agent" || !verdict))
          return yield* invalid("Return findings, unchecked work and a review verdict.");
        const handle = review?.to.kind === "agent" ? review.to.handle : client.asHandle;
        const receipt = yield* runReceipt(threads, run, handle).pipe(
          Effect.mapError(() => invalid("Cannot read this turn's usage.")),
        );
        if (review) yield* requireReviewFeatures;
        const reviewed = review?.pr;
        const headMoved =
          reviewed &&
          reviewed.headSha !==
            (yield* reviewSource(yield* Trackers, reviewed).pipe(
              Effect.mapError(() => invalid("Cannot verify the pull request head.")),
              Effect.flatMap((source) =>
                Effect.tryPromise({
                  try: () => currentReviewHead(source),
                  catch: () => invalid("Cannot verify the pull request head."),
                }),
              ),
            ));
        const reason = headMoved
          ? "head_moved"
          : capReached(receipt, reviewCaps ?? (yield* client.policy));
        if (review) yield* requireReviewFeatures;
        const masked = reason ? undefined : yield* client.maskAnswer(text, choice);
        const answer = !masked
          ? { none: true, reason, receipt }
          : {
              text: masked.text,
              choice: masked.choice,
              ...(review && {
                verdict,
                headSha: review.pr?.headSha,
                ...(findings && { findings }),
              }),
              receipt,
            };
        const result = yield* client.write("POST", "asks/" + askId + "/answer", answer, handle);
        if (reason)
          return yield* invalid(
            headMoved
              ? "The head moved. Request another review."
              : "The answer reached its usage limit.",
          );
        return { askId: result.id, ...(masked?.notice && { notice: masked.notice }) };
      }),
    ),
    banneret_handoff_offer: McpToolAccess.actsAsCaller((offer) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        const ref = yield* leaseRef(relay, offer.taskId);
        if (!(yield* leases.check(ref)).actions.release)
          return yield* invalid("You must hold this task to offer it.");
        yield* handoffNote(offer.note);
        if (Option.isNone(projects)) return yield* invalid("Open the task repository first.");
        const roots = yield* projects.value
          .listShells()
          .pipe(Effect.mapError(() => invalid("Cannot read projects.")));
        yield* verifyPushedWork(roots, ref, offer.branch, offer.headSha);
        // A task can have no thread, when no channel may show its title. The offer goes without one.
        if (!offer.threadRootId && (yield* feedState(relay))?.chatFlags?.includes("task_links"))
          yield* feed.chat(relay.relayOrigin, { kind: "discuss", id: offer.taskId });
        const r = yield* (yield* chat).write("POST", "handoffs", offer);
        return { handoffId: r.id };
      }),
    ),
    banneret_chat_ask: McpToolAccess.actsAsCaller(({ thread, task, ...ask }) =>
      Effect.gen(function* () {
        const client = yield* getChat(true, { thread, ...ask });
        const result = yield* client.write("POST", "asks", {
          ...ask,
          to: { kind: "person", person: ask.to },
          threadRootId: thread,
          taskRef: task,
        });
        return { askId: result.id };
      }),
    ),
    banneret_chat_inbox: McpToolAccess.actsAsCaller(() =>
      Effect.gen(function* () {
        const client = yield* chat;
        const { thread, relay } = yield* requireRelay;
        const device = yield* enrolment.relay(relay.relayOrigin);
        if (!device || Option.isNone(pauseDatabase))
          return yield* invalid("Cannot track questions from the inbox here.");
        const threads = yield* ThreadManagementService;
        const failed = () => invalid("Cannot start the answer turn for an inbox question.");
        const shell = yield* threads.getThreadShell(thread.threadId).pipe(Effect.mapError(failed));
        if (!shell) return yield* failed();
        const services = {
          threads,
          providers: Option.isNone(providers) ? [] : yield* providers.value.getProviders,
          answers: yield* makeAnswerRuns.pipe(
            Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
          ),
          laneBriefs: yield* makeLaneBriefs.pipe(
            Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
          ),
          agentLane: feed.agentLane,
        };
        const pause = yield* makePauseStore.pipe(
          Effect.provideService(SqlClient.SqlClient, pauseDatabase.value),
          Effect.provideService(BanneretEnrolment, enrolment),
        );
        return yield* pause.withInboxAdmission(
          device,
          (paused) =>
            Effect.gen(function* () {
              const inbox = yield* client.consumeInbox;
              const answerTurns = yield* answerInboxAsks(
                services,
                device,
                shell,
                inbox.items,
                paused,
              );
              const items = [];
              const deliveries = inbox.items.filter((item) => item.reason !== "ask");
              const laneEnabled =
                deliveries.some((item) => item.message.lane === "agents") &&
                (yield* services.agentLane(relay.relayOrigin));
              for (const delivery of deliveries) {
                if (delivery.message.lane !== "agents") {
                  items.push(delivery);
                  continue;
                }
                if (!laneEnabled || delivery.handleId !== client.asHandle) continue;
                const brief = yield* services.laneBriefs.get(
                  relay.relayOrigin,
                  delivery.message.conversationId,
                  client.asHandle,
                );
                items.push({
                  id: delivery.id,
                  reason: delivery.reason,
                  lane: "agents" as const,
                  text: laneDeliveryText(delivery, brief, laneNonce()),
                });
              }
              return { ...inbox, items, answerTurns };
            }).pipe(Effect.uninterruptible),
          () => invalid("Could not verify pause state. Try the agent inbox again."),
        );
      }),
    ),
    [OUTSIDE_READ_TOOL]: McpToolAccess.readsAsCaller(({ operation }) =>
      callerThreadId.pipe(
        Effect.flatMap((id) => callOutsideTool(id, operation)),
        Effect.mapError(poolFailure),
        Effect.provideService(BanneretEnrolment, enrolment),
        Effect.provideService(ThreadManagementService, threads),
        Effect.provideService(OutsideServerConfig, outsideConfig),
      ),
    ),
    [OUTSIDE_WRITE_TOOL]: McpToolAccess.actsAsCaller(({ operation }) =>
      callerThreadId.pipe(
        Effect.flatMap((id) => callOutsideTool(id, operation)),
        Effect.mapError(poolFailure),
        Effect.provideService(BanneretEnrolment, enrolment),
        Effect.provideService(ThreadManagementService, threads),
        Effect.provideService(OutsideServerConfig, outsideConfig),
      ),
    ),
    banneret_pool_status: McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        return yield* poolResources({
          relayOrigin: relay.relayOrigin,
        }).pipe(Effect.provideService(BanneretEnrolment, enrolment), Effect.mapError(poolFailure));
      }),
    ),
    banneret_sandbox_status: McpToolAccess.readsAsCaller(({ id }) => sandbox({ kind: "read", id })),
    banneret_sandbox_request: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread, relay } = yield* requireRelay;
        const receipt = yield* sandbox({ kind: "launch", ...input });
        if (input.taskId)
          yield* follow({
            relayOrigin: relay.relayOrigin,
            login: relay.me.login,
            threadId: thread.threadId,
            taskId: input.taskId,
            id: receipt.id,
          }).pipe(
            Effect.provideContext(watchContext),
            Effect.tapError(() => sandbox({ kind: "cancel", id: receipt.id })),
            Effect.mapError(poolFailure),
          );
        return receipt;
      }),
    ),
    banneret_sandbox_cancel: McpToolAccess.actsAsCaller(({ id }) =>
      Effect.gen(function* () {
        const booking = yield* sandbox({ kind: "read", id });
        if (booking.taskId && booking.state === "running") {
          const { relay } = yield* requireRelay;
          const current = yield* leases.check(yield* leaseRef(relay, booking.taskId));
          if (current.sandboxAgent === "sandbox-" + relayHash(id))
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Release this sandbox claim with a hand-off note before cancelling.",
            });
        }
        return yield* sandbox({ kind: "cancel", id });
      }),
    ),
    banneret_board: McpToolAccess.readsAsCaller(({ board: boardId, column, mine, repo, limit }) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        const board = (yield* feedState(relay))?.board ?? null;
        if (board === null) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `${relay.company}'s relay does not offer a board.`,
          });
        }
        const entries = board.value?.boards ?? [];
        const picked =
          boardId === undefined ? entries : entries.filter((entry) => entry.id === boardId);
        if (boardId !== undefined && picked.length === 0) {
          const known = entries.map((entry) => entry.id).join(", ");
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `${relay.company} has no board ${boardId}. Boards: ${known === "" ? "none yet" : known}.`,
          });
        }
        const me = relay.me.login;
        // A task id is relay-wide: a task two boards show is listed once, on its first board.
        const seen = new Set<string>();
        const onBoards = picked.flatMap((entry) =>
          (entry.board?.cards ?? []).flatMap((card) => {
            if (seen.has(card.task.id)) return [];
            seen.add(card.task.id);
            return [{ boardId: entry.id, card }];
          }),
        );
        const cards = onBoards.filter(
          ({ card }) =>
            (column === undefined || same(card.column, column)) &&
            (repo === undefined || same(card.task.ref.scope, repo)) &&
            (mine !== true ||
              (card.lease !== undefined && same(card.lease.holder.login, me)) ||
              card.assignees.some((person) => same(person.login, me))),
        );
        return {
          ...companyOf(relay),
          fetchedAt: board.fetchedAt,
          ...problemOf(board),
          leases: board.leases,
          boards: entries.map((entry) => ({
            id: entry.id,
            title: entry.title,
            mode: entry.mode,
            counts: entry.counts,
          })),
          total: cards.length,
          cards: cards
            .slice(0, limit ?? DEFAULT_BOARD_LIMIT)
            .map(({ boardId: id, card }) => ({ board: id, ...cardView(card) })),
        };
      }),
    ),
    banneret_needs: McpToolAccess.readsAsCaller(({ cursor }) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        const read = yield* feed.needs(relay.relayOrigin, cursor);
        return {
          ...companyOf(relay),
          fetchedAt: read.fetchedAt,
          ...problemOf(read),
          items: (read.value?.items ?? []).map(needView),
          nextCursor: read.value?.nextCursor ?? null,
        };
      }),
    ),
    banneret_task: McpToolAccess.readsAsCaller(({ taskId }) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        const read = yield* feed.task(relay.relayOrigin, taskId);
        if (read.value === null) {
          return yield* new OrchestratorMcpFailure({
            code: "task_not_found",
            message:
              read.notFound === true
                ? `${relay.company}'s relay has no task ${taskId}.`
                : (read.problem?.message ?? `${relay.company}'s relay did not answer.`),
          });
        }
        const task = read.value;
        return {
          ...companyOf(relay),
          fetchedAt: read.fetchedAt,
          ...problemOf(read),
          task: {
            ...cardView(task),
            ...(task.preview === undefined ? {} : { preview: task.preview }),
            ...(task.checked === undefined || !task.checked.valid
              ? {}
              : { checkedBy: task.checked.by.login }),
          },
        };
      }),
    ),
    banneret_team: McpToolAccess.readsAsCaller(({ person }) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        if (!(yield* featureEnabled("teamOffice", relay.relayOrigin)))
          return yield* new OrchestratorMcpFailure({
            code: "feature_unavailable",
            message: "Team office is off in this workspace.",
          });
        const state = yield* feedState(relay);
        const team = state?.team ?? null;
        if (team === null) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `${relay.company}'s relay does not offer a team view.`,
          });
        }
        // Titles and leases come from the boards and the map the Hub already holds.
        const cards = allBoardCards(state?.board?.value);
        const titles = new Map<string, string>(
          cards.map((card) => [card.task.id, card.task.title]),
        );
        for (const item of state?.map?.value?.items ?? []) {
          if (item.task !== undefined && !titles.has(item.task.id)) {
            titles.set(item.task.id, item.task.title);
          }
        }
        const people = (team.value?.people ?? []).filter(
          (entry) => person === undefined || same(entry.login, person),
        );
        const sessions = new Map<string, (typeof people)[number]["sessions"][number][]>();
        if (team.value?.office && people.length) {
          const wanted = new Set(people.map((p) => p.id));
          const keys = [null, ...team.value.office.summary.rooms.map((r) => r.board)];
          for (const board of keys) {
            let cursor: string | undefined;
            const seen = new Set<string>();
            do {
              const page = yield* feed
                .room(relay.relayOrigin, board, cursor)
                .pipe(
                  Effect.mapError(
                    ({ code, message }) => new OrchestratorMcpFailure({ code, message }),
                  ),
                );
              if (!page || (page.nextCursor && seen.has(page.nextCursor)))
                return yield* new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: "Could not read Team sessions.",
                });
              for (const session of page.sessions) {
                if (!wanted.has(session.personId)) continue;
                const rows = sessions.get(session.personId) ?? [];
                rows.push(session);
                sessions.set(session.personId, rows);
              }
              cursor = page.nextCursor ?? undefined;
              if (cursor) seen.add(cursor);
            } while (cursor);
          }
        }
        return {
          ...companyOf(relay),
          fetchedAt: team.fetchedAt,
          ...problemOf(team),
          people: people.map((entry) => {
            const labels = new Map(entry.machines.map((machine) => [machine.id, machine.label]));
            return {
              login: entry.login,
              role: entry.role.name,
              machines: entry.machines.map((machine) => ({
                label: machine.label,
                online: machine.connected,
              })),
              leases: cards.flatMap((card) =>
                card.lease !== undefined && same(card.lease.holder.login, entry.login)
                  ? [{ taskId: card.task.id, title: card.task.title, state: card.lease.state }]
                  : [],
              ),
              sessions: (sessions.get(entry.id) ?? entry.sessions).map((session) => {
                const title = session.taskId === undefined ? undefined : titles.get(session.taskId);
                return {
                  id: session.id,
                  ...(session.parentId === undefined ? {} : { parentId: session.parentId }),
                  machine: session.machineId
                    ? (labels.get(session.machineId) ?? session.machineId)
                    : "private",
                  provider: session.provider,
                  state: session.state,
                  ...(session.waiting === undefined ? {} : { waiting: session.waiting }),
                  ...(session.taskId === undefined ? {} : { taskId: session.taskId }),
                  ...(title === undefined ? {} : { taskTitle: title }),
                  since: session.since,
                };
              }),
            };
          }),
        };
      }),
    ),
    banneret_lease_check: McpToolAccess.readsAsCaller(({ taskId }) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        const status = yield* checkTask(yield* leaseRef(relay, taskId)).pipe(
          Effect.provideContext(threadContext),
        );
        // Releasing someone else's claim is a person's button, so an agent is not offered it.
        const { delegatedRelease: _, ...actions } = status.actions;
        return { ...status, actions };
      }),
    ),
    banneret_lease_take: McpToolAccess.actsAsCaller(({ taskId, sandboxId, retryProjectStatus }) =>
      withThreadLeaseLock(
        Effect.gen(function* () {
          const { thread, relay } = yield* requireRelay;
          const { relayOrigin, sourceTask, ...ref } = yield* leaseRef(relay, taskId);
          const binding = isOutsideThread(thread.threadId)
            ? yield* readOutsideBinding(outsideConfig.stateDir, thread.threadId).pipe(
                Effect.mapError(poolFailure),
              )
            : undefined;
          if (binding && binding.relayOrigin !== relayOrigin) return yield* notInCompany;
          const booking = binding?.bookingId ?? sandboxId;
          const authorizeClaim = Effect.provideService(OutsideClaimAuthority, binding);

          if (retryProjectStatus) {
            const status = yield* checkTask({ ...ref, relayOrigin }).pipe(
              Effect.provideContext(threadContext),
            );
            const pending = status.pendingProjectStatus;
            if (!pending)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "There is no current project status update to retry for this task.",
              });
            return yield* takeTask(
              {
                ...ref,
                relayOrigin,
                projectBoard: pending.projectBoard,
                retryProjectStatus: pending.change,
              },
              thread.threadId,
              false,
              booking,
            ).pipe(authorizeClaim, Effect.provideContext(threadContext));
          }
          if (sourceTask && booking !== undefined)
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Sandbox claims are unavailable for this task.",
            });
          if (
            !sourceTask &&
            !booking &&
            (yield* hasHandoff(relay.relayOrigin, relay.me.login, taskId).pipe(
              Effect.provideContext(watchContext),
              Effect.mapError(poolFailure),
            ))
          ) {
            const { workflow } = yield* readSandboxPolicy(yield* enrolment.relay(relayOrigin));
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: workflow.pool
                ? SANDBOX_CLAIM_REQUIRED
                : "This task has a sandbox booking. Claim it on the running sandbox Hub with its sandboxId.",
            });
          }
          const input = { ...ref, relayOrigin, agent: yield* agentFor(thread) };
          const result = yield* trackThreadTake(
            input,
            thread.threadId,
            takeTask(input, thread.threadId, false, booking).pipe(authorizeClaim),
          ).pipe(
            Effect.provideContext(threadContext),
            Effect.mapError((error) =>
              booking !== undefined && error.message === SANDBOX_CLAIM_REQUIRED
                ? new OrchestratorMcpFailure({ code: "capability_denied", message: error.message })
                : isTaskLeaseError(error)
                  ? error
                  : reason(error),
            ),
          );
          if (result.outcome === "taken") {
            if (sourceTask)
              yield* updateTaskLink(
                thread.threadId,
                { task: sourceTask },
                "claimed",
                threadIssues,
                threads,
              ).pipe(Effect.ignoreCause);
            else yield* linkThread(thread.threadId, { ...ref, projectId: relay.projectId });
          }
          return result;
        }),
      ),
    ),
    banneret_lease_release: McpToolAccess.actsAsCaller(
      ({ taskId, sandboxId, reason, reasonText, note, freeToContinue, followUps }) =>
        Effect.gen(function* () {
          const { thread, relay } = yield* requireRelay;
          const { sourceTask, ...ref } = yield* leaseRef(relay, taskId);
          // The company's list says which reasons start free to continue, as in the release dialog.
          const listed = offeredReleaseReasons((yield* feedState(relay))?.releaseReasons);
          const effectiveFreeToContinue =
            freeToContinue ??
            listed.find((entry) => entry.id === reason)?.freeToContinueDefault ??
            false;
          // A sandbox is thrown away, so its claim never ends without a note. Any reason will do.
          if (sandboxId !== undefined && !note?.trim())
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Save the hand-off note before releasing a sandbox claim.",
            });
          const released = yield* releaseTask(
            {
              ...ref,
              reason,
              reasonText,
              note,
              freeToContinue: effectiveFreeToContinue,
              followUps,
            },
            sandboxId ? "sandbox-" + relayHash(sandboxId) : undefined,
            thread.threadId,
          ).pipe(Effect.provideContext(threadContext));
          if (released.outcome === "released") {
            if (sourceTask)
              yield* updateTaskLink(
                thread.threadId,
                { task: sourceTask },
                "released",
                threadIssues,
                threads,
              ).pipe(Effect.ignoreCause);
            yield* Effect.gen(function* () {
              const { access, thread } = yield* accessForCaller();
              const origin = yield* proposalOrigin(thread);
              yield* access.open((store) => store.nudge(thread, undefined, origin));
            }).pipe(Effect.ignoreCause);
          }
          return released;
        }),
    ),
    banneret_lease_withdraw: McpToolAccess.actsAsCaller(({ taskId }) =>
      Effect.gen(function* () {
        const { relay } = yield* requireRelay;
        return yield* withdrawTask(yield* leaseRef(relay, taskId)).pipe(
          Effect.provideContext(threadContext),
        );
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof AgentToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(AgentToolkit, make);
