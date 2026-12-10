import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { useChatRead } from "./chat/client";
import { useState } from "react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { MEMORY_REMOTE_UNCONFIRMED, type ScopedThreadRef } from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { ensureLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-repo",
  tag: "memory.repoSetting",
});
const save = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:configure-memory-repo",
  tag: "memory.setRepo",
});
const sync = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:sync-memory",
  tag: "memory.sync",
});

export function MemoryRepo({
  environmentId,
  threadId,
  refresh,
  revision,
}: ScopedThreadRef & { refresh?: (() => void) | undefined; revision?: number | undefined }) {
  const setting = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, read, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not read Git copy settings.");
    return result.value;
  }, [environmentId, threadId, revision].join(":"));
  const [draftUrl, setUrl] = useState<string>();
  const [draftProjects, setProjects] = useState<boolean>();
  const url = draftUrl ?? setting.value?.url ?? "";
  const projects = draftProjects ?? setting.value?.projects ?? false;
  const [message, setStatus] = useState("");
  const status =
    setting.error ||
    (refresh ? setting.value?.status || message : message || setting.value?.status);
  const [busy, setBusy] = useState(false);
  async function saveSetting() {
    const input = { threadId, url: url.trim(), projects };
    const result = await runAtomCommand(appAtomRegistry, save, { environmentId, input });
    if (result._tag !== "Success" || result.value !== MEMORY_REMOTE_UNCONFIRMED) return result;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      `Is this repository private?\n\nBanneret Hub cannot check who can read ${input.url}. Continue only if it is private: your memory notes will be copied there.`,
    );
    return confirmed
      ? runAtomCommand(appAtomRegistry, save, {
          environmentId,
          input: { ...input, privateConfirmed: true },
        })
      : result;
  }
  async function submit() {
    setBusy(true);
    try {
      const result = refresh
        ? await runAtomCommand(appAtomRegistry, sync, { environmentId, input: { threadId } })
        : await saveSetting();
      setStatus(result._tag === "Success" ? result.value : "Git copy failed.");
      refresh?.();
    } catch {
      setStatus("Git copy failed.");
    }
    setBusy(false);
  }
  return (
    <fieldset disabled={!setting.value || busy} className="grid min-w-0 gap-2">
      {!refresh && (
        <>
          <label className="grid gap-1.5 text-sm font-medium">
            Private Git repository
            <Input value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
          <p className="text-muted-foreground">
            Use a private repository. Copies are unencrypted. Clear the address and save to turn off
            copying.
          </p>
          {setting.value?.enterprise && (
            <label className="flex items-center gap-2">
              <Switch size="sm" disabled={busy} checked={projects} onCheckedChange={setProjects} />
              Include project notes
            </label>
          )}
        </>
      )}
      {(!refresh || url) && (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => void submit()}>
            {refresh ? "Sync now" : "Save Git copy settings"}
          </Button>
        </div>
      )}
      {status && <p role="status">{status}</p>}
    </fieldset>
  );
}
