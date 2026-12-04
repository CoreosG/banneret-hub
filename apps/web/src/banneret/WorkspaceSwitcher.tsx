// Banneret Hub: the sidebar brand mark doubles as the workspace switcher.
import { useRouter } from "@tanstack/react-router";
import type { BanneretEnrolmentView, BanneretWorkspace } from "@t3tools/contracts";
import {
  ChevronsUpDownIcon,
  HouseIcon,
  LaptopIcon,
  LayersIcon,
  LogOutIcon,
  PlusIcon,
  Settings2Icon,
  UsersIcon,
} from "lucide-react";
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import { PresencePrompt } from "./offices/OfficeSettings";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import {
  canJoinAgain,
  enrolmentLine,
  type EnrolmentTone,
  joinLine,
  pendingJoins,
} from "./enterprise.logic";
import { useEnrolmentStore, useEnrolmentViews } from "./enrolmentStore";
import { useTrackerLogins, accountMatch } from "./accountIdentity";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { selectWorkspaceTab } from "./tabs/workspaceTabsActions";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useThreadTargetProject } from "./useRouteProject";
import { useScratchOwners } from "./scratchOwnership";
import { useWorkspaceRouteDecision } from "./WorkspacesHost";
import {
  openWorkspaceDialog,
  setActiveWorkspace,
  useWorkspaces,
  useWorkspacesStore,
} from "./workspacesStore";

// Radio values are strings; Personal has no id of its own.
const PERSONAL_VALUE = "";

