import { useScratchOwners } from "./scratchOwnership";
import { workspaceIdForThread } from "./workspaces.logic";
// Banneret Hub: what the thread menu adds to T3's: Move to…, and the orchestrator roles. The sidebar,
// the chat header and the command palette all build their menu from here, so each shows the same
// items. An orchestrator is designated per person in each workspace, Personal included.
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ContextMenuItem,
  type ContextMenuSource,
  type EnvironmentId,
  type LocalApi,
  type OrchestratorDesignations,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";

import type { ThreadActionMenuId } from "../components/threadActionMenu.logic";
import type { Project } from "../types";
import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readProjects, readThreadShell, readThreadShells } from "../state/entities";
import { peerLinkEnvironment } from "../state/peerLinks";
import { readEnvironment } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { readEnvironmentScope } from "../state/session";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { readFeature } from "./featuresStore";
import { openSetupCard } from "./orchestratorSetupStore";
import { PERSONAL_ORIGIN, selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import { moveGroups } from "./threadMove.logic";
import { moveSubmenu, type MoveMenuEntry } from "./threadMoveMenu";
import { askQuestion, planThreadMove, startThreadMove } from "./threadMoveStore";
import { isWorkspaceScratch, resolveWorkspaces, workspaceIdForProject } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

type MenuId = `banneret-${string}`;
const NO_DESIGNATIONS: OrchestratorDesignations = { main: null, projects: {} };

/** A workspace that can hold orchestrators: Personal, or a company with a relay. */
export interface Scope {
  readonly workspaceId: string | null;
  readonly name: string;
  readonly target: RelayTarget;
}

function currentWorkspaces() {
  const state = useWorkspacesStore.getState();
  return resolveWorkspaces(state.local, ...Object.values(state.byEnvironment));
}

function scopesOf(environmentId: EnvironmentId, workspaces: ReturnType<typeof currentWorkspaces>) {
  const scopes: Scope[] = [
    {
      workspaceId: null,
      name: "Personal",
      target: { environmentId, relayOrigin: PERSONAL_ORIGIN },
    },
  ];
  for (const workspace of workspaces)
    if (workspace.kind === "enterprise" && workspace.relay)
      scopes.push({
        workspaceId: workspace.id,
        name: workspace.name,
        target: { environmentId, relayOrigin: workspace.relay.origin },
      });
  return scopes;
}

export const designationsOf = (scope: Scope) =>
  useOrchestrators.getState().byRelay[relayKey(scope.target)] ?? NO_DESIGNATIONS;

/** Reads this machine's designations, so the menu shows who holds each role now. */
export async function refreshDesignations(environmentId: EnvironmentId) {
  await Promise.all(
    scopesOf(environmentId, currentWorkspaces())
      .filter((scope) => readFeature(environmentId, scope.workspaceId, "orchestrators"))
      .map((scope) =>
        selectOrchestrator(scope.target, { action: "get", relayOrigin: scope.target.relayOrigin }),
      ),
  );
}

/** The workspace of one relay (Personal when it is empty) on a machine, as the menus know it. */
export const scopeOf = (environmentId: EnvironmentId, relayOrigin: string) =>
  scopesOf(environmentId, currentWorkspaces()).find(
    (scope) => scope.target.relayOrigin === relayOrigin,
  ) ?? null;

/**
 * The active threads a person may pick for a role: those of the workspace and No project, or only
 * those of one project. Nothing outside the workspace is offered, so picking never moves a thread.
 */
export function pickableThreads(
  environmentId: EnvironmentId,
  scope: Scope,
  only: ProjectId | null,
  except?: ThreadId,
) {
  const workspaces = currentWorkspaces();
  const found: { readonly id: ThreadId; readonly title: string }[] = [];
  for (const shell of readThreadShells()) {
    if (
      shell.environmentId !== environmentId ||
      shell.id === except ||
      shell.archivedAt ||
      shell.settledAt ||
      shell.settledOverride === "settled"
    )
      continue;
    const candidate = readProject({ environmentId, projectId: shell.projectId });
    if (!candidate) continue;
    if (
      only === null
        ? workspaceIdForThread(
            shell,
            candidate,
            workspaces,
            useScratchOwners.getState().byEnvironment,
          ) !== scope.workspaceId
        : candidate.id !== only
    )
      continue;
    found.push({ id: shell.id, title: shell.title });
  }
  return found;
}

export interface BanneretThreadMenu {
  readonly items: ReadonlyArray<ContextMenuItem<MenuId>>;
  /** T3's items, with the ones a designated orchestrator names differently. */
  readonly decorate: (
    items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  ) => ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>;
  readonly handles: (id: string | null) => id is MenuId;
  readonly run: (id: MenuId) => Promise<void>;
}

export function banneretThreadMenu(
  ref: ScopedThreadRef,
  linkedMachines?: ReadonlyMap<EnvironmentId, string>,
): BanneretThreadMenu | null {
  if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) return null;
  const thread = readThreadShell(ref);
  const project = thread
    ? readProject({ environmentId: ref.environmentId, projectId: thread.projectId })
    : null;
  if (!thread || !project) return null;
  const workspaces = currentWorkspaces();
  const scopes = scopesOf(ref.environmentId, workspaces).filter((scope) =>
    readFeature(ref.environmentId, scope.workspaceId, "orchestrators"),
  );
  const workspaceOf = (candidate: NonNullable<typeof project>) =>
    workspaceIdForProject(candidate, workspaces);

  const actions = new Map<MenuId, () => Promise<void>>();
  const items: ContextMenuItem<MenuId>[] = [];
  let holdsRole = false;

  const sourceWorkspace = workspaceIdForThread(
    thread,
    project,
    workspaces,
    useScratchOwners.getState().byEnvironment,
  );
  if (sourceWorkspace === undefined) return null;
  const groups = !readFeature(ref.environmentId, sourceWorkspace, "threadTransfer")
    ? []
    : moveGroups({
        source: ref.environmentId,
        local: appAtomRegistry.get(localEnvironmentIdAtom),
        projects: readProjects(),
        workspaces,
        ...(linkedMachines ? { linkedMachines } : {}),
        machineName: (environmentId) => readEnvironment(environmentId)?.label,
      });
  const places: MoveMenuEntry<MenuId>[] = [];
  for (const group of groups) {
    const sameMachine = group.environmentId === ref.environmentId;
    places.push({
      id: `banneret-move-group:${group.environmentId}`,
      label: group.isLocal ? `${group.name} · this machine` : group.name,
      machine: group.name,
      header: true,
      disabled: true,
    });
    const sourceIsScratch = isWorkspaceScratch(project);
    const addDestination = (target: Project | null) => {
      const projectTarget = target && isWorkspaceScratch(target) ? null : target;
      const destinationWorkspace = projectTarget ? workspaceOf(projectTarget) : sourceWorkspace;
      if (
        destinationWorkspace === undefined ||
        !readFeature(group.environmentId, destinationWorkspace, "threadTransfer")
      )
        return;
      const projectId = projectTarget?.id ?? null;
      const name = projectTarget?.title ?? "No project";
      const label = projectTarget && name === "No project" ? "No project (project)" : name;
      // The thread's own root, so a thread in an earlier root can move to the home.
      const here = sameMachine && (target ? target.id === project.id : sourceIsScratch);
      const reason = !sameMachine
        ? "Different machine"
        : target?.archivedAt && projectId !== null
          ? "Archived project"
          : undefined;
      const destination = projectId === null ? "none" : `project:${projectId}`;
      const id = `banneret-move:${group.environmentId}:${destination}` as const;
      if (!here && !reason) actions.set(id, () => startThreadMove(ref, { projectId, label }));
      places.push({
        id,
        label,
        machine: group.name,
        disabled: here || reason !== undefined,
        ...(here ? { checked: true } : {}),
        ...(target ? { detail: target.workspaceRoot } : {}),
        ...(reason ? { reason } : {}),
      });
    };
    // A thread in an earlier scratch root can still move into the home.
    if (
      !sameMachine ||
      !sourceIsScratch ||
      workspaces.length === 0 ||
      group.scratch?.id !== project.id
    )
      addDestination(group.scratch ?? null);
    for (const workspace of group.workspaces) {
      const id =
        `banneret-move-workspace:${group.environmentId}:${workspace.id ?? "personal"}` as const;
      const here = sameMachine && workspace.id === sourceWorkspace;
      const reason = !sameMachine
        ? "Different machine"
        : (sourceWorkspace !== null || workspace.id !== null) &&
            !readEnvironmentScope(ref.environmentId, AuthEnvironmentMaintainScope)
          ? "Workspace access required"
          : undefined;
      const enabled = readFeature(group.environmentId, workspace.id, "threadTransfer");
      if (enabled && !here && !reason) {
        actions.set(id, () =>
          startThreadMove(ref, {
            projectId: null,
            label: workspace.name,
            destinationWorkspace: {
              environmentId: group.environmentId,
              workspaceId: workspace.id ?? "personal",
            },
          }),
        );
      }
      places.push({
        id,
        label: workspace.name,
        machine: group.name,
        workspaceHeader: true,
        ...(!enabled ? { header: true } : {}),
        disabled: here || !enabled || reason !== undefined,
        ...(here && sourceIsScratch ? { checked: true } : {}),
        ...(reason ? { reason } : {}),
      });
      workspace.projects.forEach(addDestination);
    }
  }
  items.push({
    id: "banneret-move",
    label: "Move to…",
    separatorBefore: true,
    children: moveSubmenu(places),
  });

  // Every orchestrator item lives in one submenu, so the thread menu grows by two items.
  const roles: ContextMenuItem<MenuId>[] = [];
  const picked = new Map<MenuId, ThreadId>();
  const candidates = (scope: Scope, only: ProjectId | null) =>
    pickableThreads(ref.environmentId, scope, only, ref.threadId).map((thread) => {
      const id = `banneret-pick:${picked.size}` as const;
      picked.set(id, thread.id);
      return { id, label: thread.title } satisfies ContextMenuItem<MenuId>;
    });

  for (const scope of scopes) {
    const scopeKey = scope.workspaceId ?? "personal";
    const current = designationsOf(scope);
    const isMain = current.main === ref.threadId;
    holdsRole ||= isMain;
    const mainId = `banneret-main:${scopeKey}` as const;
    actions.set(mainId, () =>
      isMain
        ? selectOrchestrator(scope.target, {
            action: "set",
            relayOrigin: scope.target.relayOrigin,
            threadId: null,
          }).then(() => undefined)
        : designate({ scope, candidate: ref, holder: current.main, workspaces }),
    );
    roles.push({
      id: mainId,
      label: isMain
        ? `Retire as main orchestrator for ${scope.name}`
        : `Make my main orchestrator for ${scope.name}`,
    });
    if (isMain) {
      actions.set(`${mainId}:setup`, async () => openSetupCard({ kind: "edit", scope }));
      roles.push({ id: `${mainId}:setup`, label: "Orchestrator setup…" });
      const picks = candidates(scope, null);
      for (const pick of picks)
        actions.set(pick.id, () =>
          designate({
            scope,
            candidate: {
              environmentId: ref.environmentId,
              threadId: picked.get(pick.id) as ThreadId,
            },
            holder: ref.threadId,
            workspaces,
          }),
        );
      roles.push({
        id: `${mainId}:replace`,
        label: `Replace main orchestrator for ${scope.name}…`,
        disabled: picks.length === 0,
        children: picks,
      });
    }
  }

  const home = isWorkspaceScratch(project)
    ? null
    : scopes.find((scope) => scope.workspaceId === workspaceOf(project));
  if (home) {
    const current = designationsOf(home);
    const isLocal = current.projects[project.id] === ref.threadId;
    holdsRole ||= isLocal;
    const localId = "banneret-project" as const;
    actions.set(localId, () =>
      isLocal
        ? selectOrchestrator(home.target, {
            action: "set",
            relayOrigin: home.target.relayOrigin,
            projectId: project.id,
            threadId: null,
          }).then(() => undefined)
        : designate({
            scope: home,
            candidate: ref,
            holder: current.projects[project.id] ?? null,
            projectId: project.id,
            workspaces,
          }),
    );
    roles.push({
      id: localId,
      label: isLocal
        ? "Demote (stop being this project's orchestrator)"
        : "Use as this project's orchestrator",
      separatorBefore: true,
    });
    if (isLocal) {
      const picks = candidates(home, project.id);
      for (const pick of picks)
        actions.set(pick.id, () =>
          designate({
            scope: home,
            candidate: {
              environmentId: ref.environmentId,
              threadId: picked.get(pick.id) as ThreadId,
            },
            holder: ref.threadId,
            projectId: project.id,
            workspaces,
          }),
        );
      roles.push({
        id: "banneret-project:replace",
        label: "Replace this project's orchestrator…",
        disabled: picks.length === 0,
        children: picks,
      });
    }
  }
  for (const scope of scopes)
    holdsRole ||= Object.values(designationsOf(scope).projects).includes(ref.threadId);
  if (roles.length > 0)
    items.push({ id: "banneret-orchestrator", label: "Orchestrator", children: roles });

  return {
    items,
    decorate: (base) =>
      holdsRole
        ? base.map((item) =>
            item.id === "archive" ? { ...item, label: "Archive orchestrator" } : item,
          )
        : base,
    handles: (id): id is MenuId => id !== null && actions.has(id as MenuId),
    run: async (id) => {
      await actions.get(id)?.();
    },
  };
}

