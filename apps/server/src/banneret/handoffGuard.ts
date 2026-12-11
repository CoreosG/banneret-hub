import { resolveWorkspacePolicy, toolAsksFirst } from "./workspacePolicy.ts";
// Banneret Hub: a thread moving to a linked machine keeps its workspace and its task. The sender
// refuses while the thread holds a task lease or when the destination project belongs to another
// workspace; the machine it lands on checks again on its own, without trusting the sender.
import {
  OrchestratorMcpFailure,
  ThreadHandoffError,
  type BanneretWorkspace,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type OrchestratorMcpThreadImportInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodePath from "@effect/platform-node/NodePath";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import { importedThreadId, SCRATCH_DESTINATION } from "./handoffDestination.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadHandoff, layer as upstreamLayer } from "../peer/handoff/ThreadHandoff.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { requireNoThreadLease, withThreadLeaseLock } from "./lease/ThreadLeaseOwnership.ts";
import { linkSessions } from "./peerLinkEnvironment.ts";
import { forwardingLayer } from "./linkedPeerRuntime.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readForMemory } from "./Workspaces.ts";
import { designationLock, readDesignations, reserveHandoffStart } from "./OrchestratorState.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { loadScopes, PERSONAL_KEY } from "./OrchestratorScope.ts";
import {
  followRoles,
  joinedRelay,
  rolesToFollow,
  syncCompanyQuietly,
} from "./OrchestratorRelay.ts";
import { holdContinuation } from "./HeldContinuations.ts";
import { makeThreadGroupsFor } from "./threadGroupWorkspaces.ts";
import { readRelayDesignations } from "./relay/Designations.ts";
import {
  recordScratchOwner,
  reserveUnassigned,
  settleReservation,
  withImportLock,
} from "./ScratchOwnership.ts";

const MACHINE_PAGES = 10;

/** Whether the company's relay lists `environmentId` as one of its machines. Unreadable reads no. */
const relayHasMachine = Effect.fn("Banneret.relayHasMachine")(
  function* (relayOrigin: string, environmentId: string) {
    const relay = yield* (yield* BanneretEnrolment).relay(relayOrigin);
    if (!relay) return false;
    let cursor: string | null = null;
    for (let page = 0; page < MACHINE_PAGES; page += 1) {
      const query = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const reply = yield* relay.signedGet(`/relay/v1/machines?limit=100${query}`);
      if (reply.status !== 200) return false;
      const body = reply.body as { items?: unknown; nextCursor?: unknown } | null;
      const items = Array.isArray(body?.items) ? (body.items as unknown[]) : [];
      if (
        items.some(
          (item) =>
            typeof item === "object" &&
            item !== null &&
            (item as { environmentId?: unknown }).environmentId === environmentId,
        )
      )
        return true;
      cursor = typeof body?.nextCursor === "string" ? body.nextCursor : null;
      if (cursor === null) return false;
    }
    return false;
  },
  Effect.orElseSucceed(() => false),
);

import { raiseSensitiveCard, sensitiveCardKey } from "./sensitiveCards.ts";
import { payloadHash, SensitiveCallApproval } from "./sensitiveActions.ts";

const refused = (message: string) => new ThreadHandoffError({ reason: "refused", message });
const deny = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/**
 * A thread that holds an orchestrator role moves only when the role can follow it: a company's relay names
 * this thread as the holder, so the machine it lands on can take the role over. A Personal role has no
 * relay to carry it yet.
 */
export const guardRoles = Effect.fn("Banneret.guardHandoffRoles")(function* (
  threadId: ThreadId,
  person = false,
) {
  const held = Object.entries(yield* readDesignations).filter(
    ([, state]) => state.main === threadId || Object.values(state.projects).includes(threadId),
  );
  if (held.length === 0) return;
  if (!person && (yield* resolveWorkspacePolicy("deviceConfirmation", { threadId })))
    return yield* refused(
      "Only a confirmed device of the person can move an orchestrator to another machine.",
    );
  if (held.some(([key]) => key === PERSONAL_KEY))
    return yield* refused(
      "An orchestrator in the Default workspace can't move to another machine yet. Retire its role first, move the thread, then set one up again there.",
    );
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const scopes = yield* loadScopes();
  for (const [key] of held) {
    const scope = scopes.find((candidate) => candidate.key === key);
    const origin = scope?.relayOrigin;
    if (scope === undefined || origin === undefined) continue;
    yield* designationLock.withPermits(1)(syncCompanyQuietly(scope, null));
    const relay = yield* joinedRelay(origin);
    const records = relay === undefined ? null : yield* readRelayDesignations(relay);
    if (records === null)
      return yield* refused(
        `${scope.name}'s relay can't keep an orchestrator across machines yet. Retire the role first, or keep the thread here.`,
      );
    if (
      !records.some(
        (record) => record.environmentId === environment && record.threadId === threadId,
      )
    )
      return yield* refused(
        `Could not confirm this orchestrator with ${scope.name}. Try again when it can be reached.`,
      );
  }
});

/** The sender's half: refuses a move the Hub's thread-move rules would refuse. */
export const guardHandoffStart = Effect.fn("Banneret.guardHandoffStart")(function* (
  handoff: ThreadHandoff["Service"],
  input: {
    readonly threadId: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId?: ProjectId | undefined;
  },
  person: boolean,
) {
  if (
    !person &&
    (yield* resolveWorkspacePolicy("deviceConfirmation", { threadId: input.threadId }))
  )
    return yield* refused("A confirmed device must approve this handoff.");
  yield* requireNoThreadLease(input.threadId).pipe(
    Effect.mapError((error) => refused(error.message)),
  );
  yield* guardRoles(input.threadId, person);
  const thread = yield* (yield* ThreadManagementService).getThreadShell(input.threadId);
  if (!thread) return;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const enrichment = yield* ProjectEnrichmentService;
  const source = yield* threadWorkspace(
    thread.id,
    thread.projectId,
    environment,
    enrichment.readRepositoryIdentity,
  );
  if (!source) return yield* refused("This thread's workspace cannot be read.");
  if (input.projectId === SCRATCH_DESTINATION && !source.scratch)
    return yield* refused("Only a No project thread continues in another machine's No project.");
  if (source.scratch) {
    // No project goes to No project, in the same workspace (the receiver checks the workspace again).
    if (input.projectId !== undefined && input.projectId !== SCRATCH_DESTINATION)
      return yield* refused("A No project thread continues in the other machine's No project.");
    return;
  }
  const identity = source.scratch
    ? null
    : yield* enrichment.readRepositoryIdentity(thread.worktreePath ?? source.root);
  // Upstream's own choices: the projects there with this thread's repository.
  const option = (yield* handoff.options(input.threadId)).find(
    (candidate) => candidate.environmentId === input.environmentId,
  );
  const projectId = input.projectId ?? option?.projectId ?? undefined;
  const choice = option?.projectChoices?.find((candidate) => candidate.id === projectId);
  const sameRepository =
    projectId !== undefined && (projectId === option?.projectId || choice !== undefined);
  if (projectId !== undefined && !sameRepository && source.owner)
    return yield* refused(
      `Choose a project of this repository there: a ${source.owner.name} thread stays in its workspace.`,
    );
  if (projectId === undefined || !sameRepository) return;
  const destination = ownerOf(
    ownersByKey(yield* readForMemory),
    { id: projectId, workspaceRoot: choice?.workspaceRoot ?? "", repositoryIdentity: identity },
    input.environmentId,
  );
  if ((destination?.id ?? null) !== (source.owner?.id ?? null))
    return yield* refused("That project belongs to another workspace.");
});

/** The company workspace a thread belongs to, or null. Other threads are the person's own. */
const originOf = Effect.fn("Banneret.handoffOrigin")(function* (thread: {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
}) {
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const enrichment = yield* ProjectEnrichmentService;
  const source = yield* threadWorkspace(
    thread.id,
    thread.projectId,
    environment,
    enrichment.readRepositoryIdentity,
  );
  if (!source) return yield* refused("This thread's workspace cannot be read.");
  return source.owner?.kind === "enterprise" ? source.owner.id : null;
});

/**
 * The sender's half once more, at the moment the import is sent, which can be after a turn ended
 * and the bundle was packed: a thread that took a task lease meanwhile stays. Names the company
 * the thread belongs to, which the receiver checks against its own link record. A take that
 * follows finds the move "departing" and is refused (`holdThreadLease`).
 */
const departureCheck = Effect.fn("Banneret.departureCheck")(function* (threadId: ThreadId) {
  yield* withThreadLeaseLock(requireNoThreadLease(threadId));
  const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
  if (!thread) return yield* refused("The thread was not found.");
  return yield* originOf(thread);
});

export const departureForwarding = Layer.effect(
  PeerForwarding,
  Effect.gen(function* () {
    const forwarding = yield* PeerForwarding;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof departureCheck>>>();
    const call = ((scope, tool, environmentId, params) => {
      if (tool.name !== ProjectToolkit.tools.t3_thread_import.name)
        return forwarding.call(scope, tool, environmentId, params);
      const input = params as OrchestratorMcpThreadImportInput;
      return departureCheck(input.source.threadId).pipe(
        Effect.provideContext(context),
        Effect.mapError((cause) => deny(cause.message)),
        Effect.flatMap((workspaceId) =>
          forwarding.call(scope, tool, environmentId, {
            ...input,
            source: { ...input.source, workspaceId },
          } as typeof params),
        ),
      );
    }) as PeerForwarding["Service"]["call"];
    return PeerForwarding.of({ ...forwarding, call });
  }),
);

/** Upstream's handoff, sending through the departure check. */
export const threadHandoffLayer = upstreamLayer.pipe(
  Layer.provide(departureForwarding),
  Layer.provide(forwardingLayer),
);

/** Whether a thread works in No project here. */
const isScratchThread = Effect.fn("Banneret.isScratchThread")(function* (threadId: ThreadId) {
  const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
  if (!thread) return false;
  const enrichment = yield* ProjectEnrichmentService;
  const source = yield* threadWorkspace(
    thread.id,
    thread.projectId,
    yield* (yield* ServerEnvironment).getEnvironmentId,
    enrichment.readRepositoryIdentity,
  );
  return source?.scratch === true;
});

/** Freeze the project that the real request names before putting it on the card. */
export const resolveHandoffTarget = Effect.fn("Banneret.resolveHandoffTarget")(function* (
  handoff: ThreadHandoff["Service"],
  input: Parameters<ThreadHandoff["Service"]["start"]>[0],
) {
  if (input.projectId !== undefined) return { ...input, projectId: input.projectId };
  if (input.turnItemId !== undefined) {
    const threads = yield* ThreadManagementService;
    const { turnItems } = yield* threads
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["handoff_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError(() => refused("The request to move could not be read.")));
    const request = turnItems.find((item) => item.id === input.turnItemId);
    if (request?.type !== "handoff_request" || request.handoffStatus !== "pending")
      return yield* refused("The request to move is no longer pending.");
    if (request.environmentId === input.environmentId && request.projectId != null)
      return { ...input, projectId: request.projectId };
  }
  if (
    yield* isScratchThread(input.threadId).pipe(
      Effect.mapError(() => refused("The project could not be read.")),
    )
  )
    return { ...input, projectId: SCRATCH_DESTINATION };
  const destination = (yield* handoff.options(input.threadId)).find(
    (option) => option.environmentId === input.environmentId,
  );
  if (!destination?.projectId)
    return yield* refused("Choose the destination project for this thread.");
  return { ...input, projectId: destination.projectId };
});

/** Upstream's handoff, behind the sender's half of the check. */
export const layer = Layer.effect(
  ThreadHandoff,
  Effect.gen(function* () {
    const handoff = yield* ThreadHandoff;
    const lifetime = yield* Effect.scope;
    const context =
      yield* Effect.context<
        Effect.Services<
          ReturnType<typeof guardHandoffStart> | ReturnType<typeof resolveHandoffTarget>
        >
      >();
    return ThreadHandoff.of({
      ...handoff,
      // A No project thread has no repository to match: its destination is the other machine's No project.
      options: Effect.fn("Banneret.handoffOptions")(function* (threadId) {
        const offered = yield* handoff.options(threadId);
        const scratch = yield* isScratchThread(threadId).pipe(
          Effect.provideContext(context),
          Effect.orElseSucceed(() => false),
        );
        return scratch
          ? offered.map((option) =>
              option.projectId === null && option.projectSelectionRequired === true
                ? {
                    ...option,
                    projectId: SCRATCH_DESTINATION,
                    reason: null,
                    projectSelectionRequired: false,
                  }
                : option,
            )
          : offered;
      }),
      start: Effect.fn("Banneret.startHandoff")(function* (input) {
        const resolved = yield* resolveHandoffTarget(handoff, input).pipe(
          Effect.provideContext(context),
        );
        const card = yield* SensitiveCallApproval;
        const approved =
          (yield* VerifiedInputAuthor) === "user" ||
          (card?.name === "t3_thread_transfer" &&
            card.args.threadId === input.threadId &&
            card.args.environmentId === input.environmentId &&
            card.args.projectId === resolved.projectId);
        const target = { threadId: input.threadId };
        const confirmed =
          approved || !(yield* toolAsksFirst({ tool: "banneret_thread_move" }, target));
        // Without a card to wait on, only the person's own confirmed device hands a thread off.
        if (!approved && confirmed && (yield* resolveWorkspacePolicy("deviceConfirmation", target)))
          return yield* refused("A confirmed device must approve this handoff.");
        const start = Effect.scoped(
          Effect.gen(function* () {
            yield* reserveHandoffStart(input.threadId);
            yield* guardHandoffStart(handoff, resolved, true).pipe(
              Effect.provideContext(context),
              Effect.mapError((cause) =>
                cause._tag === "ThreadHandoffError" ? cause : refused(cause.message),
              ),
            );
            return yield* handoff.start(resolved);
          }),
        );
        if (!confirmed) {
          const here = yield* ServerEnvironment.use(
            (environment) => environment.getEnvironmentId,
          ).pipe(Effect.provideContext(context));
          yield* raiseSensitiveCard(here, {
            key: sensitiveCardKey(
              "handoff",
              input.threadId,
              input.environmentId,
              payloadHash(resolved),
            ),
            name: "orchestrator.handoff",
            tool: { tool: "banneret_thread_move" },
            threadId: input.threadId,
            target: {
              threadId: input.threadId,
              environmentId: input.environmentId,
              projectId: resolved.projectId,
              payloadHash: payloadHash(resolved),
            },
            approve: start.pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
          });
          return yield* refused("A confirmed device must approve this handoff.");
        }
        return yield* start.pipe(Effect.forkIn(lifetime), Effect.flatMap(Fiber.join));
      }),
    });
  }),
);

/** Runs `effect` against this machine's Hub state; a machine without one refuses instead. */
const withHubState = Effect.fn("Banneret.withHubState")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  message: string,
) {
  const config = yield* Effect.serviceOption(ServerConfig);
  const files = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(files)) return yield* deny(message);
  return yield* effect.pipe(
    Effect.provideService(ServerConfig, config.value),
    Effect.provideService(FileSystem.FileSystem, files.value),
    Effect.provide(NodePath.layer),
  );
});

