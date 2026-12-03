import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { useMemoryModeRevision } from "./memoryModeRevision";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:read-session-memory-mode",
  tag: "memory.sessionMode",
});

export function MemoryModeNotice({
  environmentId,
  threadId,
  revision,
}: ScopedThreadRef & { revision: string }) {
  const updates = useMemoryModeRevision((state) => state[environmentId] ?? 0);
  const state = useChatRead(
    async () => {
      const result = await runAtomCommand(appAtomRegistry, read, {
        environmentId,
        input: { threadId },
      });
      return result._tag === "Success" ? result.value : null;
    },
    JSON.stringify([environmentId, threadId, updates, revision]),
  );
  const view = state.value;
  const notice =
    view?.session === "unavailable"
      ? (view.sessionReason ?? view.unavailable)
      : view?.mode === "banneret_only" && view.session === "layered"
        ? "This session started in Layered. The new mode applies from its next session."
        : view?.session === "unconfirmed" && view.updatedAt
          ? view.mode === "layered"
            ? "Banneret notes stay, and provider memory resumes from the next session."
            : "The Hub could not confirm that provider memory is off for this session."
          : null;
  return notice ? (
    <p role="status" className="chat-content-lane text-muted-foreground text-xs">
      {notice}
    </p>
  ) : null;
}
