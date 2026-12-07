import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  type ChannelAction,
  ChatConversations,
  type ChatConversation,
  ChatMembers,
  ChatHandles,
  ChatMentionHandles,
  CHAT_SECRET_NOTICE,
  CHAT_SECRET_PATTERNS_NOTICE,
  SECRET_PATTERNS_UNAVAILABLE,
  SECRET_DETECTED,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useState, useEffect, useEffectEvent } from "react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { connectionAtomRuntime } from "../../connection/runtime";
import { toastManager } from "../../components/ui/toast";
import { useEnrolmentStore, type RelayTarget } from "../enrolmentStore";
import { decodeMessagesPage, decodeThreadPage } from "./lenient";
const decodeChatConversations = Schema.decodeUnknownSync(ChatConversations);
const decodeChatMembers = Schema.decodeUnknownSync(ChatMembers);

/** The refusals `chatRpc` already tells the person about. */
const ANNOUNCED_REFUSALS: ReadonlySet<string> = new Set([
  "role_in_use",
  "role_not_for_outside",
  "role_permission_missing",
  "chat_post_restricted",
  "chat_not_member",
  "chat_invite_restricted",
  "chat_outsiders_not_allowed",
  "chat_manage_restricted",
  "chat_dm_restricted",
  "chat_agent_capped",
  "chat_request_closed",
]);
export const isAnnouncedRefusal = (error: unknown) =>
  ANNOUNCED_REFUSALS.has((error as { code?: string } | null)?.code ?? "");

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:company-chat",
  tag: BANNERET_RELAY_FEED_WS_METHODS.chat,
});
const roleCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:company-roles",
  tag: BANNERET_RELAY_FEED_WS_METHODS.roles,
});
export function chatSecretNotice(code: string | undefined) {
  switch (code) {
    case SECRET_DETECTED:
      return CHAT_SECRET_NOTICE;
    case SECRET_PATTERNS_UNAVAILABLE:
      return CHAT_SECRET_PATTERNS_NOTICE;
  }
}
export const isDefinitiveChatRefusal = (error: unknown) => {
  const refusal = error as { code?: string; definitive?: boolean } | null;
  return refusal?.definitive === true || chatSecretNotice(refusal?.code) !== undefined;
};
export const chatErrorMessage = (error: unknown) =>
  chatSecretNotice((error as { code?: string } | null)?.code) ??
  (error instanceof Error ? error.message : String(error));

