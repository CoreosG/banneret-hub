import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";
import { OwnedElsewhere } from "./OwnedElsewhere";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: "memory.preferences",
  label: "banneret:memory-preferences",
});
const write = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: "memory.configure",
  label: "banneret:configure-memory",
});

export function MemoryPreferences({ environmentId, threadId }: ScopedThreadRef) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const state = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, read, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not read memory preferences.");
    return result.value;
  }, [environmentId, threadId].join(":"));
  if (!state.value) return state.error ? <p role="alert">{state.error}</p> : null;
  return (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Memory preferences</summary>
      <form
        className="mt-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          setSaving(true);
          const result = await runAtomCommand(appAtomRegistry, write, {
            environmentId,
            input: {
              threadId,
              folders: String(data.get("folders") ?? "")
                .split("\n")
                .map((v) => v.trim())
                .filter(Boolean),
              watcher: {
                enabled: data.has("watcher"),
                muted: String(data.get("muted") ?? "")
                  .split(/\s+/)
                  .filter(Boolean),
              },
              nudges: data.has("nudges"),
            },
          });
          setSaving(false);
          if (result._tag === "Success") {
            setError("");
          } else setError("Could not save. Check folder paths and reminder settings.");
        }}
      >
        <fieldset disabled={saving} className="grid gap-2">
          <label className="grid gap-1.5">
            Workspace knowledge folders on this machine, one absolute path per line
            <Textarea name="folders" defaultValue={state.value.folders.join("\n")} />
          </label>
          <OwnedElsewhere capabilities={["search"]} />
          <label className="flex items-center gap-2">
            <Switch size="sm" name="nudges" disabled={saving} defaultChecked={state.value.nudges} />
            Find repeated corrections in this orchestrator
          </label>
          <label className="flex items-center gap-2">
            <Switch
              size="sm"
              name="watcher"
              disabled={saving}
              defaultChecked={state.value.watcher?.enabled}
            />
            Rule reminders for this orchestrator
          </label>
          <p className="text-xs text-muted-foreground">
            A memory model from Settings → Memory compares matching activity, Banneret notes and
            excerpts from provider memory. You choose how to resolve possible contradictions.
          </p>
          <label className="grid gap-1.5">
            Muted rule keys, one per line
            <Textarea name="muted" defaultValue={state.value.watcher?.muted.join("\n")} />
          </label>
          <div>
            <Button type="submit" size="sm" variant="outline">
              Save preferences
            </Button>
          </div>
          {error && <p role="alert">{error}</p>}
        </fieldset>
      </form>
    </details>
  );
}