/** Makes a thread of the workspace its main orchestrator, asking first when the slot is held. */
export const designateMain = (scope: Scope, candidate: ScopedThreadRef, projectId?: ProjectId) =>
  designate({
    scope,
    candidate,
    holder: projectId
      ? (designationsOf(scope).projects[projectId] ?? null)
      : designationsOf(scope).main,
    ...(projectId ? { projectId } : {}),
    workspaces: currentWorkspaces(),
  });

/**
 * Makes a thread an orchestrator. A slot that already has one asks first (settle it or keep both),
 * and a thread from outside the workspace is moved into No project; the question says so.
 */
async function designate(input: {
  readonly scope: Scope;
  readonly candidate: ScopedThreadRef;
  readonly holder: ThreadId | null;
  readonly projectId?: ProjectId;
  readonly workspaces: ReturnType<typeof currentWorkspaces>;
}) {
  const { scope, candidate, holder, projectId } = input;
  const shell = readThreadShell(candidate);
  const home = shell
    ? readProject({ environmentId: candidate.environmentId, projectId: shell.projectId })
    : null;
  const outside =
    projectId === undefined &&
    home !== null &&
    !isWorkspaceScratch(home) &&
    workspaceIdForProject(home, input.workspaces) !== scope.workspaceId;
  const send = async (replace?: "settle" | "keep") => {
    await selectOrchestrator(scope.target, {
      action: "set",
      relayOrigin: scope.target.relayOrigin,
      threadId: candidate.threadId,
      ...(projectId ? { projectId } : {}),
      ...(replace ? { replace } : {}),
      ...(outside ? { moveIn: true } : {}),
    });
  };
  let lines: string[] = [];
  if (outside) {
    const plan = await planThreadMove(candidate.environmentId, candidate.threadId, null);
    if (!plan) return;
    if (plan.mode !== "move") {
      toastManager.add({
        type: "error",
        title: "Could not make this an orchestrator",
        description:
          plan.reason ??
          "This thread has work in its own folder. Copy it into the workspace first, then make the copy the orchestrator.",
      });
      return;
    }
    lines = [
      `It moves to No project first, which is part of ${scope.name}.`,
      ...plan.endedRoles.map((role) =>
        role.role === "main"
          ? `This thread stops being your main orchestrator for ${role.workspace}.`
          : `This thread stops being the orchestrator of ${role.project}.`,
      ),
    ];
  }
  if (!outside && !holder) return send();
  const title = shell?.title ?? "this thread";
  if (!holder)
    return askQuestion({
      title: `Move "${title}" to No project and make it your main orchestrator for ${scope.name}?`,
      lines,
      buttons: [{ label: "Move and make main orchestrator", primary: true, run: () => send() }],
    });
  const oldTitle = readThreadShell({
    environmentId: candidate.environmentId,
    threadId: holder,
  })?.title;
  askQuestion({
    title: `Settle the current orchestrator ${oldTitle ?? "thread"}?`,
    lines: [
      `"${title}" becomes the orchestrator. Keep both leaves the old thread active as an ordinary thread.`,
      ...lines,
    ],
    buttons: [
      { label: "Settle", primary: true, run: () => send("settle") },
      { label: "Keep both", run: () => send("keep") },
    ],
  });
}

