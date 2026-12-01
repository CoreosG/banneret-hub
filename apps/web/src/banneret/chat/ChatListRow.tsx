// Banneret Hub: one chat on the Chats screen: its name, one badge, and the actions its tab offers.
import { useAtomValue } from "@effect/atom-react";
import type { ChatConversation } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BellIcon,
  BellOffIcon,
  EllipsisIcon,
  LogOutIcon,
  PinIcon,
  PinOffIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { canMute, canPin, chatTab, leaveRule, rowBadge, type Leaver } from "./chats.logic";
import { ChatIcon, CountPill, pinShortcut } from "./chatParts";
import { conversationTitle } from "./client";
import type { ChatActions } from "./useChats";

type Channel = Extract<ChatConversation, { kind: "channel" }>;

export interface ChatListRowProps {
  readonly chat: ChatConversation;
  readonly flags: ReadonlyArray<string>;
  readonly login: string | undefined;
  readonly me: Leaver | undefined;
  readonly actions: ChatActions;
  readonly onOpen: () => void;
  readonly onLeaveConfirm: (chat: Channel) => void;
  readonly onArchive: (chat: Channel) => void;
}

function AskToJoin({ chat, actions }: { chat: Channel; actions: ChatActions }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const id = useId();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="xs" variant="outline" />}>Ask to join</PopoverTrigger>
      <PopoverPopup align="end" width="md">
        <form
          className="flex flex-col gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const text = note.trim();
            const sent = await actions.run(chat.id, {
              kind: "request",
              id: chat.id,
              ...(text ? { note: text } : {}),
            });
            if (sent) setOpen(false);
          }}
        >
          <PopoverTitle>Ask to join #{chat.name}</PopoverTitle>
          <label htmlFor={id} className="text-muted-foreground text-xs">
            Note for the channel managers (optional)
          </label>
          <Textarea
            id={id}
            rows={3}
            maxLength={200}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="flex justify-end">
            <Button size="sm" type="submit" disabled={actions.isBusy(chat.id)}>
              Send request
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

/** What a channel the person has not joined offers. */
function Entry({ chat, actions }: { chat: Channel; actions: ChatActions }) {
  const busy = actions.isBusy(chat.id);
  const request = chat.me.request;
  if (request)
    return (
      <>
        <span className="text-muted-foreground text-xs">Requested</span>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => void actions.run(chat.id, { kind: "cancelRequest", id: request.id })}
        >
          Cancel request
        </Button>
      </>
    );
  if (chat.me.can.join)
    return (
      <Button
        size="xs"
        variant="outline"
        aria-label={"Join #" + chat.name}
        disabled={busy}
        onClick={() => void actions.run(chat.id, { kind: "join", id: chat.id })}
      >
        Join
      </Button>
    );
  if (chat.me.can.request) return <AskToJoin chat={chat} actions={actions} />;
  return chat.access.join === "invite" ? (
    <span className="text-muted-foreground text-xs">Invite only</span>
  ) : null;
}