/** Every workspace's claims here. A machine without a Hub state directory reads none: no thread lands. */
const readOwners = withHubState(
  readForMemory.pipe(Effect.mapError(() => deny("This project's workspace cannot be read."))),
  "This machine cannot read its workspaces.",
);

/**
 * The receiving half: a company's thread lands only in that company's project, from a machine its
 * relay lists. A Personal claim that cannot be proven (a listed or unknown machine) is refused into
 * a project and accepted into No project as `unassigned`, which the caller marks before the thread
 * exists. `source.environmentId` is the machine this receiver's own link record names, or null.
 */
export const guardHandoffImport = Effect.fn("Banneret.guardHandoffImport")(function* (
  project: Pick<
    OrchestrationProjectShell,
    "id" | "workspaceRoot" | "repositoryIdentity" | "legacyScratch"
  >,
  source: { readonly environmentId: EnvironmentId | null; readonly workspaceId: string | null },
  here: { readonly environmentId: EnvironmentId },
) {
  const enrichment = yield* Effect.serviceOption(ProjectEnrichmentService);
  const identity = Option.isSome(enrichment)
    ? yield* enrichment.value
        .readRepositoryIdentity(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => project.repositoryIdentity ?? null))
    : (project.repositoryIdentity ?? null);
  const workspaces = yield* readOwners;
  const owner = ownerOf(
    ownersByKey(workspaces),
    { id: project.id, workspaceRoot: project.workspaceRoot, repositoryIdentity: identity },
    here.environmentId,
  );
  if (owner === null) return yield* deny("Several workspaces claim this project.");
  const listedIn = (company: BanneretWorkspace) =>
    company.relay !== undefined && source.environmentId !== null
      ? relayHasMachine(company.relay.origin, source.environmentId)
      : Effect.succeed(false);
  // The sender says where the thread comes from; a company's thread lands only in that company.
  if (source.workspaceId !== null && owner?.id !== source.workspaceId)
    return yield* deny(
      "This thread belongs to a company workspace and cannot land in this project.",
    );
  let unassigned = false;
  if (source.workspaceId === null) {
    const folders = yield* Effect.serviceOption(ManagedProjectFolders);
    const scratch =
      project.legacyScratch === true ||
      (Option.isSome(folders) && (yield* folders.value.isScratchProject(project.id)));
    for (const company of workspaces.filter((w) => w.kind === "enterprise" && w.relay)) {
      if (source.environmentId === null || (yield* listedIn(company))) {
        if (!scratch)
          return yield* deny(
            `A thread from a machine in ${company.name} must say it is ${company.name}'s. Move it into No project instead, or move it after it arrives.`,
          );
        unassigned = true;
      }
    }
  }
  if (owner?.kind === "enterprise" && !(yield* listedIn(owner)))
    return yield* deny(`This project belongs to ${owner.name}; the sending machine is not in it.`);
  return { unassigned };
});

