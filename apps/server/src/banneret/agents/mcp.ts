import { CallOverrides } from "../callOverrides.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { isRecipeSetupThread } from "../chat/recipeSetupPrivacy.ts";
import { personaToolVisible } from "../personas/toolAccess.ts";
import { isPersonaSession } from "../personas/narrowing.ts";
import { personaChatOffers } from "../personas/turnGate.ts";
import { outsideToolVisible } from "../sandbox/OutsideMcp.ts";
import { requireOutsidePersonTurn } from "../sandbox/OutsideTurn.ts";
import {
  isOutsideThread,
  outsideChatEnabled,
  OUTSIDE_READ_TOOL,
  OUTSIDE_WRITE_TOOL,
} from "../sandbox/OutsideThread.ts";
import {
  linkedOrganizationRegistration,
  linkedOrganizationToolName,
} from "./linkedOrganization.ts";
import { memorySettingChanges } from "../plugins/threadSettings.ts";
import { agentMemoryBoxes, readsNotes } from "../memory/agentAccess.ts";
import { usesOwnerAnswerPolicy } from "../chat/turnPolicy.ts";
import * as Stream from "effect/Stream";
import { activeRun, answeringAsk } from "../chat/AnswerTurn.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { approvalLifecycle, holdWrite, sensitiveMcpDispatch } from "../plugins/approvals.ts";
import { knownDispatch } from "../sensitiveActions.ts";
import { advertiseMemoryOption, memoryOptionLifecycle } from "../memory/creationOption.ts";
import { PreviewAgentActivity } from "../../preview/PreviewAgentActivity.ts";
import { levelFor, toolkitSource, parkedMessage, allows, denied } from "../plugins/levels.ts";
import {
  Features,
  featureEnabled,
  toolFeatures,
  toolsFeatureEnabled,
  unavailableMessage,
} from "../Features.ts";
import { pauseRelayOrigin } from "./pause.ts";
import { defaults, skillCatalog } from "../skills/catalog.ts";
import * as Schema from "effect/Schema";
import { BANNERET_CHAT_TOOLS, type ThreadId } from "@t3tools/contracts";
import { knowledgeRevision } from "../memory/KbIndex.ts";
import { memoryEnabled, soloSkillsEnabled } from "../memory/settings.ts";
import { hubServes, memoryAccess, offersSkillProposals } from "../memory/access.ts";
import * as SandboxHandoff from "./SandboxHandoff.ts";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer, Tool } from "effect/ai";

import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { oncePerToolList } from "./mcpDiscovery.ts";
import * as AgentRelays from "./AgentRelays.ts";
import * as AgentHandlers from "./handlers.ts";
import * as TurnEndMoves from "./turnEndMoves.ts";
import { renamedServersOf } from "../sources/ownCopies.ts";
import { JOIN_URI, type JoinAgent, joinText, skillRules } from "./join.ts";
import { threadChat } from "../chat/AgentChat.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { sandboxHandoffOf, WorkflowDocuments } from "../relay/WorkflowDocument.ts";
import { taskPrompts, taskPromptText } from "./startTask.ts";
import { readSandboxPolicy } from "../lease/SandboxAdmission.ts";
import { AgentToolkit, memoryNames, skillNames } from "./tools.ts";
import {
  isOrchestratorRead,
  isOrchestratorSet,
  orchestratorCallAccess,
  threadToolNames,
} from "./threadTools.ts";

export const advertisingServer = Effect.fn("Banneret.advertisingServer")(function* (
  tools: Readonly<Record<string, Tool.Any>>,
) {
  const server = yield* McpServer.McpServer;
  const overrides = yield* CallOverrides;
  return McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.McpServer.addTool")((options) => {
      if (!Object.hasOwn(tools, options.tool.name)) return server.addTool(options);
      return server.addTool({
        ...options,
        handle: holdWrite({
          ...options,
          // The Hub's overrides go over the call's own services, which would otherwise win.
          handle: (args) => Effect.provideContext(options.handle(args), overrides),
        }),
        tool: new McpSchema.Tool({
          ...options.tool,
          inputSchema: advertiseMemoryOption(options.tool.name, options.tool.inputSchema),
        }),
      });
    }),
  });
});

