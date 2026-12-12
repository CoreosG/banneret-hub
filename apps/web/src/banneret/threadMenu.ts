import { useScratchOwners } from "./scratchOwnership";
import { workspaceIdForThread } from "./workspaces.logic";
// Banneret Hub: what the thread menu adds to T3's: Move to… (it opens the picker), and the
// orchestrator roles. The sidebar, the chat header and the command palette all build their menu from
// here, so each shows the same items. An orchestrator is designated per person in each workspace, Personal included.
import {
  DEFAULT_WORKSPACE_LABEL,
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ContextMenuSource,
  type EnvironmentId,
  type LocalApi,
  type OrchestratorDesignations,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";

import type { ThreadActionMenuId } from "../components/threadActionMenu.logic";
import { toastManager } from "../components/ui/toast";
import { readProject, readThreadShell, readThreadShells } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { readFeature } from "./featuresStore";
import { showOrchestratorSetup } from "./orchestratorSurface/surface";
import { PERSONAL_ORIGIN, selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import { offerAgain, offersAreOff } from "./projectOffers";
import { askQuestion, navigateToThread, openMovePicker, planThreadMove } from "./threadMoveStore";
import { isWorkspaceScratch, workspaceIdForProject } from "./workspaces.logic";
import { currentWorkspaces } from "./workspacesStore";

type MenuId = `banneret-${string}`;
const NO_DESIGNATIONS: OrchestratorDesignations = { main: null, projects: {} };

/** A workspace that can hold orchestrators: Personal, or a company with a relay. */
export interface Scope {
  readonly workspaceId: string | null;
  readonly name: string;
  readonly target: RelayTarget;
}

function scopesOf(environmentId: EnvironmentId, workspaces: ReturnType<typeof currentWorkspaces>) {
  const scopes: Scope[] = [
    {
      workspaceId: null,
      name: DEFAULT_WORKSPACE_LABEL,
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

export function banneretThreadMenu(ref: ScopedThreadRef): BanneretThreadMenu | null {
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
  const hasMovePicker = readFeature(ref.environmentId, sourceWorkspace, "threadTransfer");
  if (hasMovePicker) {
    actions.set("banneret-move", () => openMovePicker(ref));
    items.push({ id: "banneret-move", label: "Move to…", separatorBefore: true });
  }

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
      if (current.elsewhere?.some((role) => role.role === "main")) {
        const reclaim = `${mainId}:reclaim` as const;
        actions.set(reclaim, () =>
          selectOrchestrator(scope.target, {
            action: "set",
            relayOrigin: scope.target.relayOrigin,
            threadId: ref.threadId,
            replace: "keep",
          }).then(() => undefined),
        );
        roles.push({ id: reclaim, label: `Reclaim main orchestrator for ${scope.name}` });
      }
      actions.set(`${mainId}:setup`, async () => {
        showOrchestratorSetup(ref, scope.target);
        navigateToThread(ref);
      });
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

  // "Never for this project" is undone here. Read from what the app already holds: no menu waits.
  const off = scopes
    .map((scope) => ({
      environmentId: ref.environmentId,
      workspaceId: scope.workspaceId ?? "personal",
      projectId: project.id,
    }))
    .filter((place) => offersAreOff(place.environmentId, place.workspaceId, place.projectId));
  if (off.length > 0) {
    actions.set("banneret-offer-again", () => offerAgain(off));
    items.push({
      id: "banneret-offer-again",
      label: "Offer a project orchestrator again",
      separatorBefore: true,
    });
  }

  return {
    items,
    decorate: (base) =>
      base
        .filter((item) => !hasMovePicker || item.id !== "move-workspace")
        .map((item) =>
          holdsRole && item.id === "archive" ? { ...item, label: "Archive orchestrator" } : item,
        ),
    handles: (id): id is MenuId => id !== null && actions.has(id as MenuId),
    run: async (id) => {
      await actions.get(id)?.();
    },
  };
}

/** The main another of the person's machines holds, while this machine has none of its own. */
export const remoteMainOf = (scope: Scope) => {
  const designations = designationsOf(scope);
  const main =
    designations.main === null
      ? designations.elsewhere?.find((role) => role.role === "main")
      : undefined;
  // Only a company's relay can tell another machine to settle its main; Default has none.
  return main && { ...main, canSettle: scope.workspaceId !== null };
};

/** A main on another machine is never replaced unasked: settle it there where that can be done, or keep both. */
export function askAboutRemoteMain(
  remote: NonNullable<ReturnType<typeof remoteMainOf>>,
  proceed: (replace: "settle" | "keep") => Promise<void>,
  extra: ReadonlyArray<string> = [],
) {
  const offline = remote.online ? "" : ", which is offline";
  if (!remote.canSettle)
    return askQuestion({
      title: "Set up a second main orchestrator?",
      lines: [
        `Your main orchestrator is on ${remote.machine}${offline}. It stays one there until you retire it on that machine.`,
        ...extra,
      ],
      buttons: [{ label: "Set up here too", primary: true, run: () => proceed("keep") }],
    });
  askQuestion({
    title: `Settle the main orchestrator on ${remote.machine}?`,
    lines: [
      `A new main orchestrator replaces it. It is on ${remote.machine}${offline}. Settle ends it when that machine next reads this; Keep both leaves it there as an ordinary thread.`,
      ...extra,
    ],
    buttons: [
      { label: "Settle", primary: true, run: () => proceed("settle") },
      { label: "Keep both", run: () => proceed("keep") },
    ],
  });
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
  const remote = projectId === undefined && !holder ? remoteMainOf(scope) : undefined;
  if (remote) return askAboutRemoteMain(remote, send, lines);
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

export const threadMenuFor =
  (api: LocalApi, ref: ScopedThreadRef, _projectId: ProjectId) =>
  async (
    items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    if (readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope))
      await refreshDesignations(ref.environmentId);
    const extra = banneretThreadMenu(ref);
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
  const extra = banneretThreadMenu(ref);
  if (!extra) return { items, run };
  return {
    // The menu's ids are T3's; the Banneret ids pass through the same runner and are told apart by `handles`.
    items: [...extra.decorate(items), ...extra.items] as ReadonlyArray<
      ContextMenuItem<ThreadActionMenuId>
    >,
    run: (action: ThreadActionMenuId) => (extra.handles(action) ? extra.run(action) : run(action)),
  };
}