export function linkedMoveMachineNames(environmentId: EnvironmentId) {
  return peerLinkEnvironment.names({ environmentId, input: {} });
}

const linkNames = (links: ReadonlyArray<{ environmentId: EnvironmentId; label: string }>) =>
  new Map(links.map((link) => [link.environmentId, link.label]));

async function readLinkedMoveMachines(environmentId: EnvironmentId) {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return undefined;
  const links = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, linkedMoveMachineNames(environmentId)).pipe(
      Effect.map(({ links }) => links),
      Effect.orElseSucceed(() => []),
    ),
  );
  return linkNames(links);
}

export const threadMenuFor =
  (api: LocalApi, ref: ScopedThreadRef, _projectId: ProjectId) =>
  async (
    items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const linkedMachines = readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
      ? (
          await Promise.all([
            readLinkedMoveMachines(ref.environmentId),
            refreshDesignations(ref.environmentId),
          ])
        )[0]
      : undefined;
    const extra = banneretThreadMenu(ref, linkedMachines);
    if (!extra) return api.contextMenu.show(items, position, source);
    const choice = await api.contextMenu.show(
      [...extra.decorate(items), ...extra.items],
      position,
      source,
    );
    if (extra.handles(choice)) {
      await extra.run(choice);
      return null;
    }
    return choice;
  };

