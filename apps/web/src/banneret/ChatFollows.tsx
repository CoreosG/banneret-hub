// Banneret Hub: "What this chat follows", a group in the chat's Memory panel. The files are read
// when the person opens it, and again when a turn ends (an agent may have written one).
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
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
}: ScopedThreadRef & { readonly working: boolean }) {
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
      <summary className="cursor-pointer font-medium">What this chat follows</summary>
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
