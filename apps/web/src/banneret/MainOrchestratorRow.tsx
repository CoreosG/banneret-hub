// Banneret Hub: the sidebar row that opens a person's main orchestrator, in a company workspace and in
// Personal. It reads "Orchestrator" with the thread's title in its tooltip and its status at the end,
// and the thread list below leaves that thread out. With none set it opens the setup card instead of
// making a thread; after "Not now" or "I don't want one" it reads "Set up orchestrator" quietly.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, type CSSProperties, type ReactNode } from "react";
import { CirclePlusIcon, WorkflowIcon } from "lucide-react";

import { canShareWithGuestAtom } from "../components/chat/guestShareAvailability";
import { resolveThreadStatusPill } from "../components/Sidebar.logic";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { contextMenuSourceOf } from "../contextMenuSource";
import { useThreadActionMenu } from "../hooks/useThreadActionMenu";
import { cn } from "../lib/utils";
import { useProject, useQuietThreadShell } from "../state/entities";
import { worksRemotely } from "./agentActivity.logic";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { isInactiveDesignation } from "./OrchestratorMarker";
import { MainOrchestratorElsewhere } from "./OrchestratorElsewhere";
import { openSetupFor } from "./OrchestratorSetup";
import { orchestratorUpdates, selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import { useShowsOrchestrator } from "./sidebarOrchestrators";
import { showOrchestratorWork } from "./orchestratorSurface/surface";
import { scopeOf } from "./threadMenu";

type Shell = NonNullable<ReturnType<typeof useQuietThreadShell>>;

/** Working, Waiting or Needs you, with the dot the thread list uses for the same state. */
export function orchestratorStatus(shell: Shell): { label: string; dotClass: string } {
  const pill = resolveThreadStatusPill({ thread: shell });
  const needsYou =
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest === "approval" ||
    shell.pendingSubagentRequest === "user_input";
  if (needsYou && pill) return { label: "Needs you", dotClass: pill.dotClass };
  const status = shell.runtime?.status;
  const working =
    worksRemotely(shell) ||
    (status === "running" && shell.blockedOnThreadWait !== true) ||
    status === "waiting" ||
    status === "preparing" ||
    status === "starting" ||
    status === "queued";
  if (working && pill) return { label: "Working", dotClass: pill.dotClass };
  return { label: "Waiting", dotClass: "bg-sidebar-muted-foreground" };
}

/**
 * An orchestrator's row, where a right-click opens its thread's menu, as its header title does.
 * The thread list leaves that thread out, so the row is the only place in the sidebar to ask.
 */
export function OrchestratorRowMenu(props: {
  readonly environmentId: EnvironmentId;
  /** Null while the row stands for no thread: there is nothing to open a menu on. */
  readonly threadId: ThreadId | null;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const { environmentId, threadId } = props;
  const threadRef = threadId === null ? null : { environmentId, threadId };
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(thread ? { environmentId, projectId: thread.projectId } : null);
  const { openMenu } = useThreadActionMenu({
    threadRef,
    projectCwd: project?.workspaceRoot ?? null,
    canShareWithGuest: useAtomValue(canShareWithGuestAtom(environmentId)),
  });
  return (
    <div
      className={props.className}
      onContextMenu={(event) => {
        if (threadRef === null) return;
        event.preventDefault();
        openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      }}
    >
      {props.children}
    </div>
  );
}

export function MainOrchestratorRow({ target }: { readonly target: RelayTarget }) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environmentId, relayOrigin } = target;
  const designations = useOrchestrators((state) => state.byRelay[relayKey(target)]);
  const main = designations?.main ?? null;
  const pinned = useQuietThreadShell(main ? { environmentId, threadId: main } : null);
  const shellUnavailable = !pinned || isInactiveDesignation(pinned);
  const shown = main !== null && !shellUnavailable ? main : null;
  useShowsOrchestrator(environmentId, shown);
  const pathname = useLocation({ select: (location) => location.pathname });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server invalidates the slot on mount, reconnect and designation changes
  useEffect(
    () =>
      orchestratorUpdates.subscribe({ environmentId, relayOrigin }, () => {
        void selectOrchestrator({ environmentId, relayOrigin }, { relayOrigin, action: "get" });
      }),
    [environmentId, relayOrigin],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recheck when the local shell becomes unavailable
  useEffect(() => {
    if (main !== null && shellUnavailable)
      void selectOrchestrator({ environmentId, relayOrigin }, { relayOrigin, action: "get" });
  }, [environmentId, relayOrigin, main, shellUnavailable]);

  const away =
    main === null && !designations?.mainOffline
      ? designations?.elsewhere?.find((role) => role.role === "main")
      : undefined;
  if (away) return <MainOrchestratorElsewhere target={target} away={away} />;
  const setUp = main === null && !designations?.mainOffline && designations?.choice !== undefined;
  const Icon = setUp ? CirclePlusIcon : WorkflowIcon;
  const conflict =
    (main !== null || designations?.mainOffline) &&
    designations?.elsewhere?.some((role) => role.role === "main");
  const status = conflict
    ? { label: "Conflict", dotClass: "bg-sidebar-muted-foreground" }
    : designations?.mainOffline
      ? { label: "Offline", dotClass: "bg-sidebar-muted-foreground" }
      : shown !== null && pinned
        ? orchestratorStatus(pinned)
        : null;
  const button = (
    <SidebarMenuButton
      isActive={shown !== null && pathname === `/${environmentId}/${shown}`}
      style={setUp ? undefined : ({ "--sidebar-icon-color": "var(--primary)" } as CSSProperties)}
      onClick={async () => {
        const current = await selectOrchestrator(target, { relayOrigin, action: "get" });
        if (!current) return;
        if (current.main) {
          if (isMobile) setOpenMobile(false);
          showOrchestratorWork({ environmentId, threadId: current.main }, { relayOrigin });
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: current.main },
          });
          return;
        }
        const scope = scopeOf(environmentId, relayOrigin);
        if (scope) openSetupFor(scope);
      }}
    >
      <Icon className={setUp ? "text-muted-foreground" : undefined} />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          setUp ? "text-muted-foreground" : "font-medium text-foreground",
        )}
      >
        {setUp ? "Set up orchestrator" : "Orchestrator"}
      </span>
      {status && (
        <span
          data-testid="orchestrator-status"
          className="inline-flex shrink-0 items-center gap-1.5 font-normal text-muted-foreground text-xs"
        >
          <span aria-hidden className={cn("size-1.5 rounded-full", status.dotClass)} />
          {status.label}
        </span>
      )}
    </SidebarMenuButton>
  );
  return (
    <SidebarMenuItem data-banneret-orchestrator-row className="mb-1">
      <div className="border-sidebar-border border-b pb-1">
        <OrchestratorRowMenu
          environmentId={environmentId}
          threadId={shown}
          className={cn("rounded-md", !setUp && "bg-primary/6")}
        >
          {shown !== null && pinned?.title ? (
            <Tooltip>
              <TooltipTrigger render={button} />
              <TooltipPopup side="right">{pinned.title}</TooltipPopup>
            </Tooltip>
          ) : (
            button
          )}
        </OrchestratorRowMenu>
      </div>
    </SidebarMenuItem>
  );
}
