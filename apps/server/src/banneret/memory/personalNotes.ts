import { TaskLeaseError, type PersonalNotesRequest } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { workspacesFilePath } from "../Workspaces.ts";
import { personalStoreName } from "./access.ts";
import { newNoteKey } from "./funnel.ts";
import { memoryEnabled } from "./settings.ts";
import { withNotes } from "./store.ts";

export const storedNoteKind = { rule: "feedback", preference: "user", fact: "reference" } as const;

const unavailable = (detail: string) => new TaskLeaseError({ reason: "unavailable", detail });

/** The machine-wide store is independent of every workspace and needs no thread to open it. */
export const personalNotesHandler = (verified: Effect.Effect<boolean>) =>
  Effect.fn("BanneretMemory.personalNotes")(function* (input: PersonalNotesRequest) {
    if (!(yield* verified)) {
      if (input.kind === "read") return { person: false, notes: [], deleted: null };
      return yield* unavailable("Only a person can change Personal notes, from their own device.");
    }
    if (!(yield* memoryEnabled)) return yield* unavailable("Memory is off on this machine.");

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(path.dirname(yield* workspacesFilePath), "memory");
    yield* fs
      .makeDirectory(dir, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(() => unavailable("Could not open Personal notes.")));
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.try({
      try: () =>
        withNotes(
          path.join(dir, personalStoreName),
          "",
          now,
          (store) => {
            const settled = () =>
              store.list(false, true).filter((note) => note.trust !== "proposed");
            let deleted: { undoId: string; expiresAt: number } | null = null;
            switch (input.kind) {
              case "read":
                break;
              case "add":
                if (!input.text.trim()) throw new Error("Write a note first.");
                store.addNote({
                  key: newNoteKey("note"),
                  scope: "personal",
                  text: input.text.trim(),
                  kind: storedNoteKind[input.noteKind],
                  pathGlobs: input.pathGlobs,
                });
                break;
              case "undo":
                store.undoTrash(input.undoId);
                break;
              default:
                if (
                  !settled().some(
                    (note) => note.key === input.key && note.version === input.version,
                  )
                )
                  throw new Error("That note changed since you saw it.");
                if (input.kind === "delete")
                  deleted = store.trashNote(input.key, input.version, newNoteKey("undo"));
                else if (input.kind === "edit")
                  store.review(input.key, input.version, { kind: "edit", text: input.text });
                else store.review(input.key, input.version, { kind: input.kind });
            }
            return { person: true, notes: settled(), deleted };
          },
          undefined,
          true,
          undefined,
          undefined,
          true,
        ),
      catch: () =>
        new TaskLeaseError({
          reason: "failed",
          detail: "Could not complete the Personal note operation. Check the note and try again.",
        }),
    });
  });
