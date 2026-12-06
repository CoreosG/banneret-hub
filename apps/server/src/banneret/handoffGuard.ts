// Banneret Hub: a thread moving to a linked machine keeps its workspace and its task. The sender
// refuses while the thread holds a task lease or when the destination project belongs to another
// workspace; the machine it lands on checks again on its own, without trusting the sender.
import {
  OrchestratorMcpFailure,
  ThreadHandoffError,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodePath from "@effect/platform-node/NodePath";
import * as FileSystem from "effect/FileSystem";

import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadHandoff, layer as upstreamLayer } from "../peer/handoff/ThreadHandoff.ts";
import { DepartureCheck } from "./departureCheck.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { requireNoThreadLease } from "./lease/ThreadLeaseOwnership.ts";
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

/**
 * The sender's half again as the move leaves, which can be after a turn ended: a thread that took a
 * task lease while its move waited stays where it is. Names the workspace the thread leaves.
 */
export const departureLayer = Layer.effect(
  DepartureCheck,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      Effect.Services<ReturnType<typeof originOf>> | Effect.Services<typeof requireNoThreadLease>
    >();
    return (thread, fresh) =>
      Effect.gen(function* () {
        if (fresh) yield* requireNoThreadLease(thread.id);
        return { workspaceId: yield* originOf(thread) };
      }).pipe(
        Effect.provideContext(context),
        Effect.mapError((cause) =>
          cause._tag === "ThreadHandoffError" ? cause : refused(cause.message),
        ),
      );
  }),
);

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

/** Upstream's handoff, with the departure check beneath it. */
export const threadHandoffLayer = upstreamLayer.pipe(Layer.provide(departureLayer));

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

export const guardHandoffImport = Effect.fn("Banneret.guardHandoffImport")(function* (
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
  source: { readonly environmentId: EnvironmentId; readonly workspaceId: string | null },
  here: { readonly environmentId: EnvironmentId },
) {
  const enrichment = yield* Effect.serviceOption(ProjectEnrichmentService);
  const identity = Option.isSome(enrichment)
    ? yield* enrichment.value
        .readRepositoryIdentity(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => project.repositoryIdentity ?? null))
    : (project.repositoryIdentity ?? null);
  const owner = ownerOf(
    ownersByKey(yield* readOwners),
    { id: project.id, workspaceRoot: project.workspaceRoot, repositoryIdentity: identity },
    here.environmentId,
  );
  if (owner === null) return yield* deny("Several workspaces claim this project.");
  // The sender says where the thread comes from; a company's thread lands only in that company.
  if (source.workspaceId !== null && owner?.id !== source.workspaceId)
    return yield* deny(
      "This thread belongs to a company workspace and cannot land in this project.",
    );
  if (owner?.kind !== "enterprise") return;
  if (!owner.relay || !(yield* relayHasMachine(owner.relay.origin, source.environmentId)))
    return yield* deny(`This project belongs to ${owner.name}; the sending machine is not in it.`);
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
      projects.getShell(input.projectId).pipe(
        Effect.mapError(() => deny("This project cannot be read.")),
        Effect.flatMap((project) =>
          Option.isSome(project)
            ? guardHandoffImport(project.value, input.source, { environmentId })
            : Effect.void,
        ),
        Effect.andThen(imports.importThread(input)),
      )) as ThreadImportService["Service"]["importThread"];
    return ThreadImportService.of({ importThread });
  }),
);
