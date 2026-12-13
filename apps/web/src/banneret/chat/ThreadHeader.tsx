import { OutsideChatHeader } from "../OutsideChat";
import { Link, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { BoxIcon } from "lucide-react";
import { useEnrolmentStore } from "../enrolmentStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { SideThreadKind } from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { cn } from "../../lib/utils";
import { newThreadProjectLabel } from "../sidebarProjectSnapshots";
import { linkOriginLabel } from "../linkOriginLabel";
import { ChatHeader as BaseHeader } from "../../components/chat/ChatHeader";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../../components/ui/popover";
import { changePause, pauseDescription, registerPauseChip, usePauseActions } from "../Pause";
import { UsageChip } from "../usageGuard/UsageChip";
import { memoryThreadKey, useMemoryAvailability } from "../memoryCommand";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { ThreadWakeSettings } from "./AgentSettings";
import { HeaderActions } from "./headerMenu";
import { focusConversation, setMemoryPanel, useMemoryPanel } from "./memoryPanel";
import { NeedsYouCount } from "../orchestratorSurface/NeedsYouStrip";
import { OrchestratorIcon } from "../orchestratorSurface/OrchestratorIcon";
import { useOrchestratorRole } from "../orchestratorSurface/role";
import { openOrchestratorSurface } from "../orchestratorSurface/surface";
import { ThreadStopDialog } from "./ThreadStopDialog";
import { EmbeddedThreadTitleButton } from "./EmbeddedThreadTitle";

type HeaderProps = ComponentProps<typeof BaseHeader>;
type DialogKind = "wake" | "stop";

export function ChatHeader({
  activeThreadLinkOrigin,
  hidden = false,
  ...props
}: HeaderProps & { hidden?: boolean }) {
  const project = props.activeProject;
  const title = (
    <BaseHeader
      {...props}
      activeProject={
        project && { ...project, title: newThreadProjectLabel(project.title, project) }
      }
      activeThreadLinkOrigin={linkOriginLabel(
        activeThreadLinkOrigin == null ? null : { label: activeThreadLinkOrigin },
      )}
    />
  );
  if (!props.isServerThread) return title;
  const thread = { environmentId: props.activeThreadEnvironmentId, threadId: props.activeThreadId };
  return (
    <ThreadHeader
      key={memoryThreadKey(thread)}
      thread={thread}
      rightPanelOpen={props.rightPanelOpen}
      hidden={hidden}
    >
      {title}
    </ThreadHeader>
  );
}

export function EmbeddedThreadTitle({
  thread,
  title,
  available = true,
}: {
  thread: ScopedThreadRef;
  title: string;
  available?: boolean;
}) {
  return available ? (
    <ThreadHeader key={memoryThreadKey(thread)} thread={thread} embedded>
      <EmbeddedThreadTitleButton title={title} />
    </ThreadHeader>
  ) : (
    <h2 className="min-w-0 flex-1 truncate text-xs font-medium">{title}</h2>
  );
}

export function embeddedThreadHeader(
  active: {
    environmentId: ScopedThreadRef["environmentId"];
    id: ScopedThreadRef["threadId"];
    title: string;
  },
  kind: SideThreadKind | null,
) {
  if (kind === "side-chat") return null;
  return (
    <header className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1 pl-3">
      <EmbeddedThreadTitle
        thread={{ environmentId: active.environmentId, threadId: active.id }}
        title={
          kind === "subagent" || kind === "provider-subagent"
            ? formatSubagentDisplayTitle(active.title)
            : active.title
        }
      />
    </header>
  );
}

function ThreadHeader({
  thread,
  embedded = false,
  rightPanelOpen = false,
  hidden = false,
  children,
}: {
  thread: ScopedThreadRef;
  embedded?: boolean;
  rightPanelOpen?: boolean;
  hidden?: boolean;
  children: ReactNode;
}) {
  const id = thread.environmentId;
  const key = memoryThreadKey(thread);
  const titleGroup = useRef<HTMLDivElement>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const memory = useMemoryAvailability((state) => Boolean(state.threads[key]));
  const memoryOpen = useMemoryPanel((state) => memory && Boolean(state[key]));
  const enterprise = useEnterpriseFeed();
  const flags = enterprise?.environmentId === id ? enterprise.feed.chatFlags : undefined;
  const wake = flags?.includes("agents")
    ? "thread"
    : flags?.includes("agent_inbox")
      ? "shared"
      : null;
  const navigate = useNavigate();
  const pause = usePauseActions(id);
  const { key: scopeKey, origin, status, paused, canChange, disabled, resume, canResume } = pause;
  const bannerStops = Boolean(
    (status?.waiting || (paused && !pause.noticeDismissed)) && status?.running.length,
  );
  const showPauseChip = paused && !embedded && !hidden;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the visible Resume affordance with the machine banner
  useLayoutEffect(() => {
    if (showPauseChip) return registerPauseChip(scopeKey);
  }, [scopeKey, showPauseChip]);

  const titleButton = () =>
    titleGroup.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? null;
  const finalFocus = () => (opener?.isConnected ? opener : titleButton());
  const pauseFromTitle = useStableCallback(
    () =>
      void changePause(
        id,
        { kind: "pause", ...(origin !== undefined && { relayOrigin: origin }) },
        { opener: titleButton },
      ),
  );
  const close = () => setDialog(null);
  const open = (kind: DialogKind, trigger?: HTMLElement) => {
    setOpener(trigger ?? null);
    setDialog(kind);
  };
  const settings = [
    ...(memory
      ? [{ id: "header:memory", label: "Memory…", activate: () => setMemoryPanel(thread, true) }]
      : []),
    ...(wake
      ? [
          {
            id: "header:wake",
            label: "Wake settings…",
            activate: () =>
              wake === "thread"
                ? open("wake")
                : void navigate({
                    to: "/settings/chat",
                    hash: "agent-wake",
                    hashScrollIntoView: false,
                  }),
          },
        ]
      : []),
  ];
  const machine = pause.enabled
    ? [
        ...(!paused
          ? [
              {
                id: "header:pause",
                label: "Pause all my agents",
                disabled: disabled || !canChange,
                ...(pause.detail ? { detail: pause.detail } : {}),
                activate: pauseFromTitle,
              },
            ]
          : []),
        ...(!bannerStops
          ? [
              {
                id: "header:stop",
                label: "Stop all…",
                destructive: true,
                disabled: disabled || !status,
                activate: () => open("stop"),
              },
            ]
          : []),
      ]
    : [];
  const outside = thread.threadId.startsWith("outside-sandbox-");
  const sandbox =
    useEnrolmentStore((state) => state.machines[id]?.sandbox === true) &&
    !outside &&
    !embedded &&
    !hidden;
  const role = useOrchestratorRole(thread);
  const showOrchestrator = !embedded && !hidden && role !== null;
  const hasChips = outside || showPauseChip || memoryOpen || sandbox || showOrchestrator;

  return (
    <HeaderActions
      value={[
        ...settings.map((item, index) => ({ ...item, separatorBefore: index === 0 })),
        ...machine.map((item, index) => ({ ...item, separatorBefore: index === 0 })),
      ]}
    >
      <div
        ref={titleGroup}
        className={cn(
          embedded || hasChips ? "flex min-w-0 flex-1 items-center gap-1" : "contents",
          !embedded &&
            hasChips && [
              "[&>div:first-child]:flex-initial [&>div:first-child]:pr-0",
              rightPanelOpen ? "pr-10" : "pr-24",
            ],
        )}
      >
        {children}
        {sandbox && (
          <Badge
            size="sm"
            variant="secondary"
            render={
              <Link
                to="/pool"
                aria-label="Sandbox · Open Pool"
                className="[-webkit-app-region:no-drag]"
              />
            }
          >
            <BoxIcon className="size-3" aria-hidden /> Sandbox
          </Badge>
        )}
        {!embedded && !hidden && outside && <OutsideChatHeader thread={thread} />}
        {showOrchestrator && <NeedsYouCount thread={thread} role={role} />}
        {showOrchestrator && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="shrink-0 [-webkit-app-region:no-drag]"
            aria-label="Open Orchestrator surface"
            title="Open Orchestrator surface"
            onClick={() => openOrchestratorSurface(thread, role)}
          >
            <OrchestratorIcon project={role.projectId ? { id: role.projectId } : undefined} />
          </Button>
        )}
        {!embedded && !hidden && <UsageChip thread={thread} />}
        {showPauseChip && (
          <Popover key={scopeKey}>
            <PopoverTrigger
              render={
                <Badge
                  size="sm"
                  variant="warning"
                  render={<button type="button" className="[-webkit-app-region:no-drag]" />}
                />
              }
              disabled={disabled || !canResume}
              aria-label="Your agents are paused"
            >
              <span>
                <span className="max-sm:hidden">Your agents are </span>
                <span className="max-sm:capitalize">paused</span>
              </span>
            </PopoverTrigger>
            <PopoverPopup>
              <PopoverTitle>Automatic work is paused</PopoverTitle>
              {status && origin !== undefined && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {pauseDescription(status, origin, "this machine")}
                </p>
              )}
              <div className="mt-3 flex justify-end">
                <PopoverClose
                  render={<Button size="sm" />}
                  onClick={() => {
                    titleButton()?.focus({ preventScroll: true });
                    void changePause(id, resume, { refreshOrigin: origin });
                  }}
                >
                  Resume
                </PopoverClose>
              </div>
            </PopoverPopup>
          </Popover>
        )}
        {memoryOpen && (
          <Badge
            size="sm"
            variant="secondary"
            render={<button type="button" className="[-webkit-app-region:no-drag]" />}
            aria-label="Memory open. Close Memory"
            onClick={(event) => {
              focusConversation(event.currentTarget);
              setMemoryPanel(thread, false);
            }}
          >
            Memory
          </Badge>
        )}
      </div>
      <Dialog
        open={dialog === "wake" && wake === "thread"}
        onOpenChange={(next) => !next && close()}
      >
        <DialogPopup finalFocus={finalFocus} bottomStickOnMobile={false}>
          <DialogHeader>
            <DialogTitle>Wake settings</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {dialog === "wake" && enterprise && (
              <ThreadWakeSettings
                key={enterprise.target.relayOrigin}
                enterprise={enterprise}
                thread={thread.threadId}
                onClose={close}
              />
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <ThreadStopDialog
        key={scopeKey}
        id={id}
        origin={origin}
        open={pause.enabled && dialog === "stop"}
        onClose={close}
        disabled={disabled || !status}
        finalFocus={finalFocus}
      />
    </HeaderActions>
  );
}