const refreshedAt = new Map<EnvironmentId, number>();
/** A menu is built from what this window last read, so a stale read is renewed for the next one. */
function refreshWhenStale(environmentId: EnvironmentId) {
  const now = Date.now();
  if (now - (refreshedAt.get(environmentId) ?? 0) < 5_000) return;
  refreshedAt.set(environmentId, now);
  void refreshDesignations(environmentId);
}

/** A thread menu's items and runner with the Banneret items added; unchanged where there are none. */
export function withBanneretItems(
  ref: ScopedThreadRef,
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  run: (action: ThreadActionMenuId) => Promise<void>,
) {
  refreshWhenStale(ref.environmentId);
  const links = AsyncResult.getOrElse(
    appAtomRegistry.get(linkedMoveMachineNames(ref.environmentId)),
    () => null,
  );
  const extra = banneretThreadMenu(ref, links ? linkNames(links.links) : undefined);
  if (!extra) return { items, run };
  return {
    // The menu's ids are T3's; the Banneret ids pass through the same runner and are told apart by `handles`.
    items: [...extra.decorate(items), ...extra.items] as ReadonlyArray<
      ContextMenuItem<ThreadActionMenuId>
    >,
    run: (action: ThreadActionMenuId) => (extra.handles(action) ? extra.run(action) : run(action)),
  };
}
