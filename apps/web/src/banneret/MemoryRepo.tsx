import { Button } from "../components/ui/button";
import { useChatRead } from "./chat/client";
import { useState } from "react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-repo",
  tag: "memory.repoSetting",
});
const sync = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:sync-memory",
  tag: "memory.sync",
});

/** "Sync now" for the Git copy beside a thread's notes. Settings → Memory sets the copy up. */
export function MemoryRepo({
  environmentId,
  threadId,
  refresh,
  revision,
}: ScopedThreadRef & { refresh: () => void; revision?: number | undefined }) {
  const setting = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, read, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not read Git copy settings.");
    return result.value;
  }, [environmentId, threadId, revision].join(":"));
  const [message, setStatus] = useState("");
  const status = setting.error || setting.value?.status || message;
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      const result = await runAtomCommand(appAtomRegistry, sync, {
        environmentId,
        input: { threadId },
      });
      setStatus(result._tag === "Success" ? result.value : "Git copy failed.");
      refresh();
    } catch {
      setStatus("Git copy failed.");
    }
    setBusy(false);
  }
  return (
    <fieldset disabled={!setting.value || busy} className="grid min-w-0 gap-2">
      {setting.value?.url ? (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => void submit()}>
            Sync now
          </Button>
        </div>
      ) : null}
      {status && <p role="status">{status}</p>}
    </fieldset>
  );
}
