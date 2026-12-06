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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodePath from "@effect/platform-node/NodePath";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadHandoff, layer as upstreamLayer } from "../peer/handoff/ThreadHandoff.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { requireNoThreadLease, withThreadLeaseLock } from "./lease/ThreadLeaseOwnership.ts";
import { linkSessions } from "./peerLinkEnvironment.ts";
import { threadWorkspace } from "./plugins/workspace.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readForMemory } from "./Workspaces.ts";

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

const refused = (message: string) => new ThreadHandoffError({ reason: "refused", message });
const deny = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** The sender's half: refuses a move the Hub's thread-move rules would refuse. */
export const guardHandoffStart = Effect.fn("Banneret.guardHandoffStart")(function* (
  handoff: ThreadHandoff["Service"],
  input: {
    readonly threadId: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId?: ProjectId | undefined;
  },
) {
  yield* requireNoThreadLease(input.threadId).pipe(
    Effect.mapError((error) => refused(error.message)),
  );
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
export const threadHandoffLayer = upstreamLayer.pipe(Layer.provide(departureForwarding));

/** Upstream's handoff, behind the sender's half of the check. */
export const layer = Layer.effect(
  ThreadHandoff,
  Effect.gen(function* () {
    const handoff = yield* ThreadHandoff;
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof guardHandoffStart>>>();
    return ThreadHandoff.of({
      ...handoff,
      start: Effect.fn("Banneret.startHandoff")(function* (input) {
        yield* guardHandoffStart(handoff, input).pipe(
          Effect.provideContext(context),
          Effect.mapError((cause) =>
            cause._tag === "ThreadHandoffError" ? cause : refused(cause.message),
          ),
        );
        return yield* handoff.start(input);
      }),
    });
  }),
);

/**
 * The receiving half: a thread lands in a company's project only from a machine that company's
 * relay lists, and a company's thread lands in no other project. A project two workspaces claim
 * takes no thread.
 */
/** Every workspace's claims here. A machine without a Hub state directory reads none: no thread lands. */
const readOwners = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const files = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(files))
    return yield* deny("This machine cannot read its workspaces.");
  return yield* readForMemory.pipe(
    Effect.provideService(ServerConfig, config.value),
    Effect.provideService(FileSystem.FileSystem, files.value),
    Effect.provide(NodePath.layer),
    Effect.mapError(() => deny("This project's workspace cannot be read.")),
  );
});

/**
 * `source.environmentId` is the machine the receiver's own link record names for the sender, or
 * null when it has none. A Personal claim (`workspaceId` null) cannot be proven, so it is refused
 * from any machine a company relay here lists, and from an unknown machine while a company is here.
 */
export const guardHandoffImport = Effect.fn("Banneret.guardHandoffImport")(function* (
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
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
  if (source.workspaceId === null) {
    for (const company of workspaces.filter((w) => w.kind === "enterprise" && w.relay)) {
      if (source.environmentId === null || (yield* listedIn(company)))
        return yield* deny(
          `A thread from a machine in ${company.name} must say it is ${company.name}'s.`,
        );
    }
  }
  if (owner?.kind !== "enterprise") return;
  if (!(yield* listedIn(owner)))
    return yield* deny(`This project belongs to ${owner.name}; the sending machine is not in it.`);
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
export const importLayer = Layer.effect(
  ThreadImportService,
  Effect.gen(function* () {
    const imports = yield* ThreadImportService;
    const projects = yield* ProjectService;
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    // The tool maps a failure it did not expect, so the denial reaches the sender as it is.
    const importThread = ((input) =>
      Effect.gen(function* () {
        const sender = yield* linkedEnvironment(input.linkOrigin?.sessionId);
        if (sender !== null && sender !== input.source.environmentId)
          return yield* deny("The sending machine is not the one this link was made with.");
        const project = yield* projects
          .getShell(input.projectId)
          .pipe(Effect.mapError(() => deny("This project cannot be read.")));
        if (Option.isSome(project))
          yield* guardHandoffImport(
            project.value,
            { environmentId: sender, workspaceId: input.source.workspaceId ?? null },
            { environmentId },
          );
      }).pipe(
        Effect.andThen(imports.importThread(input)),
      )) as ThreadImportService["Service"]["importThread"];
    return ThreadImportService.of({ importThread });
  }),
);