/**
 * A No project thread lands in this machine's No project, in the workspace the sender names. A company's
 * thread needs that company joined here and the sending machine in its relay; a Personal claim is held to the
 * same rule as for a project (`guardHandoffImport`).
 */
const guardScratchImport = Effect.fn("Banneret.guardScratchImport")(function* (
  scratch: Pick<
    OrchestrationProjectShell,
    "id" | "workspaceRoot" | "repositoryIdentity" | "legacyScratch"
  >,
  source: { readonly environmentId: EnvironmentId | null; readonly workspaceId: string | null },
  here: { readonly environmentId: EnvironmentId },
) {
  if (source.workspaceId === null) return yield* guardHandoffImport(scratch, source, here);
  const company = (yield* readOwners).find(
    (workspace) =>
      workspace.id === source.workspaceId &&
      !workspace.deleted &&
      workspace.kind === "enterprise" &&
      workspace.relay !== undefined,
  );
  if (company?.relay === undefined)
    return yield* deny("This thread belongs to a company workspace this machine has not joined.");
  if (source.environmentId === null)
    return yield* deny(
      `This thread belongs to ${company.name}, and this link does not record which machine it comes from. Link the two machines again, then move the thread.`,
    );
  if (!(yield* relayHasMachine(company.relay.origin, source.environmentId)))
    return yield* deny(
      `This thread belongs to ${company.name}; the sending machine is not in it, or ${company.name}'s relay could not be reached to confirm it.`,
    );
  return { unassigned: false };
});