export const chatRpc = {
  async run({ environmentId, relayOrigin }: RelayTarget, action: ChannelAction) {
    const result =
      action.kind === "roles"
        ? await runAtomCommand(appAtomRegistry, roleCommand, {
            environmentId,
            input: { relayOrigin, action: action.action },
          })
        : await runAtomCommand(appAtomRegistry, command, {
            environmentId,
            input: { relayOrigin, action },
          });
    if (result._tag !== "Success") throw new Error("Cannot reach this machine.");
    if (!result.value.ok) {
      const { code } = result.value;
      const message = chatSecretNotice(code) ?? result.value.message;
      if (isAnnouncedRefusal({ code })) {
        const login = useEnrolmentStore
          .getState()
          .views[environmentId]?.find((v) => v.relayOrigin === relayOrigin)?.me?.login;
        toastManager.add({
          type: "error",
          title: login ? "Refused for " + login : "Relay refused the change",
          description: message,
        });
      }
      throw Object.assign(new Error(message), { code, definitive: result.value.definitive });
    }
    return result.value.value;
  },
};
export async function conversations(target: RelayTarget) {
  const result = [];
  let cursor: string | null = null;
  do {
    const page = decodeChatConversations(
      await chatRpc.run(target, { kind: "list", ...(cursor ? { cursor } : {}) }),
    );
    result.push(...page.items.filter((c) => c.me.can.read));
    cursor = page.nextCursor;
  } while (cursor);
  return result;
}
export function offersConversation(c: ChatConversation, flags: readonly string[] = []) {
  if (c.kind === "channel")
    return (
      flags.includes("channels") &&
      (c.access.visibility === "public" || flags.includes("private_channels"))
    );
  return (
    flags.includes("dms") &&
    (c.members.length <= 2 || flags.includes("group_dms")) &&
    (!c.members.some((m) => m.kind === "agent") ||
      (flags.includes("agents") && flags.includes("agent_dms")))
  );
}
export function conversationTitle(c: ChatConversation, login?: string) {
  if (c.kind === "channel") return "#" + c.name;
  return c.members
    .flatMap((m) => (m.kind === "agent" ? [m.handle] : m.login === login ? [] : [m.login]))
    .join(", ");
}
export async function replyAuthors(target: RelayTarget, root: string) {
  const page = decodeThreadPage(await chatRpc.run(target, { kind: "replyPreview", id: root }));
  return [
    ...new Set(
      page.items.flatMap((m) => (!m.deleted && m.author.kind === "person" ? [m.author.login] : [])),
    ),
  ];
}
export async function history(
  target: RelayTarget,
  id: string,
  root: string | undefined,
  pages: number,
  readSeq?: number,
  focus?: string,
  lane?: "agents" | "all",
) {
  const items = [];
  let cursor: string | null = null;
  let remaining = pages;
  while (remaining > 0) {
    const extra = cursor ? { cursor } : {};
    if (root) {
      const page = decodeThreadPage(
        await chatRpc.run(target, { kind: "thread", id: root, ...extra }),
      );
      if (page.root.conversationId !== id)
        throw new Error("This thread belongs to another channel.");
      if (!cursor) items.push(page.root);
      items.push(...page.items);
      if (!focus || items.some((m) => m.id === focus)) remaining--;
      cursor = page.nextCursor;
    } else {
      const page = decodeMessagesPage(
        await chatRpc.run(
          target,
          focus
            ? { kind: "around", id, message: focus, ...extra, ...(lane ? { lane } : {}) }
            : { kind: "messages", id, ...extra, ...(lane ? { lane } : {}) },
        ),
      );
      items.push(...page.items);
      cursor = page.nextCursor;
      if (
        focus
          ? items.some((m) => m.id === focus)
          : readSeq === undefined || page.items.some((m) => m.seq <= readSeq)
      )
        remaining--;
    }
    if (!cursor) break;
  }
  return { items: items.sort((a, b) => a.seq - b.seq), more: cursor !== null };
}
export async function channelMembers(target: RelayTarget, id: string) {
  const result = [];
  let cursor: string | null = null;
  do {
    const page = decodeChatMembers(
      await chatRpc.run(target, { kind: "members", id, ...(cursor ? { cursor } : {}) }),
    );
    result.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return result;
}
// A keyed view owns its last good page. Superseded reads cannot publish into it.
export function useChatRead<T>(
  load: (revision: number | string) => Promise<T>,
  revision: number | string,
  missing?: () => void,
) {
  const [state, set] = useState<{ value?: T; error?: string; missing?: boolean }>({});
  const markMissing = useEffectEvent(() => missing?.());
  const fetchCurrent = useEffectEvent(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's change watermark and discards stale reads
  useEffect(() => {
    let current = true;
    void fetchCurrent(revision).then(
      (value) => {
        if (current) set({ value });
      },
      (e) => {
        if (current && e.code === "not_found") {
          set({ missing: true });
          markMissing();
        } else if (current) set((prev) => ({ ...prev, error: String(e.message ?? e) }));
      },
    );
    return () => {
      current = false;
    };
  }, [revision]);
  return state;
}

const decodeHandles = Schema.decodeUnknownSync(ChatHandles);
export async function handles(target: RelayTarget, kind: "handles" | "ownHandles" = "handles") {
  const result = [];
  let cursor: string | null = null;
  do {
    const page = decodeHandles(await chatRpc.run(target, { kind, ...(cursor ? { cursor } : {}) }));
    result.push(
      ...page.items.map((h) => ({
        id: h.id,
        login: h.owner.login + "/" + (h.shortName ?? h.claimName),
        owner: h.owner.login,
        machineId: h.machine.id,
        paused: h.paused,
        lanes: h.lanes ?? [],
      })),
    );
    cursor = page.nextCursor;
  } while (cursor);
  return result;
}

const decodeMentionHandles = Schema.decodeUnknownSync(ChatMentionHandles);
export const mentionHandles = (target: RelayTarget) =>
  pageItems(async (cursor) =>
    decodeMentionHandles(
      await chatRpc.run(target, { kind: "mentionHandles", ...(cursor ? { cursor } : {}) }),
    ),
  );

export async function members(target: RelayTarget, id: string) {
  return (await channelMembers(target, id)).filter((member) => member.kind === "person");
}
export async function pageItems<T>(
  load: (cursor?: string) => Promise<{ items: readonly T[]; nextCursor: string | null }>,
) {
  const result: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await load(cursor);
    result.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return result;
}