export function WorkspaceSwitcher(props: {
  /** Upstream's brand-link label, kept on the Home item so the upstream string stays in use. */
  readonly homeLabel: string;
  readonly onBackdrop: boolean;
  /** Below 768 px: the header's own button, named after the workspace, in place of the brand mark. */
  readonly narrow?: boolean;
  readonly children?: ReactNode;
}) {
  const [presenceOpen, showPresence] = useState(false);
  const router = useRouter();
  const navigate = router.navigate;
  const connected = useConnectedEnvironmentIds();
  const environment = usePrimaryEnvironmentId();
  const { shownTarget } = useShownThreadRouteTarget();
  const { targetId } = useWorkspaceRouteDecision(useThreadTargetProject(shownTarget));
  const selectWorkspace = (value: string) => {
    const next = value === PERSONAL_VALUE ? null : value;
    if (shownTarget && targetId !== next) {
      void selectWorkspaceTab(
        router,
        next,
        { primary: environment, connected },
        { homeFallback: true },
      ).catch((error: unknown) => console.error("Could not switch workspace", error));
      return;
    }
    setActiveWorkspace(next);
  };
  const workspaces = useWorkspaces();
  const activeId = effectiveWorkspaceId(
    useWorkspacesStore((state) => state.activeId),
    workspaces,
  );
  const active = workspaces.find((workspace) => workspace.id === activeId) ?? null;
  const activeName = active?.name ?? "Personal";
  // Each Enterprise workspace has its own relay, so its own enrolment on this machine.
  const views = useEnrolmentViews(environment);
  const unreadable = useEnrolmentStore((state) => environment && state.unreadable[environment]);
  const viewOf = (workspace: BanneretWorkspace) =>
    views.find((view) => view.workspaceId === workspace.id) ?? null;
  const enrolment = active === null ? null : viewOf(active);
  const joinedHere = active?.relay !== undefined && enrolment?.state === "configured";
  const enterprise = useEnterpriseFeed();
  const team = enterprise?.feed.team?.value;
  // My presence holds what the company turned on: presence, status and machine sharing. Off: no item.
  const hasOfficeSettings = !!team?.office?.flags.some(
    (f) => f === "presence" || f === "status" || f === "sharing",
  );
  const me = hasOfficeSettings
    ? team?.people.find((p) => p.login === enrolment?.me?.login)
    : undefined;
  const pending = pendingJoins(views, workspaces);
  const ownershipUnreadable = useScratchOwners((state) => Object.keys(state.unreadable).length > 0);

  return (
    <>
      <Menu>
        <SharedTooltipTrigger
          label={activeName}
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label="Switch workspace"
                  aria-description={activeName}
                  data-banneret-switcher={props.narrow ? "narrow" : "sidebar"}
                  className={cn(
                    "relative z-10 flex h-7 min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-1 outline-hidden ring-ring [-webkit-app-region:no-drag] hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset",
                    props.narrow
                      ? "pointer-events-auto w-(--banneret-narrow-switcher-width) px-1.5 text-foreground"
                      : "w-fit shrink md:ml-[var(--workspace-titlebar-content-left)] [&_[data-brand-label]]:hidden",
                    props.onBackdrop ? "text-white hover:bg-white/10" : "text-foreground",
                  )}
                />
              }
            />
          }
        >
          {props.narrow ? <LayersIcon aria-hidden className="size-3.5 shrink-0" /> : props.children}
          <span
            className={cn(
              "min-w-0 truncate text-xs",
              props.narrow ? "hidden text-left sm:block" : "shrink-0 max-w-40",
              props.onBackdrop ? "text-white/70" : "text-muted-foreground",
            )}
          >
            {activeName}
          </span>
          {enrolment?.me?.admission === "outside" && !props.narrow && (
            <span className="rounded bg-info/10 px-1.5 text-xs text-info">
              Outside collaborator
            </span>
          )}
          <ChevronsUpDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0",
              props.onBackdrop ? "text-white/70" : "text-muted-foreground",
            )}
          />
        </SharedTooltipTrigger>
        <MenuPopup align="start" sideOffset={6} className="min-w-56">
          <MenuRadioGroup value={activeId ?? PERSONAL_VALUE} onValueChange={selectWorkspace}>
            <WorkspaceRadioItem value={PERSONAL_VALUE} name="Personal" />
            {workspaces.map((workspace) => (
              <WorkspaceRadioItem
                key={workspace.id}
                value={workspace.id}
                name={workspace.name}
                workspace={workspace}
                enrolment={viewOf(workspace)}
              />
            ))}
          </MenuRadioGroup>
          {unreadable
            ?.filter((id) => !pending.some((view) => view.workspaceId === id))
            .map((id) => {
              const workspace = workspaces.find((entry) => entry.id === id);
              const view = views.find((entry) => entry.workspaceId === id);
              const origin = workspace?.relay?.origin ?? view?.relayOrigin;
              return (
                <MenuItem
                  key={id}
                  onClick={() =>
                    openWorkspaceDialog({
                      kind: "enterprise",
                      ...(origin === undefined ? {} : { origin }),
                    })
                  }
                >
                  <span>
                    {workspace?.name ?? id} · This company's saved join could not be read · Re-join
                  </span>
                </MenuItem>
              );
            })}
          {pending.map((view) => (
            <PendingJoinItem key={view.relayOrigin} view={view} />
          ))}
          {ownershipUnreadable && (
            <MenuItem disabled>
              No project ownership (banneret/scratch-owners.json) could not be read · Its threads
              show in Personal and cannot move until it is repaired
            </MenuItem>
          )}
          {active?.relay !== undefined ? (
            <>
              <MenuSeparator />
              {me && <MenuItem onClick={() => showPresence(true)}>My presence…</MenuItem>}
              {joinedHere && canJoinAgain(enrolment) ? (
                <MenuItem
                  onClick={() =>
                    openWorkspaceDialog(
                      active.relay === undefined
                        ? { kind: "enterprise" }
                        : { kind: "enterprise", origin: active.relay.origin },
                    )
                  }
                >
                  <UsersIcon />
                  Join again…
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() =>
                  active.relay !== undefined &&
                  openWorkspaceDialog({ kind: "machines", origin: active.relay.origin })
                }
              >
                <LaptopIcon />
                Machines…
              </MenuItem>
              {joinedHere ? (
                <MenuItem
                  onClick={() =>
                    active.relay !== undefined &&
                    openWorkspaceDialog({ kind: "leave", origin: active.relay.origin })
                  }
                >
                  <LogOutIcon />
                  Leave…
                </MenuItem>
              ) : (
                <MenuItem
                  onClick={() =>
                    openWorkspaceDialog(
                      active.relay === undefined
                        ? { kind: "enterprise" }
                        : { kind: "enterprise", origin: active.relay.origin },
                    )
                  }
                >
                  <UsersIcon />
                  {enrolment !== null && enrolment.state !== "none"
                    ? "Enrolment…"
                    : "Join on this machine…"}
                </MenuItem>
              )}
            </>
          ) : null}
          <MenuSeparator />
          <MenuItem onClick={() => openWorkspaceDialog({ kind: "create" })}>
            <PlusIcon />
            New workspace…
          </MenuItem>
          <MenuItem onClick={() => openWorkspaceDialog({ kind: "manage", workspaceId: activeId })}>
            <Settings2Icon />
            Manage workspaces
          </MenuItem>
          <MenuSeparator />
          <MenuItem aria-label={props.homeLabel} onClick={() => void navigate({ to: "/" })}>
            <HouseIcon />
            Home
          </MenuItem>
        </MenuPopup>
      </Menu>
      {enterprise && me && (
        <PresencePrompt
          key={JSON.stringify([enterprise.environmentId, enterprise.workspace.id, me.id])}
          enterprise={enterprise}
          person={me}
          open={presenceOpen}
          close={() => showPresence(false)}
        />
      )}
    </>
  );
}