const invalidParams = Schema.is(McpSchema.InvalidParams);
/** Whether a thread's Banneret tool access lets it call one of the toolkit's tools. */
const levelAllows = (level: Parameters<typeof allows>[0], name: string, tool: Tool.Any) =>
  allows(level, {
    name,
    annotations: {
      readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
      destructiveHint: Context.get(tool.annotations, Tool.Destructive),
    },
  });
const toolkitLevels = Layer.unwrap(
  Effect.gen(function* () {
    const relays = yield* AgentRelays.BanneretAgentRelays;
    const features = yield* Features;
    const threads = yield* OrchestratorV2;
    const activity = yield* PreviewAgentActivity;
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof levelFor>>>();
    const tools = new Map(Object.entries(AgentToolkit.tools));
    const levelForList = oncePerToolList((threadId: ThreadId) =>
      levelFor(threadId, toolkitSource).pipe(Effect.provideContext(services)),
    );
    const runForList = oncePerToolList((threadId: ThreadId) =>
      activeRun(threads, threadId).pipe(Effect.catchCause(() => Effect.undefined)),
    );
    const scopeForList = oncePerToolList(relays.workspaceScope);
    const ownerPolicyForList = oncePerToolList(usesOwnerAnswerPolicy);
    const check = Effect.fn("BanneretAgentMcp.checkAccess")(
      function* ({ method, target }: McpServer.MiddlewareOptions) {
        const tool = tools.get(target);
        if (!tool) return true;
        const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
        const thread = Option.getOrUndefined(scope)?.thread;
        if (!thread) return false;
        if (isRecipeSetupThread(thread.threadId)) {
          // The live caller check on this tool still validates the caller's own run.
          return (
            target === "banneret_recipe_propose" &&
            (method !== "tools/call" || (yield* activity.active(thread.threadId)))
          );
        }
        if (isPersonaSession(thread.threadId) && !personaChatOffers(thread.threadId, target))
          return false;
        const level = yield* levelForList(method, thread.threadId);
        // Discovery still works while a thread is unavailable. Invocations require its live state.
        const run = yield* method === "tools/call"
          ? activeRun(threads, thread.threadId)
          : runForList(method, thread.threadId);
        const answering = !!run && !!answeringAsk(run.userMessageId);
        const answeringThisAsk =
          answering && target === "banneret_agent_answer" && level !== "none";
        const effective =
          answering &&
          level === "read_write" &&
          method !== "tools/call" &&
          !(yield* ownerPolicyForList(method, thread.threadId, run.userMessageId))
            ? "read"
            : level;
        // The recipe approval handler checks the action's level. Passing to the owner is always available.
        const allowed =
          target === "banneret_recipe_approval" ||
          answeringThisAsk ||
          levelAllows(effective, target, tool);
        if (method !== "tools/call") return allowed;
        if (isOutsideThread(thread.threadId))
          yield* requireOutsidePersonTurn(threads, thread.threadId);
        if (!allowed)
          return yield* new McpSchema.InvalidParams({
            message: denied(target, toolkitSource, level),
          });
        if (!(yield* activity.active(thread.threadId)))
          return yield* new McpSchema.InvalidParams({ message: parkedMessage });
        return true;
      },
      Effect.mapError(
        (e) =>
          new McpSchema.InvalidParams({
            message: invalidParams(e) ? e.message : "Cannot check thread tool access.",
          }),
      ),
    );
    const hasDeadline = ({ method, target, payload }: McpServer.MiddlewareOptions) =>
      method === "tools/call" &&
      typeof payload === "object" &&
      payload !== null &&
      "arguments" in payload &&
      (isOrchestratorRead(target, payload.arguments) ||
        isOrchestratorSet(target, payload.arguments));
    const featureAccess = McpServer.visibility(({ method, target }) =>
      Effect.gen(function* () {
        if (toolFeatures(target).length === 0) return true;
        const caller = Option.getOrUndefined(
          yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
        );
        if (!caller?.thread) return false;
        const checked = yield* scopeForList(method, caller.thread.threadId).pipe(
          Effect.flatMap(({ origin, workspaceId }) =>
            toolsFeatureEnabled(target, origin, workspaceId),
          ),
          Effect.provideService(Features, features),
          Effect.exit,
        );
        if (checked._tag === "Failure") {
          if (method === "tools/call" || method === "resources/read")
            return yield* new McpSchema.InvalidParams({
              message: "Cannot check workspace features.",
            });
          return false;
        }
        const available = checked.value;
        if (!available && method === "tools/call")
          return yield* new McpSchema.InvalidParams({ message: unavailableMessage });
        return available;
      }),
    );
    const visibility = McpServer.visibility((options) =>
      hasDeadline(options) ? Effect.succeed(true) : check(options),
    );
    // Run the access check inside the call deadline so even a stalled check returns a tool result.
    const callAccess = McpServer.middleware((effect, options) =>
      hasDeadline(options)
        ? Effect.provideService(effect, orchestratorCallAccess, check(options))
        : effect,
    );
    return offeredOnly.combine(visibility).combine(callAccess).combine(featureAccess).layer;
  }),
);
/** Whether the thread's workspace has the features a tool needs. Fails when its scope is unreadable. */
export const toolFeatureAvailable = Effect.fn("BanneretAgentMcp.toolFeatureAvailable")(function* (
  threadId: ThreadId,
  target: string,
) {
  if (toolFeatures(target).length === 0) return true;
  const { origin, workspaceId } = yield* (yield* AgentRelays.BanneretAgentRelays).workspaceScope(
    threadId,
  );
  return yield* toolsFeatureEnabled(target, origin, workspaceId);
});