function RowMenu(props: ChatListRowProps) {
  const { chat, actions, me } = props;
  if (chat.kind !== "channel") return null;
  const tab = chatTab(chat);
  const mute = canMute(chat);
  const leave = leaveRule(chat, me);
  // A channel the person can only see listed has no settings sheet, so its managers archive it here.
  const archive =
    tab === "browse" && !chat.me.can.read && chat.me.can.manage && !chat.defaultChannel;
  const unarchive = tab === "archived" && chat.me.can.manage;
  if (!mute && leave === "hidden" && !archive && !unarchive) return null;
  const busy = actions.isBusy(chat.id);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={"More actions for #" + chat.name}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {mute && (
          <MenuItem disabled={busy} onClick={() => void actions.toggleMute(chat)}>
            {chat.me.muted ? <BellIcon /> : <BellOffIcon />}
            {chat.me.muted ? "Unmute" : "Mute"}
          </MenuItem>
        )}
        {leave !== "hidden" && (
          <>
            {mute && <MenuSeparator />}
            <MenuItem
              variant="destructive"
              disabled={busy}
              onClick={() =>
                leave === "confirm" ? props.onLeaveConfirm(chat) : void actions.leave(chat)
              }
            >
              <LogOutIcon />
              Leave channel
            </MenuItem>
          </>
        )}
        {archive && (
          <MenuItem disabled={busy} onClick={() => props.onArchive(chat)}>
            <ArchiveIcon />
            Archive channel
          </MenuItem>
        )}
        {unarchive && (
          <MenuItem
            disabled={busy}
            onClick={() =>
              void actions.run(chat.id, {
                kind: "settings",
                id: chat.id,
                patch: { archived: false },
              })
            }
          >
            <ArchiveRestoreIcon />
            Unarchive channel
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function ChatListRow(props: ChatListRowProps) {
  const { chat, flags, actions } = props;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const tab = chatTab(chat);
  const pinned = chat.me.pin !== undefined;
  const pinnable = flags.includes("pins") && (pinned || canPin(chat, flags));
  const toggle = pinnable ? () => void actions.togglePin(chat) : undefined;
  const title = chat.kind === "channel" ? chat.name : conversationTitle(chat, props.login);
  const named = conversationTitle(chat, props.login);
  const subtitle =
    chat.kind === "channel" ? chat.purpose : chat.archived ? "Direct message · read only" : "";
  const badge = rowBadge(chat);
  const text = (
    <>
      <span className="flex max-w-full items-center gap-1.5">
        <span className={cn("truncate text-sm", chat.me.unread > 0 && "font-semibold")}>
          {title}
        </span>
        {chat.me.muted && (
          <BellOffIcon
            aria-label="Muted"
            role="img"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
      </span>
      {subtitle && (
        <span className="max-w-full truncate text-muted-foreground text-xs">{subtitle}</span>
      )}
    </>
  );
  const layout = "flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center";
  return (
    <li
      data-chat-row={chat.id}
      className="group/chat flex min-w-0 items-center gap-3 rounded-lg px-3 py-0.5 hover:bg-accent"
    >
      <span className="text-muted-foreground">
        <ChatIcon chat={chat} />
      </span>
      {chat.me.can.read ? (
        <button
          type="button"
          data-pin-shortcut
          className={cn(
            layout,
            "cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
          onClick={props.onOpen}
          onKeyDown={(event) => pinShortcut(event, keybindings, toggle)}
        >
          {text}
        </button>
      ) : (
        <span className={layout}>{text}</span>
      )}
      <span className="flex shrink-0 items-center gap-2">
        {badge && <CountPill {...badge} />}
        {tab === "browse" && chat.kind === "channel" && <Entry chat={chat} actions={actions} />}
        {tab !== "browse" &&
          flags.includes("pins") &&
          (pinnable ? (
            // A pinned chat always shows its pin; another shows it on hover and focus.
            <span
              className={cn(
                "group/pin flex",
                !pinned &&
                  "opacity-0 focus-within:opacity-100 group-focus-within/chat:opacity-100 group-hover/chat:opacity-100 pointer-coarse:opacity-100",
              )}
            >
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={pinned ? `Unpin ${named} from sidebar` : `Pin ${named} to sidebar`}
                title={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
                disabled={actions.isBusy(chat.id)}
                onClick={toggle}
              >
                {pinned ? (
                  <>
                    <PinIcon className="group-hover/pin:hidden" />
                    <PinOffIcon className="hidden group-hover/pin:block" />
                  </>
                ) : (
                  <PinIcon />
                )}
              </Button>
            </span>
          ) : (
            <span className="size-7 sm:size-6" />
          ))}
        <RowSlot {...props} />
      </span>
    </li>
  );
}

/** Keeps a list's columns in line when a row has no menu. Browse rows end with their button. */
function RowSlot(props: ChatListRowProps) {
  return (
    <span
      className={cn(
        "flex justify-end empty:hidden",
        chatTab(props.chat) !== "browse" && "min-w-7 sm:min-w-6 empty:block",
      )}
    >
      <RowMenu {...props} />
    </span>
  );
}
