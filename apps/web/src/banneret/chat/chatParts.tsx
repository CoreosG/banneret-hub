// Banneret Hub: the pieces a chat's row shares between the sidebar, the Chats screen and the
// channel page: its icon, its badge, the pin shortcut and the question before leaving.
import type { ChatConversation, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { HashIcon, LockIcon, MessageSquareIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { isProjectPinShortcut } from "../../components/ProjectPinButton";
import { cn } from "../../lib/utils";

export function ChatIcon({ chat }: { chat: ChatConversation }) {
  const Icon =
    chat.kind === "dm"
      ? MessageSquareIcon
      : chat.access.visibility === "private"
        ? LockIcon
        : HashIcon;
  return <Icon aria-hidden className="size-4 shrink-0" />;
}

/** The count pill of Needs you: blue for a mention or an unread DM, grey for other unread posts. */
export function CountPill(props: { text: string; label: string; mention: boolean }) {
  return (
    <span
      data-chat-badge={props.mention ? "mention" : "unread"}
      className={cn(
        "shrink-0 rounded-full px-1.5 text-xs tabular-nums",
        props.mention ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      <span aria-hidden>{props.text}</span>
      <span className="sr-only">{props.label}</span>
    </span>
  );
}

/**
 * The thread pin shortcut pins a focused chat row. The row carries `data-pin-shortcut`, which
 * keeps the open thread from taking the same key.
 */
export function pinShortcut(
  event: KeyboardEvent,
  keybindings: ResolvedKeybindingsConfig,
  toggle: (() => void) | undefined,
) {
  if (!isProjectPinShortcut(event, keybindings)) return;
  event.preventDefault();
  event.stopPropagation();
  toggle?.();
}

/** Asks before leaving a channel the person could not simply join again. */
export function LeaveConfirm(props: {
  chat: Extract<ChatConversation, { kind: "channel" }> | undefined;
  busy: boolean;
  onCancel: () => void;
  onLeave: () => void;
}) {
  const { chat } = props;
  return (
    <AlertDialog
      open={chat !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave #{chat?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {chat?.access.join === "request"
              ? "To come back you have to ask to join, and a channel manager decides."
              : chat?.access.join === "invite"
                ? "To come back you need an invitation."
                : "You may not be able to join again."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button variant="destructive" disabled={props.busy} onClick={props.onLeave}>
            Leave channel
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