/** Whether the Hub offers a thread this tool: capability owners, workspace features and memory serving. */
export const toolOffered = Effect.fn("BanneretAgentMcp.toolOffered")(function* (
  caller: Pick<McpInvocationContext.McpInvocationScope, "environmentId">,
  thread: { readonly threadId: ThreadId },
  target: string,
  method: McpServer.MiddlewareOptions["method"],
) {
  if (target === OUTSIDE_READ_TOOL || target === OUTSIDE_WRITE_TOOL)
    return isOutsideThread(thread.threadId) && (yield* outsideChatEnabled());
  const relays = yield* AgentRelays.BanneretAgentRelays;
  const memoryContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof memoryAccess> | ReturnType<typeof agentMemoryBoxes>>
    >();
  // Moving a thread and orchestrator roles belong to the person's own machine, not to a company relay.
  if (
    target === "banneret_orchestrator" ||
    target === "banneret_open_item" ||
    target === "banneret_recipe_approval" ||
    target === "banneret_project_orchestrator"
  ) {
    if (method === "tools/call") return true;
    const origin = yield* Effect.suspend(() => relays.workspaceRelay(thread.threadId)).pipe(
      Effect.catchCause(() => Effect.undefined),
    );
    return yield* featureEnabled("orchestrators", origin ?? undefined);
  }
  if (target === "banneret_recipe_propose" || isRecipeSetupThread(thread.threadId))
    return target === "banneret_recipe_propose" && isRecipeSetupThread(thread.threadId);
  if (isPersonaSession(thread.threadId) && !personaChatOffers(thread.threadId, target))
    return false;
  if (threadToolNames.includes(target)) return true;
  if (target === "banneret_pause")
    return yield* pauseRelayOrigin(thread.threadId, caller.environmentId).pipe(
      Effect.provideContext(memoryContext),
      Effect.flatMap((origin) =>
        origin === undefined
          ? Effect.succeed(false)
          : method === "tools/call"
            ? Effect.succeed(true)
            : featureEnabled("pause", origin).pipe(Effect.provideContext(memoryContext)),
      ),
    );
  if (target === "banneret_team" && method === "tools/call") {
    const relay = yield* relays.forThread(thread.threadId);
    if (relay && !(yield* featureEnabled("teamOffice", relay.relayOrigin))) return true;
  }
  const serves = (capability: "memory" | "skills" | "search") =>
    hubServes(thread.threadId, caller.environmentId, capability).pipe(
      Effect.provideContext(memoryContext),
    );
  if (target === "banneret_skills_propose") {
    if (
      !(yield* offersSkillProposals(thread.threadId, caller.environmentId).pipe(
        Effect.provideContext(memoryContext),
      )) ||
      !readsNotes(
        (yield* agentMemoryBoxes(thread.threadId, caller.environmentId).pipe(
          Effect.provideContext(memoryContext),
        )).boxes,
      )
    )
      return false;
  }
  if (skillNames.includes(target) || target.startsWith("skill://"))
    return (
      (yield* serves("skills")) &&
      (yield* memoryAccess(thread.threadId, caller.environmentId, "skills").pipe(
        Effect.as(true),
        Effect.provideContext(memoryContext),
      ))
    );
  if (target === "banneret_kb_search")
    return (
      (yield* serves("search")) &&
      (yield* memoryAccess(thread.threadId, caller.environmentId, "search").pipe(
        Effect.flatMap((a) => a.open((s) => s.folders().length > 0, "watcher")),
        Effect.provideContext(memoryContext),
      ))
    );
  // Only an orchestrator triages candidates, whatever boxes it ticks.
  if (target === "banneret_memory_triage")
    return (
      (yield* serves("memory")) &&
      (yield* memoryAccess(thread.threadId, caller.environmentId).pipe(
        Effect.map((access) => access.orchestrator),
        Effect.provideContext(memoryContext),
      ))
    );
  if (memoryNames.includes(target))
    return (
      (yield* serves("memory")) &&
      readsNotes(
        (yield* agentMemoryBoxes(thread.threadId, caller.environmentId).pipe(
          Effect.provideContext(memoryContext),
        )).boxes,
      )
    );
  const offered = yield* relays.offered(thread.threadId);
  if (target === JOIN_URI && offered.size === 0) {
    // A company that owns everything itself still tells its agents who owns what.
    if (yield* relays.elsewhere(thread.threadId)) return true;
    return yield* memoryAccess(thread.threadId, caller.environmentId, "skills").pipe(
      Effect.andThen(serves("skills")),
      Effect.provideContext(memoryContext),
    );
  }
  return taskPrompts.some((p) => p.name === target)
    ? offered.has("banneret_lease_take")
    : target === JOIN_URI
      ? offered.size > 0
      : offered.has(target);
});

