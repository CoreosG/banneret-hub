import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../../config.ts";
import { personalNotesHandler } from "./personalNotes.ts";
import { memorySettingsHandlers } from "./settings.ts";

const layers = ServerConfig.layerTest(process.cwd(), { prefix: "settings-personal-notes-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layers)("Settings Personal notes", (it) => {
  it.effect(
    "manages settled notes without a workspace or thread and refuses an unverified caller",
    () =>
      Effect.gen(function* () {
        const person = personalNotesHandler(Effect.succeed(true));
        const unverified = personalNotesHandler(Effect.succeed(false));
        const add = { kind: "add", noteKind: "rule", text: "Prefer short recaps." } as const;
        expect((yield* Effect.flip(person({ kind: "read" }))).reason).toBe("unavailable");
        yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
        const created = (yield* person(add)).notes[0]!;
        expect(created).toMatchObject({ scope: "personal", kind: "feedback", text: add.text });
        expect((yield* unverified({ kind: "read" })).notes).toEqual([]);
        expect((yield* Effect.flip(unverified(add))).reason).toBe("unavailable");
        const edited = (yield* person({
          kind: "edit",
          key: created.key,
          version: created.version,
          text: "Prefer a one-line recap.",
        })).notes[0]!;
        expect(edited.text).toBe("Prefer a one-line recap.");
        expect(
          yield* Effect.flip(
            person({ kind: "delete", key: created.key, version: created.version }),
          ),
        ).toMatchObject({ reason: "failed" });
        const pinned = (yield* person({ kind: "pin", key: edited.key, version: edited.version }))
          .notes[0]!;
        expect(pinned.trust).toBe("pinned");
        const removed = yield* person({ kind: "delete", key: pinned.key, version: pinned.version });
        expect(removed.notes).toEqual([]);
        const restored = yield* person({ kind: "undo", undoId: removed.deleted!.undoId });
        expect(restored.notes).toEqual([pinned]);
      }),
  );
});