/** Runs `effect` with no calling agent in scope, which is how a thread reads as there when hidden. */
const asNoCaller = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.updateContext(
      (context: Context.Context<R>) =>
        Context.omit(McpInvocationContext)(context) as Context.Context<R>,
    ),
  );

/** The machine this receiver's own record names for a link session; the payload's claim is not used. */
const linkedEnvironment = Effect.fn("Banneret.linkedEnvironment")(function* (
  sessionId: string | undefined,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (sessionId === undefined || Option.isNone(sql)) return null;
  const sessions = yield* linkSessions.pipe(Effect.provideService(SqlClient.SqlClient, sql.value));
  return (
    (yield* sessions.live(sessionId).pipe(Effect.orElseSucceed(() => undefined)))?.environmentId ??
    null
  );
});

/**
 * The guarded import again, under a name the server's own services do not use. An HTTP call's services
 * win over the ones a tool was registered with, so the tool call is handed this one (`advertisingServer`).
 */
export const GuardedThreadImport = Context.Reference<ThreadImportService["Service"] | undefined>(
  "banneret/GuardedThreadImport",
  { defaultValue: () => undefined },
);

/** Upstream's thread import, behind the receiving half of the check. */
export const importLayer = Layer.effectContext(
  Effect.gen(function* () {
    const imports = yield* ThreadImportService;
    const projects = yield* ProjectService;
    const threads = yield* ThreadManagementService;
    const serverEnvironment = yield* ServerEnvironment;
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    /** Runs the role steps with the services this machine's roles are read through. */
    const withRoleServices = Effect.fn("Banneret.withRoleServices")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      const config = yield* Effect.serviceOption(ServerConfig);
      const files = yield* Effect.serviceOption(FileSystem.FileSystem);
      if (Option.isNone(config) || Option.isNone(files))
        return yield* deny("This machine cannot read its orchestrators.");
      return yield* effect.pipe(
        Effect.provideService(ServerConfig, config.value),
        Effect.provideService(FileSystem.FileSystem, files.value),
        Effect.provideService(ProjectService, projects),
        Effect.provideService(ServerEnvironment, serverEnvironment),
        Effect.provide(NodePath.layer),
      );
    });
    const failing = (fallback: string) =>
      Effect.mapError((error: { readonly _tag?: string; readonly message?: string }) =>
        error._tag === "OrchestratorMcpFailure"
          ? (error as OrchestratorMcpFailure)
          : deny(fallback),
      );
    // The tool maps a failure it did not expect, so the denial reaches the sender as it is.
    const importThread = ((input) =>
      Effect.gen(function* () {
        const sender = yield* linkedEnvironment(input.linkOrigin?.sessionId);
        if (sender !== null && sender !== input.source.environmentId)
          return yield* deny("The sending machine is not the one this link was made with.");
        const claim = input.source.workspaceId ?? null;
        const toScratch = input.projectId === SCRATCH_DESTINATION;
        const folders = yield* Effect.serviceOption(ManagedProjectFolders);
        let landing = input;
        let scratchOwner: string | null = null;
        let unassigned = false;
        if (toScratch) {
          if (Option.isNone(folders)) return yield* deny("This machine has no No project.");
          const scratch = yield* folders.value.ensureScratchProject.pipe(
            Effect.mapError(() => deny("This machine's No project cannot be used.")),
          );
          const shell = yield* projects
            .getShell(scratch.projectId)
            .pipe(Effect.mapError(() => deny("This project cannot be read.")));
          if (Option.isNone(shell)) return yield* deny("This machine's No project cannot be read.");
          unassigned = (yield* guardScratchImport(
            shell.value,
            { environmentId: sender, workspaceId: claim },
            { environmentId },
          )).unassigned;
          // A bundle brings its own folder (`handoffCheckout`).
          const folder =
            input.bundle !== undefined
              ? Option.none<string>()
              : yield* folders.value
                  .folderForThread({
                    projectId: scratch.projectId,
                    threadId: importedThreadId(input.source),
                    text: input.title,
                  })
                  .pipe(
                    Effect.mapError(() =>
                      deny("This machine could not make a folder for the thread."),
                    ),
                  );
          landing = {
            ...input,
            projectId: scratch.projectId,
            ...(Option.isSome(folder) ? { worktreePath: folder.value } : {}),
          };
          scratchOwner = unassigned ? null : (claim ?? "personal");
        }
        const project = yield* projects
          .getShell(landing.projectId)
          .pipe(Effect.mapError(() => deny("This project cannot be read.")));
        if (Option.isNone(project)) return yield* imports.importThread(landing);
        if (!toScratch)
          unassigned = (yield* guardHandoffImport(
            project.value,
            { environmentId: sender, workspaceId: claim },
            { environmentId },
          )).unassigned;
        // The thread keeps its group only where every thread of it here is in the same workspace.
        if (landing.group !== undefined) {
          const joined = { id: importedThreadId(input.source), ...landing };
          const groupId = landing.group.id;
          const keeps =
            !unassigned &&
            Option.isSome(folders) &&
            (yield* withRoleServices(
              makeThreadGroupsFor(threads, projects).pipe(
                Effect.flatMap((groups) => groups.mayStart(joined, groupId, claim ?? "personal")),
                Effect.provideService(ManagedProjectFolders, folders.value),
              ),
            ).pipe(Effect.orElseSucceed(() => false)));
          if (!keeps) {
            const { group: _group, ...ungrouped } = landing;
            landing = ungrouped;
          }
        }
        /**
         * A Personal claim nobody can vouch for lands owned by no workspace, and its agent does not
         * continue until a person has assigned it: no continuation prompt goes with it. The prompt is kept,
         * and the person's Continue sends it once they have chosen the thread's workspace.
         */
        const importUnassigned = (input: typeof landing) => {
          const { continuationPrompt, ...held } = input;
          const threadId = importedThreadId(input.source);
          // Read as no caller, so a hidden (unassigned) thread still reads as there.
          const shell = asNoCaller(threads.getThreadShell(threadId));
          // One attempt at a time per thread: a failed attempt settles only the mark it reserved.
          return withImportLock(
            threadId,
            Effect.gen(function* () {
              const there = yield* shell.pipe(
                Effect.mapError(() => deny("This thread cannot be read.")),
              );
              // A retry that finds the thread leaves its owner alone; it may be a person's choice by now.
              if (there !== null) return yield* imports.importThread(held);
              // The mark is made before the thread exists, so no view ever shows it as Personal.
              yield* withHubState(
                reserveUnassigned(threadId),
                "This machine cannot record who owns this thread.",
              ).pipe(Effect.mapError(() => deny("This thread's workspace cannot be recorded.")));
              const arrived = yield* imports.importThread(held).pipe(
                Effect.onExit((exit) =>
                  Effect.gen(function* () {
                    const absent =
                      exit._tag === "Failure" &&
                      (yield* shell.pipe(
                        Effect.map((found) => found === null),
                        Effect.orElseSucceed(() => false),
                      ));
                    yield* withHubState(settleReservation(threadId, absent), "no state");
                  }).pipe(Effect.ignore, Effect.uninterruptible),
                ),
              );
              // Kept once the thread exists; a machine that cannot keep it just offers no Continue.
              if (continuationPrompt !== undefined)
                yield* withHubState(
                  holdContinuation(threadId, {
                    prompt: continuationPrompt,
                    title: input.title,
                    from: {
                      environmentId: input.source.environmentId,
                      threadId: input.source.threadId,
                    },
                  }),
                  "no state",
                ).pipe(Effect.ignore);
              return arrived;
            }),
          );
        };
        // An unassigned thread holds no company role: nobody has vouched for it.
        if (unassigned) return yield* importUnassigned(landing);
        // The roles the source thread holds are the relay's word for the machine this link was made with,
        // never the payload's claim. A link with no record of its machine carries no role.
        const roles =
          sender === null
            ? []
            : yield* withRoleServices(
                rolesToFollow(
                  project.value,
                  { environmentId: sender, threadId: input.source.threadId },
                  scratchOwner,
                ),
              ).pipe(failing("This project's orchestrators cannot be read."));
        const arrived = yield* imports.importThread(landing);
        if (scratchOwner !== null)
          yield* withRoleServices(recordScratchOwner(arrived.threadId, scratchOwner)).pipe(
            failing("The thread's workspace could not be recorded. Try again."),
          );
        // A project role follows only after the relay confirms it. The imported thread can be
        // made main through the usual person action on this machine.
        yield* withRoleServices(followRoles(project.value, roles, arrived, scratchOwner)).pipe(
          failing("The orchestrator role could not be moved. Try again."),
        );
        return arrived;
      })) as ThreadImportService["Service"]["importThread"];
    const guarded = ThreadImportService.of({ importThread });
    return Context.make(ThreadImportService, guarded).pipe(
      Context.add(GuardedThreadImport, guarded),
    );
  }),
);