/**
 * Visible when the calling thread is offered the tool, or, for the join resource, any tool. A check that
 * failed would fail the whole list request, so every failure reads as hidden.
 */
export const outsideToolVisibility = McpServer.visibility(outsideToolVisible, { global: true });
/** Every tool of the server, not only the Hub's own, is checked for a persona thread. */
export const personaToolVisibility = McpServer.visibility(personaToolVisible, { global: true });

const offeredOnly = McpServer.visibility(
  Effect.gen(function* () {
    const context = yield* Effect.context<
      | AgentRelays.BanneretAgentRelays
      | Effect.Services<ReturnType<typeof memoryAccess> | ReturnType<typeof agentMemoryBoxes>>
    >();
    return ({ target, method }: McpServer.MiddlewareOptions) =>
      Effect.gen(function* () {
        const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
        const caller = Option.getOrUndefined(scope);
        if (target === linkedOrganizationToolName)
          return (
            caller?.thread === undefined &&
            caller?.client?.linked === true &&
            caller.linkedEnvironments === true
          );
        const thread = caller?.thread;
        if (!caller || !thread) return false;
        return yield* toolOffered(caller, thread, target, method).pipe(
          Effect.provideContext(context),
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(false)));
  }),
);

/** The join resource also carries private memory, so a slow or failed chat read only leaves chat out. */
const CHAT_READ_TIMEOUT = "5 seconds";

const joinResource = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = new Map(Object.entries(AgentToolkit.tools));
    const relays = yield* AgentRelays.BanneretAgentRelays;
    const enrolment = yield* BanneretEnrolment;
    const workflowDocuments = yield* WorkflowDocuments;
    const feed = yield* BanneretRelayFeed;
    const providers = yield* Effect.serviceOption(ProviderRegistry);
    const levelContext = yield* Effect.context<Effect.Services<ReturnType<typeof levelFor>>>();
    /** The agent's handle, registered first if needed, and its channels. Never fails. */
    const joinAgent = Effect.fn("BanneretAgentRelays.joinAgent")(function* (
      thread: NonNullable<McpInvocationContext.McpInvocationScope["thread"]>,
      relayOrigin: string,
    ) {
      const client = yield* threadChat({ enrolment, providers, thread, relayOrigin });
      const own = yield* client.identity.pipe(Effect.timeout(CHAT_READ_TIMEOUT));
      const found = yield* client
        .discover(CHAT_READ_TIMEOUT)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Banneret join channels failed", error).pipe(Effect.as(undefined)),
          ),
        );
      return { handle: own.handle, ...found } satisfies JoinAgent;
    });
    const memoryContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof memoryAccess> | ReturnType<typeof skillCatalog>>
      >();
    const skillResource = Effect.fn("BanneretSkills.resource")(function* (name: string) {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (!scope.thread)
        return yield* new McpSchema.InvalidParams({ message: "A Hub thread is required." });
      const { skills } = yield* skillCatalog(scope.thread.threadId, scope.environmentId).pipe(
        Effect.provideContext(memoryContext),
      );
      const skill = skills.get(name);
      if (!skill) return yield* new McpSchema.InvalidParams({ message: "Unknown skill." });
      return skill.text;
    });
    const skillOptions = {
      mimeType: "text/markdown",
      annotations: Context.make(
        McpSchema.EnabledWhen,
        McpInvocationContext.hiddenFromOutsideClients,
      ),
    };
    for (const skill of defaults)
      yield* McpServer.registerResource({
        ...skillOptions,
        name: skill.name,
        uri: `skill://${skill.name}/`,
        content: skillResource(skill.name),
      });
    yield* McpServer.registerResource`skill://${Schema.String}/`({
      ...skillOptions,
      name: "workspace-skill",
      content: (_uri, name) => skillResource(name),
    });
    for (const prompt of taskPrompts)
      yield* McpServer.registerPrompt({
        name: prompt.name,
        description: prompt.description,
        annotations: Context.make(
          McpSchema.EnabledWhen,
          McpInvocationContext.hiddenFromOutsideClients,
        ),
        content: Effect.fn("BanneretTaskPrompts.get")(function* () {
          const { thread } = yield* McpInvocationContext.McpInvocationContext;
          const relay =
            thread &&
            (yield* relays.forThread(thread.threadId).pipe(Effect.orElseSucceed(() => null)));
          const policy = yield* readSandboxPolicy(
            relay ? yield* enrolment.relay(relay.relayOrigin) : undefined,
          ).pipe(Effect.result);
          return policy._tag === "Success"
            ? taskPromptText(
                prompt.text,
                !!policy.success.workflow.pool,
                sandboxHandoffOf(policy.success.workflow).procedure.task,
              )
            : policy.failure.detail;
        }),
      });
    yield* McpServer.registerResource({
      uri: JOIN_URI,
      name: "banneret_join",
      description: "Read at session start for company rules and available skills.",
      mimeType: "text/markdown",
      annotations: Context.make(
        McpSchema.EnabledWhen,
        McpInvocationContext.hiddenFromOutsideClients,
      ),
      content: Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (!scope.thread)
          return yield* new McpSchema.InvalidParams({ message: "A Hub thread is required." });
        const id = scope.thread.threadId;
        if (isRecipeSetupThread(id))
          return "Use banneret_recipe_propose to fill the unsaved recipe form.";
        if (isPersonaSession(id))
          return "This is a personal persona chat. Follow AGENTS.md in your working folder.";
        const offered = yield* relays.offered(id);
        const elsewhere = yield* relays.elsewhere(id);
        const relay = offered.size || elsewhere ? yield* relays.forThread(id) : null;
        const skillsOffered =
          (yield* hubServes(id, scope.environmentId, "skills").pipe(
            Effect.provideContext(memoryContext),
          )) &&
          (yield* memoryAccess(id, scope.environmentId, "skills").pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
            Effect.provideContext(memoryContext),
          ));
        if (!relay && !skillsOffered)
          return yield* new McpSchema.InvalidParams({
            message: "No join resource for this thread.",
          });
        const skillProposals =
          skillsOffered &&
          (yield* hubServes(id, scope.environmentId, "memory").pipe(
            Effect.provideContext(memoryContext),
          ));
        // Unreadable skills keep the page's own rules.
        const procedures =
          relay && skillsOffered
            ? yield* skillCatalog(id, scope.environmentId).pipe(
                Effect.map(({ skills, disabledDefaults }) => {
                  const take = skills.get("take-a-task");
                  return {
                    takeRules:
                      take && take.layer !== "default"
                        ? "replacement"
                        : disabledDefaults.has("take-a-task")
                          ? "withdrawn"
                          : "shipped",
                    authorGuide: skills.has("how-to-write-a-skill"),
                  } as const;
                }),
                Effect.timeout(CHAT_READ_TIMEOUT),
                Effect.catchCause(() => Effect.succeed(null)),
                Effect.provideContext(memoryContext),
              )
            : null;
        const level = yield* levelFor(id, toolkitSource).pipe(
          Effect.provideContext(levelContext),
          Effect.orElseSucceed(() => "none" as const),
        );
        // The page names only what this thread may call, by the rule that refuses a call. An answer turn
        // may return its answer at any access but None.
        const callable = new Set(
          [...offered].filter((name) => {
            const tool = tools.get(name);
            if (name === "banneret_agent_answer") return level !== "none";
            return !tool || levelAllows(level, name, tool);
          }),
        );
        // With no chat tool to call, as at None, nothing is registered or read at the relay.
        const chats =
          relay !== null &&
          !elsewhere?.chat &&
          BANNERET_CHAT_TOOLS.some((tool) => callable.has(tool));
        const agent =
          relay && chats
            ? yield* joinAgent(scope.thread, relay.relayOrigin).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Banneret join handle failed", cause).pipe(
                    Effect.as(undefined),
                  ),
                ),
              )
            : undefined;
        const state =
          relay && !isOutsideThread(id) && level !== "none"
            ? Option.getOrUndefined(yield* Stream.runHead(feed.events(relay.relayOrigin)))
            : undefined;
        const chatOwner = elsewhere?.chat;
        const chatTools =
          state?.live && !state.pluginsStale && chatOwner?.owner === "external"
            ? state.workspacePlugins?.find((entry) => entry.mcp?.sourceId === chatOwner.source)?.mcp
            : undefined;
        return [
          relay &&
            joinText({
              ...(chatTools &&
                chatTools.contractVersion === 1 &&
                chatTools.versionStatus !== "unsupported" && {
                  chatTools: (chatTools.tools ?? []).filter(
                    (name) => !chatTools.missingTools?.includes(name),
                  ),
                }),
              releaseReasons: workflowDocuments.get(relay.relayOrigin)?.releaseReasons,
              sandboxProcedure: sandboxHandoffOf(workflowDocuments.get(relay.relayOrigin))
                .procedure,
              agent,
              company: relay.company,
              login: relay.me.login,
              elsewhere,
              offered: callable,
              skillProposals,
              takeRules: procedures?.takeRules ?? "shipped",
              authorGuide: procedures?.authorGuide ?? false,
              renamed: renamedServersOf(id),
            }),
          !relay && skillsOffered && skillRules(skillProposals),
        ]
          .filter(Boolean)
          .join("\n\n");
      }).pipe(
        Effect.catchTags({
          OrchestratorMcpFailure: (error) =>
            Effect.fail(new McpSchema.InternalError({ message: error.message })),
        }),
      ),
    });
  }),
).pipe(Layer.provide(McpServer.McpServer.layer));

