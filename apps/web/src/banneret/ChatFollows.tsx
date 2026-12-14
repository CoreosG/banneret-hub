// Banneret Hub: "What this chat follows", a group in the chat's Memory panel. The files are read
// when the person opens it, and again when a turn ends (an agent may have written one).
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useQuietThreadShell } from "../state/entities";
import {
  isMovedThreadId,
  linkOriginIsFenced,
  type ScopedThreadRef,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { ChatFollowsList } from "./ChatFollowsList";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-chat-follows",
  tag: "memory.chatFollows",
});

export function ChatFollows({
  environmentId,
  threadId,
  working,
  label = "What this chat follows",
}: ScopedThreadRef & { readonly working: boolean | string; readonly label?: string }) {
  const [open, setOpen] = useState(false);
  const state = useChatRead(
    async () => {
      if (!open) return null;
      const result = await runAtomCommand(appAtomRegistry, read, {
        environmentId,
        input: { threadId },
      });
      if (result._tag !== "Success") throw new Error("Could not read what this chat follows.");
      return result.value;
    },
    JSON.stringify([environmentId, threadId, open, working]),
  );
  return (
    <details
      className="rounded-lg border border-border p-3 text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">{label}</summary>
      {state.error ? (
        <p role="alert" className="mt-3">
          {state.error}
        </p>
      ) : state.value ? (
        <ChatFollowsList follows={state.value} />
      ) : open ? (
        <p role="status" className="mt-3 text-muted-foreground">
          Reading…
        </p>
      ) : null}
    </details>
  );
}

/** Never attribute today's files to an earlier provider or expose another machine's thread. */
export function CurrentChatFollows({
  environmentId,
  threadId,
  instance,
}: ScopedThreadRef & { readonly instance?: ProviderInstanceId }) {
  const allowed = useAtomValue(read.permissionAtom(environmentId));
  const thread = useQuietThreadShell({ environmentId, threadId });
  if (
    !allowed ||
    !thread ||
    thread.deletedAt ||
    thread.archivedAt ||
    (instance !== undefined && instance !== thread.providerInstanceId) ||
    (thread.linkOrigin && !(isMovedThreadId(threadId) && !linkOriginIsFenced(thread.linkOrigin)))
  )
    return null;
  return (
    <ChatFollows
      key={JSON.stringify([environmentId, threadId, thread.providerInstanceId])}
      environmentId={environmentId}
      threadId={threadId}
      working={thread.latestRun?.completedAt ?? ""}
      label={
        instance ? "What this chat follows now" : "Instructions and memory for " + thread.title
      }
    />
  );
}
