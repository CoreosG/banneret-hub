import { useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ComponentProps } from "react";
import { ChatHeader as BaseHeader } from "../../components/chat/ChatHeader";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { bannerPauseOrigin, changePause, unsupportedPause, usePauseActions } from "../Pause";
import { LevelsPanel, useThreadToolLevels } from "../ThreadToolLevels";
import { memoryThreadKey, useMemoryAvailability } from "../memoryCommand";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { ThreadWakeSettings } from "./AgentSettings";
import { HeaderActions } from "./headerMenu";
import { focusConversation, setMemoryPanel, useMemoryPanel } from "./memoryPanel";
import { StopMachineDialog } from "./StopMachineDialog";

type HeaderProps = ComponentProps<typeof BaseHeader>;
type DialogKind = "tools" | "wake" | "pause" | "stop";

export function ChatHeader(props: HeaderProps) {
  return props.isServerThread ? (
    <ThreadHeader
      key={JSON.stringify([props.activeThreadEnvironmentId, props.activeThreadId])}
      {...props}
    />
  ) : (
    <BaseHeader {...props} />
  );
}

function ThreadHeader(props: HeaderProps) {
  const thread = { environmentId: props.activeThreadEnvironmentId, threadId: props.activeThreadId };
  const id = thread.environmentId;
  const key = memoryThreadKey(thread);
  const titleGroup = useRef<HTMLDivElement>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [picked, setPicked] = useState("");
  const memory = useMemoryAvailability((state) => Boolean(state.threads[key]));
  const memoryOpen = useMemoryPanel((state) => memory && Boolean(state[key]));
  const tools = useThreadToolLevels(thread);
  const limited = tools.rows?.some(({ level }) => level !== "read_write");
  const enterprise = useEnterpriseFeed();
  const flags = enterprise?.environmentId === id ? enterprise.feed.chatFlags : undefined;
  const wake = flags?.includes("agents")
    ? "thread"
    : flags?.includes("agent_inbox")
      ? "shared"
      : null;
  const navigate = useNavigate();
  const pause = usePauseActions(id, picked);
  const { entry, readable, needsWorkspace, localResume, canChange, disabled, scope, target } =
    pause;
  const paused =
    readable &&
    (entry?.status?.localPaused ||
      target?.paused ||
      (!pause.targets.length && entry?.status?.paused));
  const bannerOrigin =
    bannerPauseOrigin(entry?.status, pause.selected) ??
    (pause.targets.length === 1 ? pause.targets[0]?.relayOrigin : undefined);
  const bannerStops =
    readable &&
    !needsWorkspace &&
    Boolean((entry?.status?.waiting || entry?.status?.paused) && entry.status.running.length) &&
    bannerOrigin === scope.relayOrigin;
  const stop =
    !disabled && readable && entry?.status && (!needsWorkspace || target)
      ? () => void changePause(id, { kind: "stopAll", ...scope })
      : undefined;

  const titleButton = () =>
    titleGroup.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? null;
  const finalFocus = () => (opener?.isConnected ? opener : titleButton());
  const close = () => setDialog(null);
  const open = (kind: DialogKind, trigger?: HTMLElement) => {
    setOpener(trigger ?? null);
    if (kind === "tools") tools.refresh();
    setPicked("");
    setDialog(kind);
  };
  const pauseWork = () => {
    if (canChange && !disabled) {
      close();
      void changePause(id, { kind: "pause", ...scope });
    }
  };

  const settings = [
    ...(memory
      ? [{ id: "header:memory", label: "Memory…", activate: () => setMemoryPanel(thread, true) }]
      : []),
    {
      id: "header:tools",
      label: "Tool access…",
      disabled: !tools.readable,
      activate: () => open("tools"),
    },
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
  const pauseDetail = !entry?.status
    ? "Waiting for pause state"
    : (target?.waiting ?? (pause.unavailable ? unsupportedPause : undefined));
  const machine = [
    ...(!paused
      ? [
          {
            id: "header:pause",
            label: needsWorkspace ? "Pause new work…" : "Pause new work",
            disabled: !readable || disabled || !entry?.status || (!needsWorkspace && !canChange),
            ...(pauseDetail ? { detail: pauseDetail } : {}),
            activate: () => (needsWorkspace ? open("pause") : pauseWork()),
          },
        ]
      : []),
    ...(!bannerStops
      ? [
          {
            id: "header:stop",
            label: "Stop all…",
            destructive: true,
            disabled: !readable || disabled || !entry?.status,
            activate: () => open("stop"),
          },
        ]
      : []),
  ];
  const workspaceChoice = needsWorkspace && (
    <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
      Workspace
      <select value={picked} onChange={(event) => setPicked(event.currentTarget.value)}>
        <option value="">Choose a workspace</option>
        {pause.targets.map(({ relayOrigin, name }) => (
          <option key={relayOrigin} value={relayOrigin}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const hasChips = paused || memoryOpen || limited;

  return (
    <HeaderActions
      value={[
        ...settings.map((item, index) => ({ ...item, separatorBefore: index === 0 })),
        ...machine.map((item, index) => ({ ...item, separatorBefore: index === 0 })),
      ]}
    >
      <div
        ref={titleGroup}
        className={
          hasChips
            ? `flex min-w-0 flex-1 items-center gap-1 [&>div:first-child]:flex-initial [&>div:first-child]:pr-0 ${props.rightPanelOpen ? "pr-10" : "pr-24"}`
            : "contents"
        }
      >
        <BaseHeader {...props} />
        {paused && (
          <Badge
            size="sm"
            variant="warning"
            render={
              <button
                type="button"
                className="[-webkit-app-region:no-drag]"
                disabled={disabled || (!localResume && !canChange)}
              />
            }
            aria-label="Paused. Resume automatic work"
            onClick={() => {
              titleButton()?.focus({ preventScroll: true });
              void changePause(
                id,
                localResume ? { kind: "resumeLocal" } : { kind: "resume", ...scope },
              );
            }}
          >
            Paused
          </Badge>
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
        {limited && (
          <Badge
            size="sm"
            variant="outline"
            render={<button type="button" className="[-webkit-app-region:no-drag]" />}
            aria-label="Tool access limited. Open Tool access"
            aria-haspopup="dialog"
            onClick={(event) => open("tools", event.currentTarget)}
          >
            Tool access
          </Badge>
        )}
      </div>
      <Dialog open={dialog === "tools" && tools.readable} onOpenChange={(next) => !next && close()}>
        <DialogPopup finalFocus={finalFocus} bottomStickOnMobile={false}>
          <DialogHeader>
            <DialogTitle>Tool access</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <LevelsPanel {...tools} />
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Done</DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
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
      <Dialog open={dialog === "pause"} onOpenChange={(next) => !next && close()}>
        <DialogPopup finalFocus={finalFocus} bottomStickOnMobile={false}>
          <DialogHeader>
            <DialogTitle>Pause new work</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {workspaceChoice}
            {pauseDetail && <p role="status">{pauseDetail}</p>}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button disabled={!readable || disabled || !canChange} onClick={pauseWork}>
              Pause new work
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <StopMachineDialog
        open={dialog === "stop"}
        onClose={close}
        stop={stop}
        finalFocus={finalFocus}
      >
        {workspaceChoice}
      </StopMachineDialog>
    </HeaderActions>
  );
}