/**
 * Sends list_changed when an offer's inputs move, so a thread that listed before the Hub read the relay's
 * capabilities still gets the tools. One in-memory state, the last inputs, read at layer start. Upstream
 * sends it to every session with a notification stream, not only the ones whose offer changed.
 */
const relistOnOfferChange = (every: Duration.Input) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const relays = yield* AgentRelays.BanneretAgentRelays;
      const server = yield* McpServer.McpServer;
      const features = yield* Features;
      const notify = Effect.andThen(
        relays.forgetOffers,
        server.notifications["notifications/tools/list_changed"]({}),
      );
      yield* features.changes.pipe(
        Stream.drop(1),
        Stream.runForEach(() => notify),
        Effect.forkScoped,
      );
      yield* memorySettingChanges.pipe(
        Stream.runForEach(() => notify),
        Effect.forkScoped,
      );
      let last = yield* relays.offerInputs;
      let lastMemory = yield* memoryEnabled;
      let lastSkills = yield* soloSkillsEnabled;
      let lastKnowledge = knowledgeRevision;
      yield* Effect.sleep(every).pipe(
        Effect.andThen(Effect.all([relays.offerInputs, memoryEnabled, soloSkillsEnabled])),
        Effect.flatMap(([next, enabled, skills]) => {
          if (
            (next === undefined || next === last) &&
            lastKnowledge === knowledgeRevision &&
            enabled === lastMemory &&
            skills === lastSkills
          )
            return Effect.void;
          lastMemory = enabled;
          lastSkills = skills;
          lastKnowledge = knowledgeRevision;
          last = next;
          // Forget kept offers first, so the list this notice prompts reads the new offer.
          return Effect.andThen(
            relays.forgetOffers,
            server.notifications["notifications/tools/list_changed"]({}),
          );
        }),
        // One failed tick must not end the loop.
        Effect.catchCause((cause) => Effect.logWarning("Banneret agent relist failed", cause)),
        Effect.forever,
        Effect.forkScoped,
      );
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer));

