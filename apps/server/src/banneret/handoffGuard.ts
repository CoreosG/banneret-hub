import { resolveWorkspacePolicy, toolAsksFirst } from "./workspacePolicy.ts";
// Banneret Hub: a thread moving to a linked machine keeps its workspace and its task. The sender
// refuses while the thread holds a task lease or when the destination project belongs to another
// workspace; the machine it lands on checks again on its own, without trusting the sender.
import {
  OrchestratorMcpFailure,
  ThreadHandoffError,
  handoffNewProjectName,
  repositoryGroupingKeyOf,
  uncontestedWorkspaceOwnerOfKeys,
  type BanneretWorkspace,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type OrchestratorMcpThreadImportInput,
  type ProjectId,
  type ThreadHandoffOption,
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
import {
  newProjectKeeps,
  noProjectKeeps,
  offeredDestinations,
  projectKeeps,
} from "./handoffChoices.ts";
import {
  importedThreadId,
  newProjectIdOf,
  plannedProjectFolder,
  SCRATCH_DESTINATION,
} from "./handoffDestination.ts";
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
import { ownerOf, ownersByKey, projectPathKey } from "./relay/Facts.ts";
import { readForMemory } from "./Workspaces.ts";
import { designationLock, readDesignations, reserveHandoffStart } from "./OrchestratorState.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { loadScopes } from "./OrchestratorScope.ts";
import {
  followRoles,
  joinedRelay,
  rolesToFollow,
  statedRoleToFollow,
  syncCompanyQuietly,
} from "./OrchestratorRelay.ts";
import {
  departingDefaultRoles,
  followDefaultMain,
  recordMoveAuthor,
  statedDefaultRoles,
} from "./defaultRoles.ts";
import { makeThreadGroupsFor } from "./threadGroupWorkspaces.ts";
import { readRelayDesignations } from "./relay/Designations.ts";
import { recordScratchOwner } from "./ScratchOwnership.ts";
import { EXPORT_LOCKED_TEXT, exportAllowed } from "./files/transferAccess.ts";

const MACHINE_PAGES = 10;

/** The machines a company's relay lists; null when the relay cannot be read from here. */
const relayMachines = Effect.fn("Banneret.relayMachines")(
  function* (relayOrigin: string) {
    const relay = yield* (yield* BanneretEnrolment).relay(relayOrigin);
    if (!relay) return null;
    const listed = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < MACHINE_PAGES; page += 1) {
      const query = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const reply = yield* relay.signedGet(`/relay/v1/machines?limit=100${query}`);
      if (reply.status !== 200) return null;
      const body = reply.body as { items?: unknown; nextCursor?: unknown } | null;
      const items = Array.isArray(body?.items) ? (body.items as unknown[]) : [];
      for (const item of items) {
        const environmentId =
          typeof item === "object" && item !== null
            ? (item as { environmentId?: unknown }).environmentId
            : undefined;
        if (typeof environmentId === "string") listed.add(environmentId);
      }
      cursor = typeof body?.nextCursor === "string" ? body.nextCursor : null;
      if (cursor === null) break;
    }
    return listed;
  },
  Effect.orElseSucceed(() => null),
);

/** Whether the company's relay lists `environmentId` as one of its machines. Unreadable reads no. */
const relayHasMachine = (relayOrigin: string, environmentId: string) =>
  relayMachines(relayOrigin).pipe(Effect.map((listed) => listed?.has(environmentId) === true));

/**
 * Why a company's thread cannot go to a machine: only a machine its relay lists may keep it, and the
 * machine it lands on refuses any other. None for a thread no company owns.
 */
const outsideCompany = Effect.fn("Banneret.outsideCompany")(function* (
  owner: Pick<BanneretWorkspace, "kind" | "name" | "relay"> | null | undefined,
) {
  if (owner?.kind !== "enterprise") return () => null;
  const listed = owner.relay === undefined ? null : yield* relayMachines(owner.relay.origin);
  return (environmentId: EnvironmentId, label = "That machine") =>
    listed === null
      ? `${owner.name}'s relay could not be reached to confirm ${label} is in it.`
      : listed.has(environmentId)
        ? null
        : `${label} is not in ${owner.name}, so this thread cannot move there.`;
});

/** A destination closed for `reason`: the picker shows it greyed with the reason. */
const closedFor = (option: ThreadHandoffOption, reason: string): ThreadHandoffOption => ({
  ...option,
  projectId: null,
  reason,
  projectSelectionRequired: false,
  projectChoices: [],
  projectChoicesComplete: true,
});

