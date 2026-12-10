// Banneret Hub: the project picker a workspace and the Enterprise wizard share. Projects are listed
// once per repository across every connected environment, the key a workspace stores.
import { withWorkspaceClaims, type BanneretWorkspace } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  buildSidebarProjectSnapshots,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useProjects } from "../state/entities";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import {
  assignProjects,
  projectIdentityKeys,
  workspaceIdForProject,
  workspaceProjectKey,
} from "./workspaces.logic";
import { openWorkspaceDialog } from "./workspacesStore";

// Keyed by repository, whatever the sidebar's grouping, so one row is exactly what a workspace stores.
const REPOSITORY_GROUPING = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
} as const;

export function usePickableProjectGroups(): SidebarProjectSnapshot[] {
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environments = useEnvironmentIdentities();
  const resolve = useMessages();
  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label] as const));
  return buildSidebarProjectSnapshots(
    {
      projects,
      groupScratchProjects: true,
      settings: REPOSITORY_GROUPING,
      primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
    },
    resolve,
  )
    .filter((group) => !group.isScratch)
    .toSorted((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Every workspace that holds one of a row's checkouts; checkouts of one repository can differ. */
export function workspaceIdsOfGroup(
  group: SidebarProjectSnapshot,
  workspaces: ReadonlyArray<BanneretWorkspace>,
): ReadonlyArray<string> {
  return [
    ...new Set(
      group.memberProjects.flatMap((member) => workspaceIdForProject(member, workspaces) ?? []),
    ),
  ];
}

/**
 * The folders of a row's checkouts that a company workspace shows by its repository claim alone. The
 * company hears nothing of them until saving the row claims the folders.
 */
function foldersShownByRepository(
  group: SidebarProjectSnapshot,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  workspace: BanneretWorkspace,
): ReadonlyArray<string> {
  if (workspace.kind !== "enterprise") return [];
  return group.memberProjects.flatMap((member) => {
    const folder = workspaceProjectKey({ ...member, repositoryIdentity: null });
    return workspaceIdForProject(member, workspaces) === workspace.id &&
      !workspace.projectKeys.includes(folder)
      ? [folder]
      : [];
  });
}

/**
 * The records to save. Ticking claims each checkout's repository and folder from every other
 * workspace. Unticking releases the folders held here, and the repository once none of it is left.
 * Any other row moves nothing; in a company it claims the folders it shows by repository alone.
 */
export function workspaceWithProjects(input: {
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly workspace: BanneretWorkspace;
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly changes: ReadonlyMap<string, boolean>;
  readonly now: string;
}): BanneretWorkspace[] {
  const claimed: string[] = [];
  const taken: string[] = [];
  /** Claim keys of this workspace to set (false) or release (true). */
  const own = new Map<string, boolean>();
  const unticked = new Set<string>();
  const kept = new Set<string>();
  for (const group of input.groups) {
    const ticked = input.changes.get(group.projectKey);
    const held = workspaceIdsOfGroup(group, input.workspaces).includes(input.workspace.id);
    if (ticked !== false) {
      for (const folder of foldersShownByRepository(group, input.workspaces, input.workspace))
        own.set(folder, false);
    }
    for (const member of group.memberProjects) {
      const key = workspaceProjectKey(member);
      const folder = workspaceProjectKey({ ...member, repositoryIdentity: null });
      const mine = workspaceIdForProject(member, input.workspaces) === input.workspace.id;
      if (ticked === true && !held) {
        claimed.push(key, folder);
        taken.push(...projectIdentityKeys(member));
        kept.add(key);
      } else if (mine && ticked === false) {
        own.set(folder, true);
        unticked.add(key);
      } else if (mine) {
        kept.add(key);
      }
    }
  }
  for (const key of unticked) if (!kept.has(key)) own.set(key, true);
  const [workspace, ...others] = assignProjects({
    workspaces: input.workspaces,
    workspace: input.workspace,
    projectKeys: [...input.workspace.projectKeys, ...claimed],
    claimedKeys: taken,
    now: input.now,
  });
  return [withWorkspaceClaims(workspace!, own, input.now), ...others];
}

/** One row per repository; a row says when saving moves it or first shares it with the company. */
export function ProjectChecklist(props: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly editingId: string | null;
  readonly selection: ReadonlySet<string>;
  readonly onToggle: (projectKey: string, checked: boolean) => void;
}) {
  const editing = props.workspaces.find((workspace) => workspace.id === props.editingId);
  if (props.groups.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No projects on your connected environments yet.
      </p>
    );
  }
  return (
    <div className="max-h-72 overflow-y-auto rounded-md border">
      {props.groups.map((group) => {
        const owners = workspaceIdsOfGroup(group, props.workspaces);
        const ownerName =
          props.editingId !== null && owners.includes(props.editingId)
            ? undefined
            : props.workspaces.find((workspace) => workspace.id === owners[0])?.name;
        const unshared =
          editing !== undefined &&
          props.selection.has(group.projectKey) &&
          foldersShownByRepository(group, props.workspaces, editing).length > 0;
        return (
          <label
            key={group.projectKey}
            className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm not-last:border-b"
          >
            <Checkbox
              checked={props.selection.has(group.projectKey)}
              onCheckedChange={(checked) => props.onToggle(group.projectKey, checked)}
            />
            <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
            {ownerName !== undefined ? (
              <span className="shrink-0 text-muted-foreground text-xs">Moves from {ownerName}</span>
            ) : unshared ? (
              <span className="shrink-0 text-muted-foreground text-xs">
                Not shared with the company until saved
              </span>
            ) : group.remoteEnvironmentLabels.length > 0 ? (
              <span className="shrink-0 truncate text-muted-foreground text-xs">
                {group.remoteEnvironmentLabels.join(", ")}
              </span>
            ) : null}
          </label>
        );
      })}
    </div>
  );
}

/** Solo is plain T3 Code; Enterprise joins this machine to a company relay. */
export function WorkspaceKindChoice(props: { readonly kind: "solo" | "enterprise" }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Workspace type">
      <Button
        size="xs"
        type="button"
        variant={props.kind === "solo" ? "secondary" : "outline"}
        aria-pressed={props.kind === "solo"}
        onClick={
          props.kind === "enterprise" ? () => openWorkspaceDialog({ kind: "create" }) : undefined
        }
      >
        Solo (no company)
      </Button>
      <Button
        size="xs"
        type="button"
        variant={props.kind === "enterprise" ? "secondary" : "outline"}
        aria-pressed={props.kind === "enterprise"}
        onClick={
          props.kind === "solo" ? () => openWorkspaceDialog({ kind: "enterprise" }) : undefined
        }
      >
        Enterprise
      </Button>
    </div>
  );
}
