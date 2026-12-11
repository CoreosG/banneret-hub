// Banneret Hub: the project picker a workspace and the Enterprise wizard share. Each project on each
// connected environment has its own row. Saving shares a project with a company only when the person
// ticked it or chose Share on it.
import {
  repositoryGroupingKeyOf,
  withWorkspaceClaims,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  buildSidebarProjectSnapshots,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useProjects } from "../state/entities";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { readLocalApi } from "../localApi";
import {
  assignProjects,
  newlySharedProjects,
  projectClaimKeys,
  projectIdentityKeys,
  workspaceIdForProject,
  workspaceProjectKey,
} from "./workspaces.logic";
import { openWorkspaceDialog } from "./workspacesStore";

// One row per project, whatever the sidebar's grouping, so each checkout is moved and shared alone.
const ONE_ROW_PER_PROJECT = {
  sidebarProjectGroupingMode: "separate",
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
      settings: ONE_ROW_PER_PROJECT,
      primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
    },
    resolve,
  )
    .filter((group) => !group.isScratch)
    .toSorted(
      (a, b) =>
        a.title.localeCompare(b.title) ||
        a.workspaceRoot.localeCompare(b.workspaceRoot) ||
        a.projectKey.localeCompare(b.projectKey),
    );
}

/** A row's own title, and where it is when another row has the same title or repository. */
export function projectRowText(groups: ReadonlyArray<SidebarProjectSnapshot>) {
  const keysOf = (group: SidebarProjectSnapshot) => [
    `title:${group.title.toLowerCase()}`,
    ...(group.repositoryIdentity
      ? [`repo:${repositoryGroupingKeyOf(group.repositoryIdentity)}`]
      : []),
  ];
  const seen = new Map<string, number>();
  for (const group of groups)
    for (const key of keysOf(group)) seen.set(key, (seen.get(key) ?? 0) + 1);
  return new Map(
    groups.map((group) => {
      const machine = group.memberProjects.find(
        (member) => member.environmentId === group.environmentId,
      )?.environmentLabel;
      const collides = keysOf(group).some((key) => seen.get(key)! > 1);
      return [
        group.projectKey,
        {
          title: group.title,
          where: collides ? `${machine ?? "Unnamed machine"} · ${group.workspaceRoot}` : null,
        },
      ] as const;
    }),
  );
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
 * company hears nothing of them until the person chooses Share on the row.
 */
function foldersShownByRepository(
  group: SidebarProjectSnapshot,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  workspace: BanneretWorkspace,
): ReadonlyArray<string> {
  if (workspace.kind !== "enterprise") return [];
  return group.memberProjects.flatMap((member) => {
    const { folder } = projectClaimKeys(member);
    return workspaceIdForProject(member, workspaces) === workspace.id &&
      !workspace.projectKeys.includes(folder)
      ? [folder]
      : [];
  });
}

export function withRow(
  rows: ReadonlySet<string>,
  row: string,
  present: boolean,
): ReadonlySet<string> {
  const next = new Set(rows);
  if (present) next.add(row);
  else next.delete(row);
  return next;
}

/** The rows a save was asked to claim: ticked, or chosen to share. */
export function chosenRows(
  changes: ReadonlyMap<string, boolean>,
  shared: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set([...shared, ...[...changes].filter(([, ticked]) => ticked).map(([key]) => key)]);
}

/**
 * The records to save. Ticking claims a checkout's folder, and its repository once no checkout of it
 * stays outside; a Solo workspace losing that claim keeps the folders it showed. Unticking releases
 * them. A company claims a folder it shows by repository alone only for a row in `shared`.
 */
export function workspaceWithProjects(input: {
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly workspace: BanneretWorkspace;
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly changes: ReadonlyMap<string, boolean>;
  readonly shared?: ReadonlySet<string>;
  readonly now: string;
}): BanneretWorkspace[] {
  const claimed: string[] = [];
  const taken: string[] = [];
  /** Claim keys of this workspace to set (false) or release (true). */
  const own = new Map<string, boolean>();
  const unticked = new Set<string>();
  const kept = new Set<string>();
  const isMine = (member: SidebarProjectSnapshot["memberProjects"][number]) =>
    workspaceIdForProject(member, input.workspaces) === input.workspace.id;
  /** Repositories with a checkout that does not end up here. */
  const split = new Set(
    input.groups.flatMap((group) =>
      group.memberProjects
        .filter((member) => !(input.changes.get(group.projectKey) ?? isMine(member)))
        .map(workspaceProjectKey),
    ),
  );
  for (const group of input.groups) {
    const ticked = input.changes.get(group.projectKey);
    const held = workspaceIdsOfGroup(group, input.workspaces).includes(input.workspace.id);
    if (ticked !== false && input.shared?.has(group.projectKey)) {
      for (const folder of foldersShownByRepository(group, input.workspaces, input.workspace))
        own.set(folder, false);
    }
    for (const member of group.memberProjects) {
      const key = workspaceProjectKey(member);
      const { folder } = projectClaimKeys(member);
      const mine = isMine(member);
      if (ticked === true && !held) {
        claimed.push(folder);
        if (!split.has(key)) claimed.push(key);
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
  const moved = new Set(taken);
  const members = input.groups.flatMap((group) => group.memberProjects);
  const keptThere = others.map((other) => {
    if (other.kind === "enterprise") return other;
    const folders = members.flatMap((member) => {
      const { folder } = projectClaimKeys(member);
      return !moved.has(folder) &&
        moved.has(workspaceProjectKey(member)) &&
        !other.projectKeys.includes(folder) &&
        workspaceIdForProject(member, input.workspaces) === other.id
        ? [[folder, false] as const]
        : [];
    });
    return folders.length ? withWorkspaceClaims(other, new Map(folders), input.now) : other;
  });
  return [withWorkspaceClaims(workspace!, own, input.now), ...keptThere];
}

/**
 * Asks before a save that would also share a project the person neither ticked nor chose Share on,
 * which happens when it releases the claim that kept that project's owner unclear.
 */
export async function confirmUnaskedShares(input: {
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly changed: ReadonlyArray<BanneretWorkspace>;
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  /** The rows the person ticked or chose Share on. */
  readonly chosen: ReadonlySet<string>;
}): Promise<boolean> {
  const unasked = newlySharedProjects(
    input.groups
      .filter((group) => !input.chosen.has(group.projectKey))
      .flatMap((group) => group.memberProjects),
    input.workspaces,
    input.changed,
  );
  if (unasked.length === 0) return true;
  const lines = unasked.map(
    ({ project, workspace }) =>
      `${project.title} (${project.environmentLabel ?? "Unnamed machine"} · ${project.workspaceRoot}) with ${workspace.name}`,
  );
  return (
    (await readLocalApi()?.dialogs.confirm(`Saving also shares:\n${lines.join("\n")}`)) === true
  );
}

/** One row per project; a row says when saving moves it, and asks before a company gets it. */
export function ProjectChecklist(props: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly editingId: string | null;
  readonly selection: ReadonlySet<string>;
  readonly onToggle: (projectKey: string, checked: boolean) => void;
  readonly shared: ReadonlySet<string>;
  readonly onShare: (projectKey: string, share: boolean) => void;
}) {
  const editing = props.workspaces.find((workspace) => workspace.id === props.editingId);
  if (props.groups.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No projects on your connected environments yet.
      </p>
    );
  }
  const text = projectRowText(props.groups);
  // No scroll box of its own: the dialog panel scrolls the whole list.
  return (
    <div className="rounded-md border">
      {props.groups.map((group) => {
        const { title, where } = text.get(group.projectKey)!;
        const owners = workspaceIdsOfGroup(group, props.workspaces);
        const ownerName =
          props.editingId !== null && owners.includes(props.editingId)
            ? undefined
            : props.workspaces.find((workspace) => workspace.id === owners[0])?.name;
        const unshared =
          editing !== undefined &&
          props.selection.has(group.projectKey) &&
          foldersShownByRepository(group, props.workspaces, editing).length > 0;
        const sharing = props.shared.has(group.projectKey);
        return (
          <div
            key={group.projectKey}
            className="flex items-center gap-2 px-2.5 py-1.5 text-sm not-last:border-b"
          >
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
              <Checkbox
                checked={props.selection.has(group.projectKey)}
                onCheckedChange={(checked) => props.onToggle(group.projectKey, checked)}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{title}</span>
                {where !== null ? (
                  <span className="truncate text-muted-foreground text-xs">{where}</span>
                ) : null}
              </span>
            </label>
            {ownerName !== undefined ? (
              <span className="shrink-0 text-muted-foreground text-xs">Moves from {ownerName}</span>
            ) : unshared ? (
              <>
                <span className="shrink-0 text-muted-foreground text-xs">
                  {sharing ? "Shared when you save" : "Not shared with the company"}
                </span>
                <Button
                  size="xs"
                  type="button"
                  variant="outline"
                  aria-label={`${sharing ? "Do not share" : "Share"} ${title}${where === null ? "" : ` (${where})`}`}
                  onClick={() => props.onShare(group.projectKey, !sharing)}
                >
                  {sharing ? "Undo" : "Share"}
                </Button>
              </>
            ) : where === null && group.remoteEnvironmentLabels.length > 0 ? (
              <span className="shrink-0 truncate text-muted-foreground text-xs">
                {group.remoteEnvironmentLabels.join(", ")}
              </span>
            ) : null}
          </div>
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