/** Closes each destination a company's thread could not go to; one the machine closes itself stays as it is. */
const keptInCompany = Effect.fn("Banneret.keptInCompany")(function* (
  owner: Parameters<typeof outsideCompany>[0],
  options: ReadonlyArray<ThreadHandoffOption>,
) {
  const open = options.filter(
    (option) => option.reason === null || option.projectSelectionRequired,
  );
  if (owner?.kind !== "enterprise" || open.length === 0) return options;
  const why = yield* outsideCompany(owner);
  return options.map((option) => {
    if (!open.includes(option)) return option;
    const reason = why(option.environmentId, option.label);
    return reason === null ? option : closedFor(option, reason);
  });
});

import { raiseSensitiveCard, sensitiveCardKey } from "./sensitiveCards.ts";
import { payloadHash, SensitiveCallApproval } from "./sensitiveActions.ts";

const refused = (message: string) => new ThreadHandoffError({ reason: "refused", message });
const deny = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/**
 * A thread that holds a company's orchestrator role moves only when the role can follow it: the company's
 * relay names this thread as the holder, so the machine it lands on can take the role over. A Default
 * role has no relay and holds nothing back: it travels with the move (`defaultRoles.ts`).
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
  // A handoff sends the thread's files to another machine, so a company machine's lock refuses it.
  if (!(yield* exportAllowed)) return yield* refused(EXPORT_LOCKED_TEXT);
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
  // No project keeps the thread's workspace (the receiver checks it again), except a Solo one's,
  // which only a project there can keep.
  // Checked before anything is sent: the thread's files go to the other machine ahead of the import.
  const outside = (yield* outsideCompany(source.owner))(input.environmentId);
  if (outside !== null) return yield* refused(outside);
  if (input.projectId === SCRATCH_DESTINATION) {
    if (!source.scratch && !noProjectKeeps(source.owner))
      return yield* refused(
        `Choose a project there: a ${source.owner?.name} thread stays in its workspace.`,
      );
    return;
  }
  if (source.scratch) {
    if (input.projectId !== undefined)
      return yield* refused("A No project thread continues in the other machine's No project.");
    return;
  }
  // A project made there belongs to no workspace, so only a Default thread can go into one.
  if (input.projectId !== undefined && handoffNewProjectName(input.projectId) !== null) {
    if (!newProjectKeeps(source.owner))
      return yield* refused(
        `Choose a project there: a ${source.owner?.name} thread stays in its workspace.`,
      );
    return;
  }
  const identity = yield* enrichment.readRepositoryIdentity(thread.worktreePath ?? source.root);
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
  const kept = projectKeeps(ownersByKey(yield* readForMemory), source.owner, input.environmentId, {
    id: projectId,
    workspaceRoot: choice?.workspaceRoot ?? "",
    repositoryIdentity: identity,
  });
  if (!kept) return yield* refused("That project belongs to another workspace.");
});

/**
 * Whose a thread is, decided on the machine it leaves from the workspace claims: a company's, or the
 * person's own. A thread whose owner cannot be told stays.
 */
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
  if (source.owner?.kind === "enterprise") return { workspaceId: source.owner.id };
  // A No project thread is owned by its own record, not by a folder.
  if (source.scratch) return { workspaceId: null };
  const identity = yield* enrichment.readRepositoryIdentity(source.root);
  return {
    workspaceId: null,
    folder: source.root,
    ...(identity === null ? {} : { repository: repositoryGroupingKeyOf(identity) }),
  };
});

/**
 * The sender's half once more, at the moment the import is sent, which can be after a turn ended
 * and the bundle was packed: a thread that took a task lease meanwhile stays. Says whose the thread
 * is, which the receiver checks against its own records. A take that follows finds the move
 * "departing" and is refused (`holdThreadLease`).
 */
