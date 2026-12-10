// Banneret Hub: the chat list and what changes it, shared by the sidebar, the Chats screen and the
// channel page. The relay holds every pin; nothing is kept on this device.
import type { ChannelAction, ChatConversation } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { create } from "zustand";

import { toastManager } from "../../components/ui/toast";
import { readRelayFeature } from "../featuresStore";
import type { RelayTarget } from "../enrolmentStore";
import type { EnterpriseFeed } from "../useEnterpriseFeed";
import { chatRpc, conversations, isAnnouncedRefusal, useChatRead } from "./client";

// A change made here reloads every view at once, without waiting for the relay's live event.
const useChatEdits = create(() => ({ revision: 0 }));
export const chatsChanged = () =>
  useChatEdits.setState(({ revision }) => ({ revision: revision + 1 }));
export const useChatEditRevision = () => useChatEdits((state) => state.revision);

/**
 * The person's conversations. A failed read keeps the last list and sets `error` until a later one
 * works; `retry` reads again.
 */
export function useChatList(enterprise: EnterpriseFeed, offered = true) {
  const { environmentId, relayOrigin } = enterprise.target;
  const [attempt, retry] = useState(0);
  const edits = useChatEditRevision();
  const list = useChatRead(
    () => (offered ? conversations({ environmentId, relayOrigin }) : Promise.resolve(undefined)),
    [offered, enterprise.feed.chatRevision ?? 0, edits, attempt].join(":"),
  );
  return { ...list, retry: () => retry((n) => n + 1) };
}

/** Whether the relay, or this machine's Hub, is not answering, so lists may be old. */
export const relayOffline = ({ feed }: EnterpriseFeed) =>
  feed.unreachable || (!feed.live && feed.liveSince !== null);

/**
 * One change at a time per chat. Its controls stay disabled while it runs; a refusal changes
 * nothing and says why.
 */
export function useChatActions(target: RelayTarget) {
  const running = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  async function run(id: string, ...actions: ReadonlyArray<ChannelAction>) {
    if (running.current.has(id)) return false;
    running.current.add(id);
    setBusy(new Set(running.current));
    let done = true;
    try {
      for (const action of actions) {
        if (
          (action.kind === "pin" || action.kind === "unpin") &&
          !readRelayFeature(target.environmentId, target.relayOrigin, "pinnedChats")
        )
          continue;
        await chatRpc.run(target, action);
      }
    } catch (error) {
      done = false;
      if (!isAnnouncedRefusal(error))
        toastManager.add({
          type: "error",
          title: "Couldn't change this chat",
          description: error instanceof Error ? error.message : String(error),
        });
    }
    // Also after a failure: the first of two steps may have worked.
    chatsChanged();
    running.current.delete(id);
    setBusy(new Set(running.current));
    return done;
  }
  return {
    isBusy: (id: string) => busy.has(id),
    run,
    togglePin: (chat: ChatConversation) =>
      run(chat.id, { kind: chat.me.pin === undefined ? "pin" : "unpin", id: chat.id }),
    /** Mute keeps the notification level. */
    toggleMute: (chat: ChatConversation) =>
      run(chat.id, {
        kind: "notifications",
        id: chat.id,
        settings: { notify: chat.me.notify, muted: !chat.me.muted },
      }),
    leave: (chat: ChatConversation) => run(chat.id, { kind: "leave", id: chat.id }),
  };
}
export type ChatActions = ReturnType<typeof useChatActions>;
