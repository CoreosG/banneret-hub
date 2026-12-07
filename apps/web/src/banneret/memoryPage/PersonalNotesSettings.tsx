import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PersonalNotesRequest } from "@t3tools/contracts";
import { useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useChatRead } from "../chat/client";
import { MemoryPage } from "./MemoryPage";

const personalNotes = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:personal-memory-notes",
  tag: "memory.personalNotes",
});

export function PersonalNotesSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const granted = useAtomValue(personalNotes.permissionAtom(environmentId));
  const [revision, refresh] = useState(0);
  const call = async (input: PersonalNotesRequest) => {
    const reply = await runAtomCommand(appAtomRegistry, personalNotes, { environmentId, input });
    if (reply._tag !== "Success") throw new Error("Could not manage Personal notes.");
    return reply.value;
  };
  const read = useChatRead(
    async () => (granted ? call({ kind: "read" }) : undefined),
    `${environmentId}:${granted}:${revision}`,
  );
  const mutate = async (input: Exclude<PersonalNotesRequest, { kind: "read" }>) => {
    try {
      return await call(input);
    } finally {
      refresh((n) => n + 1);
    }
  };
  if (!granted || read.value?.person === false)
    return (
      <p className="px-3 text-sm text-muted-foreground">
        Open Memory from a confirmed device to manage your Personal notes.
      </p>
    );
  if (!read.value && !read.error)
    return <p className="px-3 text-sm text-muted-foreground">Reading Personal notes…</p>;
  return (
    <MemoryPage
      title="Personal notes"
      layers={["personal"]}
      view={{
        notes: read.error ? [] : (read.value?.notes ?? []),
        chat: undefined,
        error: read.error,
        writable: !read.error && read.value?.person === true,
        async apply({ key, version }, action) {
          if (action.kind === "edit")
            await mutate({ kind: "edit", key, version, text: action.text });
          else if (action.kind === "pin" || action.kind === "unpin")
            await mutate({ kind: action.kind, key, version });
        },
        async add({ kind, text, pathGlobs }) {
          await mutate({ kind: "add", noteKind: kind, text, pathGlobs });
        },
        async remove({ key, version }) {
          const { deleted } = await mutate({ kind: "delete", key, version });
          if (!deleted) throw new Error("Could not delete the note.");
          return deleted;
        },
        async undo(undoId) {
          await mutate({ kind: "undo", undoId });
        },
      }}
    />
  );
}