const departureCheck = Effect.fn("Banneret.departureCheck")(function* (
  threadId: ThreadId,
  destination: EnvironmentId,
) {
  yield* withThreadLeaseLock(requireNoThreadLease(threadId));
  const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
  if (!thread) return yield* refused("The thread was not found.");
  const origin = yield* originOf(thread);
  const roles =
    origin.workspaceId === null ? yield* departingDefaultRoles(thread, destination) : undefined;
  return { ...origin, ...(roles && { defaultRoles: roles }) };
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
      // Only what this Hub finds goes out about the thread's roles.
      const { defaultRoles: _, ...source } = input.source;
      return departureCheck(source.threadId, environmentId).pipe(
        Effect.provideContext(context),
        Effect.mapError((cause) => deny(cause.message)),
        Effect.flatMap((origin) =>
          forwarding.call(scope, tool, environmentId, {
            ...input,
            source: { ...source, ...origin },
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

/** The destination lists of a thread in a project, less what `guardHandoffStart` would refuse. */
const keptDestinations = Effect.fn("Banneret.keptDestinations")(function* (
  threadId: ThreadId,
  offered: ReadonlyArray<ThreadHandoffOption>,
) {
  const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
  const source = yield* sourceOfThread(threadId);
  if (!thread || !source) return offered;
  const identity = yield* (yield* ProjectEnrichmentService).readRepositoryIdentity(
    thread.worktreePath ?? source.root,
  );
  const owners = ownersByKey(yield* readForMemory);
  return yield* keptInCompany(
    source.owner,
    offered.map((option) => offeredDestinations(option, owners, source.owner, identity)),
  );
});

/** Where a thread works here and whose it is; undefined when there is no such thread. */
const sourceOfThread = Effect.fn("Banneret.sourceOfThread")(function* (threadId: ThreadId) {
  const thread = yield* (yield* ThreadManagementService).getThreadShell(threadId);
  if (!thread) return undefined;
  const enrichment = yield* ProjectEnrichmentService;
  return yield* threadWorkspace(
    thread.id,
    thread.projectId,
    yield* (yield* ServerEnvironment).getEnvironmentId,
    enrichment.readRepositoryIdentity,
  );
});

/** Whether a thread works in No project here. */
const isScratchThread = (threadId: ThreadId) =>
  sourceOfThread(threadId).pipe(Effect.map((source) => source?.scratch === true));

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
          | ReturnType<typeof guardHandoffStart>
          | ReturnType<typeof resolveHandoffTarget>
          | ReturnType<typeof keptDestinations>
        >
      >();
    return ThreadHandoff.of({
      ...handoff,
      // A No project thread has no repository to match: its destination is the other machine's No project.
      options: Effect.fn("Banneret.handoffOptions")(function* (threadId) {
        const offered = yield* handoff.options(threadId);
        const source = yield* sourceOfThread(threadId).pipe(
          Effect.provideContext(context),
          Effect.orElseSucceed(() => undefined),
        );
        // What cannot be read here stays listed: the start check reads it again and says why.
        if (source?.scratch !== true)
          return yield* keptDestinations(threadId, offered).pipe(
            Effect.provideContext(context),
            Effect.orElseSucceed(() => offered),
          );
        const scratchOptions = offered.map(({ projectChoices, ...option }) =>
          option.projectId === null && option.projectSelectionRequired === true
            ? {
                ...option,
                projectId: SCRATCH_DESTINATION,
                reason: null,
                projectSelectionRequired: false,
              }
            : { ...option, ...(projectChoices === undefined ? {} : { projectChoices }) },
        );
        return yield* keptInCompany(source.owner, scratchOptions).pipe(
          Effect.provideContext(context),
        );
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
        const startBy = (person: boolean) =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* reserveHandoffStart(input.threadId);
              yield* guardHandoffStart(handoff, resolved, true).pipe(
                Effect.provideContext(context),
                Effect.mapError((cause) =>
                  cause._tag === "ThreadHandoffError" ? cause : refused(cause.message),
                ),
              );
              yield* recordMoveAuthor(input.threadId, input.environmentId, person);
              return yield* handoff.start(resolved);
            }),
          );
        if (!confirmed) {
          const here = yield* ServerEnvironment.use(
            (environment) => environment.getEnvironmentId,
          ).pipe(Effect.provideContext(context));
          // One card per call and turn: a decision answers this turn's call, not every later one.
          const turn = yield* ThreadManagementService.use((threads) =>
            threads.getThreadShell(input.threadId),
          ).pipe(
            Effect.map((shell) => shell?.activeRunId ?? ""),
            Effect.orElseSucceed(() => ""),
            Effect.provideContext(context),
          );
          yield* raiseSensitiveCard(here, {
            key: sensitiveCardKey(
              "handoff",
              input.threadId,
              input.environmentId,
              payloadHash(resolved),
              turn,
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
            approve: startBy(true).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
          });
          return yield* refused("A confirmed device must approve this handoff.");
        }
        return yield* startBy(approved).pipe(Effect.forkIn(lifetime), Effect.flatMap(Fiber.join));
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
 * What a move says about whose thread it is. `environmentId` is the machine this receiver's own link
 * record names, or null. `workspaceId` is the company, null for the person's own, or absent when the
 * sender decided nothing. `claimKeys` name the folder and repository the thread comes from.
 */
interface HandoffSource {
  readonly environmentId: EnvironmentId | null;
  readonly workspaceId: string | null | undefined;
  readonly claimKeys?: ReadonlyArray<string>;
}

const sourceClaimKeys = (source: OrchestratorMcpThreadImportInput["source"]) =>
  source.folder === undefined
    ? []
    : [
        projectPathKey(source.environmentId, source.folder),
        ...(source.repository === undefined ? [] : [`repo:${source.repository}`]),
      ];

/**
 * The receiving half. A company's thread lands only in its company's project, from a machine that
 * relay lists. The person's own lands anywhere but a company's project, unless the claims here say a
 * company owns where it comes from. A move naming no owner is refused where there is a company.
 */
export const guardHandoffImport = Effect.fn("Banneret.guardHandoffImport")(function* (
  project: Pick<
    OrchestrationProjectShell,
    "id" | "workspaceRoot" | "repositoryIdentity" | "legacyScratch"
  >,
  source: HandoffSource,
  here: { readonly environmentId: EnvironmentId },
) {
  const enrichment = yield* Effect.serviceOption(ProjectEnrichmentService);
  const identity = Option.isSome(enrichment)
    ? yield* enrichment.value
        .readRepositoryIdentity(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => project.repositoryIdentity ?? null))
    : (project.repositoryIdentity ?? null);
  const workspaces = yield* readOwners;
  const owners = ownersByKey(workspaces);
  const owner = ownerOf(
    owners,
    { id: project.id, workspaceRoot: project.workspaceRoot, repositoryIdentity: identity },
    here.environmentId,
  );
  if (owner === null) return yield* deny("Several workspaces claim this project.");
  const company = owner?.kind === "enterprise" ? owner : undefined;
  if (source.workspaceId === undefined) {
    if (workspaces.some((workspace) => workspace.kind === "enterprise" && !workspace.deleted))
      return yield* deny(
        "This move does not say whose the thread is. Update Banneret Hub on the sending machine, then move it again.",
      );
  } else if (source.workspaceId === null) {
    if (company)
      return yield* deny(
        `This project belongs to ${company.name}, and this thread does not. Choose another project there, or No project.`,
      );
    const from = uncontestedWorkspaceOwnerOfKeys(owners, source.claimKeys ?? []);
    if (from === null)
      return yield* deny(
        "This machine cannot tell which workspace the folder this thread comes from is in. Open Banneret Hub on both machines so their workspaces match, then move the thread again.",
      );
    if (from?.kind === "enterprise")
      return yield* deny(
        `The folder this thread comes from belongs to ${from.name}. Open Banneret Hub on the sending machine so it picks that up, then move the thread again.`,
      );
  } else if (owner?.id !== source.workspaceId) {
    return yield* deny(
      "This thread belongs to a company workspace and cannot land in this project.",
    );
  }
  if (company && !(yield* listedIn(company, source.environmentId)))
    return yield* deny(
      `This project belongs to ${company.name}; the sending machine is not in it.`,
    );
});

/** Whether the company's relay lists the sending machine. A machine nobody can name is not listed. */
const listedIn = (company: BanneretWorkspace, environmentId: EnvironmentId | null) =>
  company.relay !== undefined && environmentId !== null
    ? relayHasMachine(company.relay.origin, environmentId)
    : Effect.succeed(false);

/**
 * A No project thread lands in this machine's No project, in the workspace the sender names. A company's
 * thread needs that company joined here and the sending machine in its relay; any other is held to the
 * same rule as for a project (`guardHandoffImport`).
 */
const guardScratchImport = Effect.fn("Banneret.guardScratchImport")(function* (
  scratch: Pick<
    OrchestrationProjectShell,
    "id" | "workspaceRoot" | "repositoryIdentity" | "legacyScratch"
  >,
  source: HandoffSource,
  here: { readonly environmentId: EnvironmentId },
) {
  if (typeof source.workspaceId !== "string")
    return yield* guardHandoffImport(scratch, source, here);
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
  const listed = yield* relayMachines(company.relay.origin);
  if (listed === null)
    return yield* deny(
      `This thread belongs to ${company.name}, and ${company.name}'s relay does not answer this machine. It may have been removed from ${company.name}, or the relay cannot be reached.`,
    );
  if (!listed.has(source.environmentId))
    return yield* deny(`This thread belongs to ${company.name}; the sending machine is not in it.`);
});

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
        const claim = input.source.workspaceId;
        const from = {
          environmentId: sender,
          workspaceId: claim,
          claimKeys: sourceClaimKeys(input.source),
        };
        const toScratch = input.projectId === SCRATCH_DESTINATION;
        const folders = yield* Effect.serviceOption(ManagedProjectFolders);
        let landing = input;
        let scratchOwner: string | null = null;
        if (toScratch) {
          if (Option.isNone(folders)) return yield* deny("This machine has no No project.");
          const scratch = yield* folders.value.ensureScratchProject.pipe(
            Effect.mapError(() => deny("This machine's No project cannot be used.")),
          );
          const shell = yield* projects
            .getShell(scratch.projectId)
            .pipe(Effect.mapError(() => deny("This project cannot be read.")));
          if (Option.isNone(shell)) return yield* deny("This machine's No project cannot be read.");
          yield* guardScratchImport(shell.value, from, { environmentId });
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
          scratchOwner = claim ?? "personal";
        }
        const newName = handoffNewProjectName(input.projectId);
        if (newName !== null) landing = { ...input, projectId: newProjectIdOf(input.source) };
        // Default has no relay to ask about roles, so there it is the sending Hub's signed word over a
        // full-access link.
        const stated =
          sender === null || claim !== null || input.linkOrigin?.access !== "full-access"
            ? undefined
            : yield* statedDefaultRoles(
                input.source,
                input.linkOrigin.sessionId,
                sender,
                environmentId,
              );
        // The main role comes with the thread's first arrival, so a retry changes nothing a person has
        // since chosen. It never stops the move.
        const bringsMain =
          stated?.main === true &&
          !(yield* threads
            .getThreadShell(importedThreadId(input.source))
            .pipe(Effect.mapError(() => deny("This thread cannot be read."))));
        const takeMain = (
          project: Parameters<typeof followDefaultMain>[0],
          arrived: ThreadId,
          from: EnvironmentId,
        ) =>
          withRoleServices(
            followDefaultMain(
              project,
              arrived,
              { environmentId: from, threadId: input.source.threadId },
              scratchOwner,
            ).pipe(Effect.provideService(ThreadManagementService, threads)),
          ).pipe(Effect.ignoreCause({ log: true }));
        const project = yield* projects
          .getShell(landing.projectId)
          .pipe(Effect.mapError(() => deny("This project cannot be read.")));
        if (Option.isNone(project)) {
          if (newName === null) return yield* imports.importThread(landing);
          // Not made yet, so it is judged by the folder it will have.
          if (Option.isNone(folders)) return yield* deny("This machine cannot make new projects.");
          const workspaceRoot = yield* plannedProjectFolder(
            folders.value.namedProjectsRoot,
            newName,
          ).pipe(Effect.provide(NodePath.layer));
          const planned = { id: landing.projectId, workspaceRoot, repositoryIdentity: null };
          yield* guardHandoffImport(planned, from, { environmentId });
          // Nothing here to join or lead yet; a main orchestrator can still come.
          const { group: _group, ...ungrouped } = landing;
          const made = yield* imports.importThread(ungrouped);
          if (bringsMain && sender !== null) yield* takeMain(planned, made.threadId, sender);
          return made;
        }
        if (!toScratch) yield* guardHandoffImport(project.value, from, { environmentId });
        // The thread keeps its group only where every thread of it here is in the same workspace.
        if (landing.group !== undefined) {
          const joined = { id: importedThreadId(input.source), ...landing };
          const groupId = landing.group.id;
          const keeps =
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
        // The roles the source thread holds are the relay's word for the machine this link was made with,
        // never the payload's claim. A link with no record of its machine carries no role.
        const roles =
          sender === null
            ? []
            : yield* withRoleServices(
                Effect.gen(function* () {
                  const company = yield* rolesToFollow(
                    project.value,
                    { environmentId: sender, threadId: input.source.threadId },
                    scratchOwner,
                  );
                  if (stated?.project === undefined) return company;
                  return [
                    ...company,
                    ...(yield* statedRoleToFollow(
                      project.value,
                      {
                        slot: stated.project,
                        environmentId: sender,
                        threadId: input.source.threadId,
                      },
                      scratchOwner,
                      importedThreadId(input.source),
                    )),
                  ];
                }),
              ).pipe(failing("This project's orchestrators cannot be read."));
        const arrived = yield* imports.importThread(landing);
        if (scratchOwner !== null)
          yield* withRoleServices(recordScratchOwner(arrived.threadId, scratchOwner)).pipe(
            failing("The thread's workspace could not be recorded. Try again."),
          );
        // A company's project role follows only after the relay confirms it.
        yield* withRoleServices(followRoles(project.value, roles, arrived, scratchOwner)).pipe(
          failing("The orchestrator role could not be moved. Try again."),
        );
        if (bringsMain && sender !== null) yield* takeMain(project.value, arrived.threadId, sender);
        return arrived;
      })) as ThreadImportService["Service"]["importThread"];
    return Context.make(ThreadImportService, ThreadImportService.of({ importThread }));
  }),
);
