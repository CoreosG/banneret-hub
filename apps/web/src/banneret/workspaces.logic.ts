// Banneret Hub: workspaces as a scope over the sidebar's projects. "Default" is implicit: it holds
// every project no other workspace claims, so a person without workspaces sees upstream's sidebar.
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import {
  DEFAULT_WORKSPACE_LABEL,
  mergeBanneretWorkspaces,
  uncontestedWorkspaceOwnerOfKeys,
  withWorkspaceClaims,
  workspaceOwnerOfKeys,
  workspaceOwnersByKey,
  type ScratchOwners,
  type ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
  repositoryGroupingKeyOf,
  type BanneretEnrolmentView,
  type BanneretWorkspace,
  type EnvironmentId,
} from "@t3tools/contracts";

import type { Project } from "../types";

/** The id the active-workspace preference uses for the built-in workspace. */
const PERSONAL_WORKSPACE_ID = null;
export type ActiveWorkspaceId = string | typeof PERSONAL_WORKSPACE_ID;

type ProjectIdentity = Pick<Project, "environmentId" | "workspaceRoot" | "repositoryIdentity">;

/**
 * The key a workspace stores for a project: its repository, so every checkout of it on every
 * environment (and any later sub-folder project) follows; a folder without a repository by path.
 */
export function workspaceProjectKey(project: ProjectIdentity): string {
  return project.repositoryIdentity
    ? `repo:${repositoryGroupingKeyOf(project.repositoryIdentity)}`
    : `path:${derivePhysicalProjectKey(project)}`;
}

/** Both keys match, so a project whose repository identity arrives late still finds its workspace. */
export function projectIdentityKeys(project: ProjectIdentity): string[] {
  const path = `path:${derivePhysicalProjectKey(project)}`;
  return project.repositoryIdentity ? [workspaceProjectKey(project), path] : [path];
}

/** The same two keys by name, as `moveProjectFolderClaim` and the server read them. */
export function projectClaimKeys(project: ProjectIdentity) {
  return {
    folder: `path:${derivePhysicalProjectKey(project)}`,
    repo: project.repositoryIdentity ? workspaceProjectKey(project) : undefined,
  };
}

/** The one workspace the server takes a project to be in: null when it cannot tell. */
export function projectOwnership(
  project: ProjectIdentity,
  workspaces: ReadonlyArray<BanneretWorkspace>,
) {
  return uncontestedWorkspaceOwnerOfKeys(
    workspaceOwnersByKey(workspaces),
    projectIdentityKeys(project),
  );
}

/** Whether a sidebar row holds a project whose owning workspace is unclear. */
export function ownershipIssue(
  group: { readonly isScratch?: boolean; readonly memberProjects: ReadonlyArray<ProjectIdentity> },
  workspaces: ReadonlyArray<BanneretWorkspace>,
) {
  if (group.isScratch) return null;
  const owners = workspaceOwnersByKey(workspaces);
  let missing = false;
  for (const project of group.memberProjects) {
    const keys = projectIdentityKeys(project);
    if (uncontestedWorkspaceOwnerOfKeys(owners, keys) !== null) continue;
    if (
      keys.some((key) => owners.contested.has(key) || (key.startsWith("path:") && owners.has(key)))
    )
      return "conflict";
    missing = true;
  }
  return missing ? "folder" : null;
}

export function isOwnershipUnclear(
  group: Parameters<typeof ownershipIssue>[0],
  workspaces: ReadonlyArray<BanneretWorkspace>,
) {
  return ownershipIssue(group, workspaces) !== null;
}

/** The projects no company has before `changed` is saved, and one has after. */
export function newlySharedProjects<TProject extends ProjectIdentity>(
  projects: ReadonlyArray<TProject>,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  changed: ReadonlyArray<BanneretWorkspace>,
) {
  const after = mergeBanneretWorkspaces(workspaces, changed);
  return projects.flatMap((project) => {
    const workspace = projectOwnership(project, after);
    return workspace?.kind === "enterprise" &&
      projectOwnership(project, workspaces)?.id !== workspace.id
      ? [{ project, workspace }]
      : [];
  });
}

