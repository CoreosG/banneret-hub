// Banneret Hub: a chat this workspace owns. A switch never moves a chat another machine's agent
// started (linked), one delegated from elsewhere, or one shared with a guest, even when it sits in
// one of the workspace's projects.
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts";
import { isLinkedThread } from "../linkedThread.ts";

export const isOwnThread = (
  shell: {
    readonly id: string;
    readonly linkOrigin?: OrchestrationV2LinkOrigin | null | undefined;
    readonly delegatedFrom?: unknown;
  },
  record?: { readonly guestShare?: unknown } | undefined,
) => !isLinkedThread(shell) && !shell.delegatedFrom && !record?.guestShare;