// The active workspace carries a check, as upstream's selection menus do. Picking one closes the
// menu, since the sidebar behind it changes.
const TONE_DOT: Record<EnrolmentTone, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  error: "bg-destructive",
  muted: "bg-muted-foreground/50",
};

/** A join with no workspace yet: its own progress, and a way back to its join screen. */
function PendingJoinItem(props: { readonly view: BanneretEnrolmentView }) {
  const { view } = props;
  const line = joinLine(view);
  return (
    <MenuItem onClick={() => openWorkspaceDialog({ kind: "enterprise", origin: view.relayOrigin })}>
      <span className="flex min-w-0 items-center gap-2">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_DOT[line.tone])} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{view.displayName ?? view.relayOrigin}</span>
          <span className="truncate text-muted-foreground text-xs">{line.text}</span>
        </span>
      </span>
    </MenuItem>
  );
}

function WorkspaceRadioItem(props: {
  readonly value: string;
  readonly name: string;
  readonly workspace?: BanneretWorkspace;
  readonly enrolment?: BanneretEnrolmentView | null;
}) {
  const line =
    props.workspace?.relay !== undefined
      ? enrolmentLine(props.workspace, props.enrolment ?? null)
      : null;
  const primary = usePrimaryEnvironmentId();
  const logins = useTrackerLogins(props.enrolment?.me ? primary : null);
  const mismatch = accountMatch(logins, props.enrolment?.me?.login) === false;
  return (
    <MenuRadioItem value={props.value} closeOnClick>
      <span className="flex min-w-0 items-center gap-2">
        {line !== null ? (
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_DOT[line.tone])} />
        ) : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{props.name}</span>
          {line !== null ? (
            <span className="text-muted-foreground text-xs">
              <span>
                {props.enrolment?.health === "healthy" && props.enrolment.me?.login.trim() ? (
                  <>
                    Signed in as <strong>{props.enrolment.me.login.trim()}</strong>
                    {props.enrolment.me.role.name.trim() && ` · ${props.enrolment.me.role.name}`}
                  </>
                ) : (
                  line.text
                )}
              </span>
              {mismatch && (
                <span className="text-warning">
                  {logins.map((entry) => ` · ${entry.label}: ${entry.login}`).join("")}
                </span>
              )}
            </span>
          ) : null}
        </span>
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
}