/**
 * Each key goes to the one workspace that claims it newest; the rest lose it. The folders deleted
 * workspaces claimed travel with the list, so no repository claim picks them up.
 */
function resolveOwnership(
  live: ReadonlyArray<BanneretWorkspace>,
  releasedFolderKeys: ReadonlyArray<string>,
): BanneretWorkspace[] {
  const owners = workspaceOwnersByKey(live);
  return live
    .map((workspace) => {
      const projectKeys = workspace.projectKeys.filter(
        (key) => owners.get(key)?.id === workspace.id,
      );
      const resolved =
        projectKeys.length === workspace.projectKeys.length
          ? workspace
          : {
              ...withWorkspaceClaims(workspace, new Map(), workspace.updatedAt),
              projectKeys,
            };
      return releasedFolderKeys.length ? { ...resolved, releasedFolderKeys } : resolved;
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Enterprise workspaces an environment holds live and is still enrolled in, or has not had its
 * enrolments read yet (as {@link joinedWorkspaces} counts it). Another machine leaving the company
 * tombstones only its own copy, so that tombstone must not hide these.
 */
function joinedLiveIds(
  copies: EnvironmentWorkspaces,
  enrolments: Readonly<Record<string, ReadonlyArray<{ workspaceId: string; state: string }>>>,
): ReadonlySet<string> {
  return new Set(
    Object.entries(copies).flatMap(([environmentId, copy]) =>
      copy.flatMap((entry) => {
        const views = enrolments[environmentId];
        return entry.relay !== undefined &&
          !entry.deleted &&
          (views === undefined ||
            views.some((view) => view.workspaceId === entry.id && view.state !== "none"))
          ? [entry.id]
          : [];
      }),
    ),
  );
}

function mergedWorkspaces(
  lists: ReadonlyArray<ReadonlyArray<BanneretWorkspace>>,
  keepLive: ReadonlySet<string> = new Set(),
) {
  const merged = mergeBanneretWorkspaces(
    ...lists.map((list) => list.filter((entry) => !(entry.deleted && keepLive.has(entry.id)))),
  );
  const released = merged
    .filter((workspace) => workspace.deleted)
    .flatMap((workspace) => Object.keys(workspace.projectClaims ?? {}))
    .filter((key) => key.startsWith("path:"));
  return { live: merged.filter((workspace) => !workspace.deleted), released };
}

type Enrolments = Readonly<Record<string, ReadonlyArray<{ workspaceId: string; state: string }>>>;

/**
 * Each environment's copy without the live company rows of a company it is not enrolled in, while
 * another machine holds it live and is enrolled (as {@link joinedLiveIds} counts it). Such a copy is stale: it never counts
 * in a merge and is never passed on. A machine whose enrolments are not read yet keeps its copy, and
 * so does a company no machine is in, for Not signed in.
 */
export function enrolledCopies(
  copies: EnvironmentWorkspaces,
  enrolments: Enrolments,
): EnvironmentWorkspaces {
  const joined = joinedLiveIds(copies, enrolments);
  return Object.fromEntries(
    Object.entries(copies).map(([environmentId, copy]) => {
      const views = enrolments[environmentId];
      if (views === undefined) return [environmentId, copy];
      const enrolled = new Set(
        views.flatMap((view) => (view.state === "none" ? [] : [view.workspaceId])),
      );
      return [
        environmentId,
        copy.filter(
          (entry) =>
            !entry.relay || entry.deleted || enrolled.has(entry.id) || !joined.has(entry.id),
        ),
      ];
    }),
  ) as EnvironmentWorkspaces;
}

/**
 * Every live workspace, including Enterprise ones never joined, merged like
 * {@link resolveJoinedWorkspaces}: another machine's company tombstone and the claims it released do
 * not reach a company a machine holds live and is enrolled in.
 */
export function resolveAllWorkspaces(
  lists: ReadonlyArray<ReadonlyArray<BanneretWorkspace>>,
  enrolments: Enrolments,
  copies: EnvironmentWorkspaces = {},
): BanneretWorkspace[] {
  const { live, released } = mergedWorkspaces(lists, joinedLiveIds(copies, enrolments));
  return resolveOwnership(live, released);
}

export function resolveWorkspaces(
  ...lists: ReadonlyArray<ReadonlyArray<BanneretWorkspace>>
): BanneretWorkspace[] {
  const { live, released } = mergedWorkspaces(lists);
  return resolveOwnership(live, released);
}

/**
 * The workspaces the person is in, with each project settled between those only: an Enterprise entry
 * that is not joined never takes a project from one that is.
 */
export function resolveJoinedWorkspaces(
  lists: ReadonlyArray<ReadonlyArray<BanneretWorkspace>>,
  enrolments: Parameters<typeof joinedWorkspaces>[1],
  copies?: EnvironmentWorkspaces,
): BanneretWorkspace[] {
  const { live, released } = mergedWorkspaces(lists, joinedLiveIds(copies ?? {}, enrolments));
  return resolveOwnership(joinedWorkspaces(live, enrolments, copies), released);
}

export function workspaceIdForProject(
  project: ProjectIdentity,
  workspaces: ReadonlyArray<BanneretWorkspace>,
): ActiveWorkspaceId {
  const owner = workspaceOwnerOfKeys(
    workspaceOwnersByKey(workspaces),
    projectIdentityKeys(project),
  );
  return owner?.id ?? PERSONAL_WORKSPACE_ID;
}

/**
 * The workspaces the person is in. An Enterprise entry no machine has ever started a relay sign-in for
 * scopes nothing. It counts until every machine whose copy holds it has had its enrolments read, so a
 * joined company never drops out while its machine's answer is still on the way.
 */
export function joinedWorkspaces(
  workspaces: BanneretWorkspace[],
  enrolments: Readonly<Record<string, ReadonlyArray<{ workspaceId: string; state: string }>>>,
  copies: EnvironmentWorkspaces = {},
): BanneretWorkspace[] {
  const read = Object.keys(enrolments);
  if (read.length === 0) return workspaces;
  const joined = new Set(
    Object.values(enrolments)
      .flat()
      .flatMap((view) => (view.state === "none" ? [] : [view.workspaceId])),
  );
  const unread = Object.entries(copies).filter(([environmentId]) => !read.includes(environmentId));
  const kept = workspaces.filter(
    (workspace) =>
      !workspace.relay ||
      joined.has(workspace.id) ||
      unread.some(([, copy]) => copy.some((entry) => entry.id === workspace.id && !entry.deleted)),
  );
  return kept.length === workspaces.length ? workspaces : kept;
}

/** Enterprise entries left out of {@link joinedWorkspaces}: shown once each, to sign in or remove. */
export const notSignedInWorkspaces = (all: BanneretWorkspace[], joined: BanneretWorkspace[]) =>
  all.filter((workspace) => workspace.relay && !joined.some((entry) => entry.id === workspace.id));

/** What a part of the app is bound to: one workspace, or undefined to follow the active one. */
export type WorkspaceBinding = ActiveWorkspaceId | undefined;

/**
 * Whether Home knows the active workspace: a machine is connected and every connected machine's
 * list has settled. An active workspace no settled list names waits for every known machine, since
 * a workspace only a linked machine lists reads as Default until that machine answers.
 */
export function homeWorkspacesSettled(
  connected: ReadonlyArray<EnvironmentId>,
  byEnvironment: EnvironmentWorkspaces,
  known: ReadonlyArray<EnvironmentId> = connected,
  activeId: ActiveWorkspaceId = null,
): boolean {
  const settled = (id: EnvironmentId) => Object.hasOwn(byEnvironment, id);
  if (connected.length === 0 || !connected.every(settled)) return false;
  const listed = Object.values(byEnvironment).some((copy) =>
    copy.some((workspace) => workspace.id === activeId && !workspace.deleted),
  );
  return activeId === null || listed || known.every(settled);
}

/** An active id that no longer names a live workspace falls back to Personal. */
export function effectiveWorkspaceId(
  activeId: ActiveWorkspaceId,
  workspaces: ReadonlyArray<BanneretWorkspace>,
): ActiveWorkspaceId {
  return workspaces.some((workspace) => workspace.id === activeId) ? activeId : null;
}

/**
 * The machine whose enrolment with this relay asks for device confirmation: the primary one when
 * it does, else the first. Null when none does.
 */
export function machineAskingConfirmation(
  enrolments: Readonly<
    Record<
      string,
      ReadonlyArray<Pick<BanneretEnrolmentView, "relayOrigin" | "state" | "safeguards">>
    >
  >,
  relayOrigin: string | undefined,
  primary: EnvironmentId | null,
): EnvironmentId | null {
  const asks = (id: string) =>
    enrolments[id]?.some(
      (view) =>
        view.relayOrigin === relayOrigin &&
        view.state === "configured" &&
        view.safeguards?.deviceConfirmation === true,
    ) === true;
  if (primary !== null && asks(primary)) return primary;
  return (Object.keys(enrolments).find(asks) as EnvironmentId | undefined) ?? null;
}

type ScratchThread = {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly source?: { readonly scratchWorkspaceId?: string | null | undefined };
};

type ScratchProject = Pick<Project, "isScratch" | "legacyScratch">;
/** Whether a project is No project, as its server flags it. Every check for No project uses this. */
export const isWorkspaceScratch = (project: ScratchProject) =>
  project.isScratch === true || project.legacyScratch === true;

/** What each thread's two owner sources said when last looked at, and which of them changed last. */
const ownerSightings = new Map<
  string,
  { owner: string | undefined; hint: string | undefined; fresher: "owner" | "hint" }
>();

/**
 * A scratch thread's workspace: the ownership map or the shell's hint, whichever changed last when
 * they disagree (the map wins when first seen). An owner nobody knows yet shows in Personal. A thread
 * whose owner was lost shows in no workspace: the switcher lists it for the person to assign.
 */
const scratchOwnerOf = (thread: ScratchThread, owners: Readonly<Record<string, ScratchOwners>>) => {
  const owner = owners[thread.environmentId]?.[thread.id as ThreadId];
  const hint = thread.source?.scratchWorkspaceId ?? undefined;
  let chosen = owner ?? hint;
  // A lost owner never gives way to a hint: the thread stays hidden until it is assigned.
  if (owner !== undefined && hint !== undefined && owner !== UNASSIGNED_SCRATCH_OWNER) {
    const key = `${thread.environmentId}:${thread.id}`;
    const seen = ownerSightings.get(key);
    const fresher =
      seen === undefined
        ? "owner"
        : seen.hint !== hint && seen.owner === owner
          ? "hint"
          : seen.owner !== owner
            ? "owner"
            : seen.fresher;
    ownerSightings.set(key, { owner, hint, fresher });
    chosen = owner === hint || fresher === "owner" ? owner : hint;
  } else if (owner !== undefined || hint !== undefined) {
    ownerSightings.set(`${thread.environmentId}:${thread.id}`, {
      owner,
      hint,
      fresher: owner === undefined ? "hint" : "owner",
    });
  }
  return chosen === "personal" || chosen === undefined ? null : chosen;
};

export function workspaceIdForThread(
  thread: ScratchThread,
  project: Project,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  owners: Readonly<Record<string, ScratchOwners>>,
): ActiveWorkspaceId | undefined {
  if (!isWorkspaceScratch(project)) return workspaceIdForProject(project, workspaces);
  const owner = scratchOwnerOf(thread, owners);
  return owner === UNASSIGNED_SCRATCH_OWNER ? undefined : effectiveWorkspaceId(owner, workspaces);
}

/** Every workspace can start a thread at each machine's scratch project. */
export function filterProjectsForWorkspace<TProject extends Project>(
  projects: ReadonlyArray<TProject>,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  activeId: ActiveWorkspaceId,
): ReadonlyArray<TProject> {
  if (workspaces.length === 0) return projects;
  const active = effectiveWorkspaceId(activeId, workspaces);
  return projects.filter(
    (project) =>
      isWorkspaceScratch(project) || workspaceIdForProject(project, workspaces) === active,
  );
}

export function filterThreadsForWorkspace<
  TThread extends ScratchThread & {
    readonly projectId: string;
  },
>(
  threads: ReadonlyArray<TThread>,
  projects: ReadonlyArray<Project>,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  activeId: ActiveWorkspaceId,
  owners: Readonly<Record<string, ScratchOwners>> = {},
  loadedWorkspaces: EnvironmentWorkspaces = {},
): ReadonlyArray<TThread> {
  const byKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  // A thread named for a workspace its machine has not listed yet waits for that list, which always
  // settles (an empty list on a timeout); every other thread shows.
  const available = threads.filter((thread) => {
    const owner = scratchOwnerOf(thread, owners);
    return (
      owner !== UNASSIGNED_SCRATCH_OWNER &&
      (owner === null ||
        Object.hasOwn(loadedWorkspaces, thread.environmentId) ||
        workspaces.some((workspace) => workspace.id === owner))
    );
  });
  if (workspaces.length === 0) return available.length === threads.length ? threads : available;
  const active = effectiveWorkspaceId(activeId, workspaces);
  // A thread whose project has not loaded yet shows in Personal until it does.
  const visible = available.filter((thread) => {
    const project = byKey.get(`${thread.environmentId}:${thread.projectId}`);
    return (project ? workspaceIdForThread(thread, project, workspaces, owners) : null) === active;
  });
  return visible.length === threads.length ? threads : visible;
}

/**
 * The sidebar's projects: the workspace's own, and in Default also each project whose ownership is
 * unclear, so it can be moved from there.
 */
export function sidebarProjectsForWorkspace<TProject extends Project>(
  projects: ReadonlyArray<TProject>,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  activeId: ActiveWorkspaceId,
): ReadonlyArray<TProject> {
  const shown = filterProjectsForWorkspace(projects, workspaces, activeId);
  if (workspaces.length === 0 || effectiveWorkspaceId(activeId, workspaces) !== null) return shown;
  const unclear = projects.filter(
    (project) =>
      !isWorkspaceScratch(project) &&
      !shown.includes(project) &&
      projectOwnership(project, workspaces) === null,
  );
  return unclear.length ? [...shown, ...unclear] : shown;
}

/**
 * The `environmentId:projectId` keys a sidebar scope covers. Upstream's "All projects" (null) means
 * every project; with workspaces it means the active workspace's projects.
 */
export function workspaceScopeProjectKeys(
  scopedProjectKeys: ReadonlySet<string> | null,
  projects: ReadonlyArray<Project>,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  activeId: ActiveWorkspaceId,
): ReadonlySet<string> | null {
  if (scopedProjectKeys !== null || workspaces.length === 0) return scopedProjectKeys;
  return new Set(
    filterProjectsForWorkspace(projects, workspaces, activeId).map(
      (project) => `${project.environmentId}:${project.id}`,
    ),
  );
}

/**
 * Sets one workspace's projects and takes those projects out of any other workspace, so a project
 * belongs to at most one. Returns only the records that changed, stamped `now`.
 */
export function assignProjects(input: {
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly workspace: BanneretWorkspace;
  readonly projectKeys: ReadonlyArray<string>;
  /** Every key the picked projects match by (see projectIdentityKeys); defaults to projectKeys. */
  readonly claimedKeys?: ReadonlyArray<string>;
  readonly now: string;
}): BanneretWorkspace[] {
  const keys = new Set(input.projectKeys);
  const added = [...keys].filter((key) => !input.workspace.projectKeys.includes(key));
  const claimed = new Set([...added, ...(input.claimedKeys ?? [])]);
  const others = input.workspaces.flatMap((other) => {
    if (other.id === input.workspace.id) return [];
    const changes = new Map(
      [...claimed]
        .filter(
          (key) => other.projectKeys.includes(key) || other.projectClaims?.[key]?.removed === false,
        )
        .map((key) => [key, true] as const),
    );
    return changes.size ? [withWorkspaceClaims(other, changes, input.now)] : [];
  });
  const changes = new Map<string, boolean>();
  for (const key of input.workspace.projectKeys) if (!keys.has(key)) changes.set(key, true);
  for (const key of added) changes.set(key, false);
  return [withWorkspaceClaims(input.workspace, changes, input.now), ...others];
}

/**
 * Deleting leaves a tombstone, and its projects go back to Default: another claim on a key it owned in
 * `workspaces` goes too. Returns the records that changed, the tombstone first.
 */
export function deleteWorkspace(
  workspace: BanneretWorkspace,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  now: string,
): BanneretWorkspace[] {
  const owned = workspaces.find((entry) => entry.id === workspace.id)?.projectKeys ?? [];
  const [, ...others] = assignProjects({
    workspaces,
    workspace,
    projectKeys: workspace.projectKeys,
    claimedKeys: owned,
    now,
  });
  const tombstone = {
    ...withWorkspaceClaims(
      workspace,
      new Map(
        Object.keys(workspace.projectClaims ?? {})
          .concat(workspace.projectKeys)
          .map((key) => [key, true]),
      ),
      now,
    ),
    projectKeys: [],
    deleted: true,
  };
  return [tombstone, ...others];
}

/** The workspace a routed thread would switch to after confirmation. */
export function workspaceSwitchTarget(input: {
  readonly targetId: ActiveWorkspaceId;
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly activeId: ActiveWorkspaceId;
}): { readonly id: ActiveWorkspaceId; readonly name: string } | null {
  if (input.targetId === effectiveWorkspaceId(input.activeId, input.workspaces)) return null;
  const target = input.workspaces.find((workspace) => workspace.id === input.targetId);
  return target
    ? { id: target.id, name: target.name }
    : { id: null, name: DEFAULT_WORKSPACE_LABEL };
}

/**
 * The rows that may be written to an environment whose copy is `environmentCopy`. A machine that left a
 * company keeps its tombstone: only its own enrolment brings the company back there, so no live
 * company row goes to it. Every write to an environment goes through this.
 */
export function writableOnEnvironment(
  rows: ReadonlyArray<BanneretWorkspace>,
  environmentCopy: ReadonlyArray<BanneretWorkspace>,
): BanneretWorkspace[] {
  const left = new Set(
    environmentCopy.flatMap((workspace) =>
      workspace.deleted && workspace.relay ? [workspace.id] : [],
    ),
  );
  return rows.filter((workspace) => workspace.deleted || !left.has(workspace.id));
}

/**
 * The records an environment lacks or holds older copies of, merged from every copy, to bring it up
 * to date. An Enterprise tombstone is one machine leaving the company, so while any copy holds the
 * workspace live it is left out of the merge: neither it nor the claims it released go anywhere. A
 * machine that left keeps its tombstone ({@link writableOnEnvironment}).
 */
export function staleOnEnvironment(
  copies: ReadonlyArray<ReadonlyArray<BanneretWorkspace>>,
  environmentCopy: ReadonlyArray<BanneretWorkspace>,
): BanneretWorkspace[] {
  const held = new Map(environmentCopy.map((workspace) => [workspace.id, workspace]));
  const live = new Set(
    copies.flatMap((copy) =>
      copy.flatMap((workspace) => (workspace.relay && !workspace.deleted ? [workspace.id] : [])),
    ),
  );
  const merged = mergeBanneretWorkspaces(
    ...copies.map((copy) =>
      copy.filter((workspace) => !(workspace.deleted && workspace.relay && live.has(workspace.id))),
    ),
  );
  return writableOnEnvironment(merged, environmentCopy).filter((workspace) => {
    const current = held.get(workspace.id);
    if (!current || current.updatedAt < workspace.updatedAt) return true;
    return Object.entries(workspace.projectClaims ?? {}).some(([key, claim]) => {
      const known =
        current.projectClaims?.[key] ??
        (!current.projectClaims && current.projectKeys.includes(key)
          ? { updatedAt: current.updatedAt, removed: false }
          : undefined);
      return (
        !known ||
        known.updatedAt < claim.updatedAt ||
        (known.updatedAt === claim.updatedAt && claim.removed && !known.removed)
      );
    });
  });
}

export type EnvironmentWorkspaces = Readonly<
  Record<EnvironmentId, ReadonlyArray<BanneretWorkspace>>
>;
