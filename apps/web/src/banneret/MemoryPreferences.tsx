import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEnvironmentSettings } from "../hooks/useSettings";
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
  const generators = useEnvironmentSettings(environmentId).textGenerators;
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
  const generatorItems = Object.entries(generators)
    .filter(([, generator]) => generator.enabled)
    .map(([value, generator]) => ({ value, label: generator.label || generator.baseUrl }));
  if (!state.value) return state.error ? <p role="alert">{state.error}</p> : null;
  const generator = generatorItems.find(({ value }) => value === state.value?.watcher?.generator);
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
                generator: String(data.get("generator") ?? ""),
                model: String(data.get("model") ?? "").trim(),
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
            The selected generator compares matching activity, Banneret notes and excerpts from
            provider memory. You choose how to resolve possible contradictions.
          </p>
          <div className="grid gap-1.5">
            <span>Text generator</span>
            <Select
              name="generator"
              items={generatorItems}
              defaultValue={generator?.value ?? null}
              disabled={saving}
            >
              <SelectTrigger aria-label="Text generator">
                <SelectValue placeholder="Choose a configured text generator" />
              </SelectTrigger>
              <SelectPopup>
                {generatorItems.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <label className="grid gap-1.5">
            Reminder model
            <Input
              name="model"
              maxLength={128}
              defaultValue={state.value.watcher?.model}
              placeholder="Model ID from the generator"
            />
          </label>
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
