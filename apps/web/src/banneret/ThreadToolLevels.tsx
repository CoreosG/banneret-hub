import type { ScopedThreadRef, ToolLevel } from "@t3tools/contracts";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";

const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Read thread tool levels",
  tag: "plugins.levels",
});
const save = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Change thread tool level",
  tag: "plugins.setLevel",
});
export const toolLevelCommands = { list, save };
type Rows = readonly { source: string; level: ToolLevel }[];

export function useThreadToolLevels({ environmentId, threadId }: ScopedThreadRef) {
  const readable = useAtomValue(list.permissionAtom(environmentId));
  const writable = useAtomValue(save.permissionAtom(environmentId));
  const [revision, advance] = useState(0);
  const state = useChatRead(async () => {
    if (!readable) return undefined;
    const result = await runAtomCommand(appAtomRegistry, list, {
      environmentId,
      input: { threadId },
    });
    if (result._tag !== "Success") throw new Error("Could not read thread tool levels.");
    return { revision, rows: result.value };
  }, [environmentId, threadId, readable, revision].join(":"));
  const [saved, setSaved] = useState<{ revision: number; rows: Rows }>();
  const current = saved && saved.revision >= (state.value?.revision ?? 0) ? saved : state.value;
  const refresh = () => advance((value) => value + 1);
  const change = async (source: string, level: ToolLevel) => {
    const result = await runAtomCommand(appAtomRegistry, save, {
      environmentId,
      input: { threadId, source, level },
    });
    if (result._tag !== "Success") throw new Error("Could not save the tool level.");
    setSaved({ revision, rows: result.value });
  };
  return {
    rows: readable ? current?.rows : undefined,
    readError: state.error,
    readable,
    writable,
    refresh,
    change,
  };
}

export function LevelsPanel({
  rows,
  readError,
  writable,
  change,
}: Pick<ReturnType<typeof useThreadToolLevels>, "rows" | "readError" | "writable" | "change">) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <fieldset disabled={busy || !writable} className="grid gap-3 text-sm">
      {rows?.map(({ source, level }) => (
        <label key={source} className="flex justify-between gap-2">
          {source === "banneret" ? "Workspace tools" : source.slice("plugin:".length)}
          <select
            value={level}
            onChange={async (event) => {
              const next = event.currentTarget.value as ToolLevel;
              setBusy(true);
              setError("");
              try {
                await change(source, next);
              } catch {
                setError("Could not save the tool level.");
              }
              setBusy(false);
            }}
          >
            <option value="none">None</option>
            <option value="read">Read</option>
            <option value="read_write">Read and write</option>
          </select>
        </label>
      ))}
      {!rows && !readError && <p role="status">Loading tool levels…</p>}
      <p className="text-muted-foreground">
        Shell and file access follow this thread's permission mode.
      </p>
      {(readError || error) && <p role="alert">{error || readError}</p>}
    </fieldset>
  );
}