/**
 * The toolkit and the join resource, for McpHttpServer's `layer` to register beside upstream's tools. It takes
 * `toolkitRegistration` as an argument so this module never imports McpHttpServer, which imports it.
 * `relistEvery` is how often offers are checked for a change (tests shorten it).
 */
export const layer = (
  register: typeof McpHttpServer.toolkitRegistration,
  options: { readonly relistEvery?: Duration.Input } = {},
) =>
  Layer.mergeAll(
    register(AgentToolkit, AgentHandlers.layer),
    register(linkedOrganizationRegistration.toolkit, linkedOrganizationRegistration.layer),
    approvalLifecycle(McpServer.McpServer),
    memoryOptionLifecycle,
    joinResource,
    SandboxHandoff.lifecycle,
    relistOnOfferChange(options.relistEvery ?? "5 seconds"),
  ).pipe(
    Layer.provide(toolkitLevels),
    Layer.provide(AgentRelays.layer),
    Layer.provide(TurnEndMoves.layer),
  );
export { pluginRoute } from "../plugins/proxy.ts";
export { withSkillResources } from "../skills/resources.ts";

export const sensitiveTools = Layer.suspend(() => sensitiveMcpDispatch(McpServer));

export const classifyMcpRegistrations = <A, E, R>(registrations: Layer.Layer<A, E, R>) =>
  registrations.pipe(
    Layer.provideMerge(McpServer.McpServer.layer),
    Layer.tap((context) =>
      Effect.sync(() => {
        const { tools } = Context.get(context, McpServer.McpServer);
        const missing = tools
          .map(({ tool }) => tool.name)
          .filter((name) => !knownDispatch("mcp", name));
        if (missing.length)
          throw new Error(`Missing MCP dispatch classifications: ${missing.join(", ")}`);
      }),
    ),
  );
