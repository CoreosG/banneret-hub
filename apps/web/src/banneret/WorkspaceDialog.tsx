import { FolderIcon, PlugIcon, UserRoundIcon } from "lucide-react";
import { WorkspaceAccount } from "./WorkspaceAccount";
import { usePrimaryEnvironmentId } from "../state/environments";
import { WorkspacePlugins } from "./SourceSignIns";
import { SoloPlugins } from "./SoloPlugins";
// Banneret Hub: create, rename, delete a workspace and choose its projects; the same dialog hosts
// the Enterprise wizard, the Machines list and Leave.
import type { BanneretWorkspace } from "@t3tools/contracts";
import { useId, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { EnterpriseWizard } from "./EnterpriseWizard";
import { LeavePanel, MachinesPanel } from "./MachinesDialog";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { deleteWorkspace, effectiveWorkspaceId, notSignedInWorkspaces } from "./workspaces.logic";
import {
  chosenRows,
  confirmUnaskedShares,
  ProjectChecklist,
  usePickableProjectGroups,
  withRow,
  WorkspaceKindChoice,
  workspaceIdsOfGroup,
  workspaceWithProjects,
} from "./WorkspaceProjectPicker";
import { useSwitchWorkspace } from "./useSwitchWorkspace";
import {
  currentWorkspaces,
  openWorkspaceDialog,
  saveWorkspaces,
  useAllWorkspaces,
  useWorkspaces,
  useWorkspacesStore,
  type WorkspaceDialogState,
} from "./workspacesStore";

const defaultTarget = { kind: "default" } as const;
const MAX_NAME_LENGTH = 60;

/**
 * Enterprise entries in workspaces.json that no machine has started a sign-in for. Nothing else
 * shows them, so each gets one row here: sign in, or remove it after a confirm. Never automatic.
 */
function NotSignedInRows() {
  const stale = notSignedInWorkspaces(useAllWorkspaces(), useWorkspaces());
  const [confirming, setConfirming] = useState<string | null>(null);
  if (stale.length === 0) return null;
  return (
    <ul aria-label="Not signed in" className="flex flex-col divide-y rounded-md border text-sm">
      {stale.map((workspace) => {
        const asking = confirming === workspace.id;
        return (
          <li
            key={workspace.id}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2"
          >
            <span className="min-w-0 flex-1 truncate">
              {asking
                ? `Remove ${workspace.name} from your workspaces?`
                : `${workspace.name} · Not signed in`}
            </span>
            <span className="flex shrink-0 gap-1.5">
              {asking ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setConfirming(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={() => {
                      setConfirming(null);
                      void saveWorkspaces(
                        deleteWorkspace(workspace, currentWorkspaces(), new Date().toISOString()),
                      );
                    }}
                  >
                    Remove
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      openWorkspaceDialog(
                        workspace.relay
                          ? { kind: "enterprise", origin: workspace.relay.origin }
                          : { kind: "enterprise" },
                      )
                    }
                  >
                    Sign in
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive-outline"
                    onClick={() => setConfirming(workspace.id)}
                  >
                    Remove
                  </Button>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function WorkspaceEditor(props: {
  readonly dialog: Extract<WorkspaceDialogState, { kind: "create" | "manage" }>;
  readonly onClose: () => void;
}) {
  const id = useId();
  const primary = usePrimaryEnvironmentId();
  const workspaces = useWorkspaces();
  const groups = usePickableProjectGroups();
  const switchWorkspace = useSwitchWorkspace();
  const [selectedId, setSelectedId] = useState<string | null>(
    props.dialog.kind === "manage" ? (props.dialog.workspaceId ?? null) : null,
  );
  const editing =
    props.dialog.kind === "manage"
      ? (workspaces.find((workspace) => workspace.id === selectedId) ?? null)
      : null;
  const [draftName, setName] = useState<string | null>(null);
  const name = draftName ?? editing?.name ?? "";
  // Only the rows the person touched: the rest follow the workspaces, also when they load late.
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  /** Rows the person chose to share with this company. */
  const [shared, setShared] = useState<ReadonlySet<string>>(new Set());
  const held = (group: SidebarProjectSnapshot) =>
    editing !== null && workspaceIdsOfGroup(group, workspaces).includes(editing.id);
  const selection = new Set(
    groups
      .filter((group) => changes.get(group.projectKey) ?? held(group))
      .map((group) => group.projectKey),
  );
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const managing = props.dialog.kind === "manage";
  const heldOn = props.dialog.kind === "manage" ? props.dialog.claudeOn : undefined;
  const [section, setSection] = useState<"General" | "Plugins" | "Claude">(
    heldOn ? "Claude" : "General",
  );
  const missing = managing && selectedId !== null && !editing;
  const dirty =
    editing !== null &&
    (name !== editing.name ||
      groups.some((group) => selection.has(group.projectKey) !== held(group)) ||
      shared.size > 0);
  const selectWorkspace = (workspace?: BanneretWorkspace) => {
    setSelectedId(workspace?.id ?? null);
    setName(null);
    setChanges(new Map());
    setShared(new Set());
    setConfirmingDelete(false);
  };

  const [saving, setSaving] = useState(false);
  const trimmedName = name.trim();
  const save = async () => {
    if (trimmedName.length === 0 || (managing && (!editing || section !== "General"))) return;
    const now = new Date().toISOString();
    const workspace: BanneretWorkspace = editing ?? {
      id: randomUUID(),
      name: trimmedName,
      kind: "solo",
      projectKeys: [],
      updatedAt: now,
    };
    const changed = workspaceWithProjects({
      workspaces,
      workspace: { ...workspace, name: trimmedName },
      groups,
      changes,
      shared,
      now,
    });
    const chosen = chosenRows(changes, shared);
    if (!(await confirmUnaskedShares({ workspaces, changed, groups, chosen }))) return;
    setSaving(true);
    await saveWorkspaces(changed);
    // A new workspace becomes active. An edit can take the open chat's project out of the active
    // one, and switching to it again leaves that chat.
    switchWorkspace(
      editing === null
        ? workspace.id
        : effectiveWorkspaceId(useWorkspacesStore.getState().activeId, currentWorkspaces()),
    );
    props.onClose();
  };
  const remove = async () => {
    if (editing === null) return;
    const changed = deleteWorkspace(editing, currentWorkspaces(), new Date().toISOString());
    if (!(await confirmUnaskedShares({ workspaces, changed, groups, chosen: new Set() }))) return;
    setSaving(true);
    await saveWorkspaces(changed);
    switchWorkspace(
      effectiveWorkspaceId(useWorkspacesStore.getState().activeId, currentWorkspaces()),
    );
    props.onClose();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      aria-busy={saving}
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>{managing ? "Manage workspaces" : "New workspace"}</DialogTitle>
        {managing ? (
          <>
            <select
              aria-label="Workspace"
              className="w-full rounded-lg border bg-background px-2 py-2 text-sm font-medium"
              value={selectedId ?? ""}
              disabled={dirty || saving}
              onChange={(event) =>
                selectWorkspace(workspaces.find((w) => w.id === event.target.value))
              }
            >
              {missing && (
                <option disabled value={selectedId}>
                  Workspace unavailable
                </option>
              )}
              <option value="">Default</option>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            {dirty && (
              <p className="text-xs text-muted-foreground">
                Save or cancel edits before switching sections or workspaces.
              </p>
            )}
            <div
              role="group"
              aria-label="Workspace settings"
              className="flex rounded-lg bg-muted p-1"
            >
              {(
                [
                  ["General", FolderIcon],
                  ["Plugins", PlugIcon],
                  ["Claude", UserRoundIcon],
                ] as const
              ).map(([key, Icon]) => (
                <button
                  key={key}
                  type="button"
                  disabled={saving || dirty}
                  aria-pressed={section === key}
                  onClick={() => {
                    setSection(key);
                    setConfirmingDelete(false);
                  }}
                  className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                >
                  <Icon className="size-3.5 max-[360px]:hidden" />
                  {key}
                </button>
              ))}
            </div>
          </>
        ) : (
          <DialogDescription>
            Choose projects for this workspace. Unassigned projects stay in Default.
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogPanel key={JSON.stringify([editing?.id, section])}>
        <div className="flex min-w-0 flex-col gap-4">
          {missing ? (
            <p role="status">
              This workspace is unavailable. Choose another workspace or check your connection.
            </p>
          ) : section === "Claude" ? (
            <WorkspaceAccount workspaceId={editing?.id ?? defaultTarget} heldOn={heldOn} />
          ) : section === "Plugins" ? (
            editing?.relay ? (
              primary ? (
                <WorkspacePlugins environmentId={primary} relayOrigin={editing.relay.origin} />
              ) : (
                <p>Connect to this machine to see company integrations.</p>
              )
            ) : (
              <SoloPlugins workspaceId={editing?.id ?? defaultTarget} />
            )
          ) : managing && !editing ? (
            <>
              <p className="text-sm text-muted-foreground">
                Default shows projects outside your named workspaces. Choose another workspace above
                to change its projects.
              </p>
              <NotSignedInRows />
              {workspaces.length === 0 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openWorkspaceDialog({ kind: "create" })}
                >
                  New workspace…
                </Button>
              )}
            </>
          ) : (
            <>
              {!managing && <WorkspaceKindChoice kind="solo" />}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input
                  id={`${id}-name`}
                  value={name}
                  maxLength={MAX_NAME_LENGTH}
                  autoComplete="off"
                  disabled={saving}
                  autoFocus={!managing}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-sm">Projects</span>
                <ProjectChecklist
                  groups={groups}
                  workspaces={workspaces}
                  editingId={editing?.id ?? null}
                  selection={selection}
                  onToggle={(projectKey, checked) =>
                    setChanges((previous) => new Map(previous).set(projectKey, checked))
                  }
                  shared={shared}
                  onShare={(projectKey, share) =>
                    setShared((previous) => withRow(previous, projectKey, share))
                  }
                />
              </div>

              {editing && <NotSignedInRows />}
              {editing !== null ? (
                <Button
                  className="self-start h-auto whitespace-normal"
                  size="sm"
                  type="button"
                  variant={confirmingDelete ? "destructive" : "destructive-outline"}
                  disabled={saving}
                  onClick={() => (confirmingDelete ? void remove() : setConfirmingDelete(true))}
                >
                  {confirmingDelete ? "Delete and return projects to Default" : "Delete workspace"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter className="max-sm:flex-row max-sm:justify-end">
        <Button type="button" variant="outline" disabled={saving} onClick={props.onClose}>
          {managing && !dirty ? "Done" : "Cancel"}
        </Button>
        {saving ? (
          <span role="status" className="self-center text-sm">
            Saving…
          </span>
        ) : (
          (!managing || (dirty && section === "General")) && (
            <Button type="submit" disabled={saving || trimmedName.length === 0}>
              {managing ? "Save" : "Create workspace"}
            </Button>
          )
        )}
      </DialogFooter>
    </form>
  );
}

function dialogBody(dialog: Exclude<WorkspaceDialogState, null>, close: () => void) {
  switch (dialog.kind) {
    case "create":
    case "manage":
      return (
        <WorkspaceEditor
          key={
            dialog.kind === "manage"
              ? `manage:${dialog.workspaceId}:${dialog.claudeOn ?? ""}`
              : "create"
          }
          dialog={dialog}
          onClose={close}
        />
      );
    case "enterprise":
      return (
        <EnterpriseWizard
          key={JSON.stringify(dialog)}
          selectedId={dialog.environmentId}
          initialOrigin={dialog.origin}
          onClose={close}
        />
      );
    case "machines":
      return <MachinesPanel key={dialog.origin} origin={dialog.origin} onClose={close} />;
    case "leave":
      return (
        <LeavePanel
          switchAccount={dialog.switchAccount === true}
          selectedId={dialog.environmentId}
          key={JSON.stringify(dialog)}
          origin={dialog.origin}
          onClose={close}
        />
      );
  }
}

export function WorkspaceDialog() {
  const dialog = useWorkspacesStore((state) => state.dialog);
  const close = () => openWorkspaceDialog(null);
  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        {dialog !== null ? dialogBody(dialog, close) : null}
      </DialogPopup>
    </Dialog>
  );
}
