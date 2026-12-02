import { create } from "zustand";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { memoryThreadKey } from "../memoryCommand";

export const useMemoryPanel = create<Record<string, true>>(() => ({}));

export function setMemoryPanel(thread: ScopedThreadRef, open: boolean) {
  const key = memoryThreadKey(thread);
  useMemoryPanel.setState((current) => {
    if (Boolean(current[key]) === open) return current;
    const next = { ...current };
    if (open) next[key] = true;
    else delete next[key];
    return next;
  }, true);
}

export function focusConversation(from: HTMLElement) {
  from
    .closest("[data-chat-column]")
    ?.querySelector<HTMLElement>('[data-workspace-area="conversation"]')
    ?.focus({ preventScroll: true });
}
