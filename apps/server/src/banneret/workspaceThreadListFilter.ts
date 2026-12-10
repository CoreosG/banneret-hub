import {
  type AuthMcpClientAccess,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { confirmsNoRepositoryRemote } from "./plugins/strictIdentity.ts";
import { ProcessRunner } from "../processRunner.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as Option from "effect/Option";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import type { ProjectService } from "../project/ProjectService.ts";
import { ownersByKey } from "./relay/Facts.ts";
import { resolveThreadWorkspace } from "./plugins/workspace.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";
import { readForMemory } from "./Workspaces.ts";

type ThreadProject = { readonly id: ThreadId; readonly projectId: ProjectId };

export const readProjectWorkspaceIdentity = Effect.fn("Banneret.readProjectWorkspaceIdentity")(
  function* (
    project: OrchestrationProjectShell,
    enrichment: ProjectEnrichmentService["Service"] | undefined,
    identityRequired: boolean,
    absenceProbe?: ProcessRunner["Service"],
  ) {
    if (enrichment === undefined) return identityRequired ? undefined : project;
    const result = yield* enrichment
      .readRepositoryIdentity(project.workspaceRoot)
      .pipe(Effect.exit);
    if (Exit.isFailure(result)) return undefined;
    const repositoryIdentity = result.value;
    if (
      repositoryIdentity === null &&
      identityRequired &&
      !(absenceProbe && (yield* confirmsNoRepositoryRemote(project.workspaceRoot, absenceProbe)))
    ) {
      return undefined;
    }
    return { ...project, repositoryIdentity };
  },
);

/**
 * Resolves each thread's workspace: its record, null for Personal, undefined when unknown. Undefined
 * as a whole when no workspace is set up.
 */
export const makeWorkspaceResolver = Effect.gen(function* () {
  const state = yield* Effect.context<Effect.Services<typeof readForMemory>>();
  const folders = yield* ManagedProjectFolders;
  const enrichment = Option.getOrUndefined(yield* Effect.serviceOption(ProjectEnrichmentService));
  const runner = Option.getOrUndefined(yield* Effect.serviceOption(ProcessRunner));
  return Effect.fn("Banneret.resolveThreadWorkspaces")(function* (
    projects: Pick<ProjectService["Service"], "listShells">,
    environmentId: EnvironmentId,
    threads: ReadonlyArray<ThreadProject>,
    {
      requireKnownIdentity = false,
      includePersonalWhenUnconfigured = false,
      confirmRepositoryAbsence = false,
    } = {},
  ) {
    const workspaces = yield* readForMemory.pipe(Effect.provideContext(state));
    if (workspaces.length === 0 && !includePersonalWhenUnconfigured) return undefined;
    // Unknown ownership hides every No project thread, and gives a No project caller nothing.
    const scratchOwners = yield* readScratchOwners.pipe(
      Effect.provideContext(state),
      Effect.option,
    );
    const projectOwners = ownersByKey(workspaces);
    const identityRequired =
      requireKnownIdentity && projectOwners.keys().some((key) => key.startsWith("repo:"));
    const byId = new Map((yield* projects.listShells()).map((project) => [project.id, project]));
    const memberships = yield* Effect.forEach(
      [...new Set(threads.map((thread) => thread.projectId))],
      (id) =>
        Effect.gen(function* () {
          const project = byId.get(id);
          const scratch = project?.legacyScratch || (yield* folders.isScratchProject(id));
          const resolved =
            project && !scratch
              ? yield* readProjectWorkspaceIdentity(
                  project,
                  enrichment,
                  identityRequired,
                  confirmRepositoryAbsence ? runner : undefined,
                )
              : project;
          return [id, { scratch, project: resolved }] as const;
        }),
    );
    const membership = new Map(memberships);
    const workspaceOf = (thread: ThreadProject) => {
      const project = membership.get(thread.projectId);
      if (project?.scratch && Option.isNone(scratchOwners)) return undefined;
      const owner = resolveThreadWorkspace(
        thread.id,
        project?.project,
        Boolean(project?.scratch),
        workspaces,
        projectOwners,
        Option.getOrElse(scratchOwners, () => ({})),
        environmentId,
      );
      return owner === null ? undefined : (owner ?? null);
    };
    return workspaceOf;
  });
});

/** The workspace `thread` belongs to: its id, "personal", or null when unknown. */
export const makeThreadWorkspace = Effect.map(
  makeWorkspaceResolver,
  (resolve) =>
    (
      projects: Pick<ProjectService["Service"], "listShells">,
      environmentId: EnvironmentId,
      thread: ThreadProject,
    ) =>
      resolve(projects, environmentId, [thread]).pipe(
        Effect.map((workspaceOf) => {
          const workspace = workspaceOf?.(thread);
          return workspace === undefined ? null : (workspace?.id ?? "personal");
        }),
      ),
);

export const makeWorkspaceThreadListFilter = Effect.gen(function* () {
  const resolve = yield* makeWorkspaceResolver;
  return Effect.fn("Banneret.filterWorkspaceThreadList")(function* <T extends ThreadProject>(
    projects: Pick<ProjectService["Service"], "listShells">,
    environmentId: EnvironmentId,
    caller: ThreadProject | null | undefined,
    threads: ReadonlyArray<T>,
  ) {
    // A linked or unresolved caller has no local workspace identity.
    if (caller === null) return [];
    const workspaceOf = yield* resolve(
      projects,
      environmentId,
      caller ? [...threads, caller] : threads,
    );
    if (workspaceOf === undefined) return threads;
    const workspaceId = (thread: ThreadProject) => {
      const workspace = workspaceOf(thread);
      return workspace === null ? null : workspace?.id;
    };
    const callerWorkspace = caller ? workspaceId(caller) : null;
    return callerWorkspace === undefined
      ? []
      : threads.filter((thread) => workspaceId(thread) === callerWorkspace);
  });
});

/** Full access checks each target's workspace. Narrower peers have Personal workspace scope. */
export const filterPeerThreadWorkspaces = <T extends ThreadProject>(
  filter: Effect.Success<typeof makeWorkspaceThreadListFilter>,
  projects: Pick<ProjectService["Service"], "listShells">,
  environmentId: EnvironmentId,
  access: AuthMcpClientAccess,
  threads: ReadonlyArray<T>,
) => {
  const within = (caller: T | undefined, targets: ReadonlyArray<T>) =>
    filter(projects, environmentId, caller, targets).pipe(Effect.orElseSucceed(() => []));
  return access === "full-access"
    ? Effect.forEach(threads, (thread) => within(thread, [thread])).pipe(
        Effect.map((rows) => rows.flat()),
      )
    : within(undefined, threads);
};
