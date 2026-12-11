// Banneret Hub: the reports a persona duty holds, saved so a restart does not lose them. One file
// per company, readable by this user only: a report can quote local files.
import { PersonaHubHeldReport } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { relayHash } from "../relay/Enrolment.ts";
import type { PersonaRelay } from "../relay/Personas.ts";
import { retryLockedRename } from "../retryLockedRename.ts";
import { workspacesFilePath } from "../Workspaces.ts";

const Outbox = Schema.Struct({
  operatorId: Schema.String,
  reports: Schema.Record(Schema.String, Schema.NullOr(PersonaHubHeldReport)),
});
/** By persona. */
const Saved = Schema.fromJsonString(Schema.Record(Schema.String, Outbox));
const decode = Schema.decodeUnknownEffect(Saved);
const encode = Schema.encodeEffect(Saved);

export const savedDutyReports = Effect.fn("BanneretPersonas.savedReports")(function* (
  relayOrigin: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(path.dirname(yield* workspacesFilePath), "persona-reports");
  const file = path.join(folder, `${relayHash(relayOrigin)}.json`);
  const lock = yield* Semaphore.make(1);
  // A file this build cannot read counts as empty, so the next save replaces it.
  const readAll = Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return {};
    return yield* decode(yield* fs.readFileString(file));
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not read the saved persona reports", error).pipe(
        Effect.as<typeof Saved.Type>({}),
      ),
    ),
  );
  return {
    read: (personaId: string) => Effect.map(readAll, (all) => all[personaId] ?? null),
    // A failed save is logged: the reports are still held, until the next restart.
    write: (personaId, outbox) =>
      lock
        .withPermits(1)(
          Effect.gen(function* () {
            const others = Object.entries(yield* readAll).filter(([id]) => id !== personaId);
            const next = Object.fromEntries(outbox ? [...others, [personaId, outbox]] : others);
            yield* fs.makeDirectory(folder, { recursive: true });
            yield* fs.writeFileString(`${file}.new`, yield* encode(next), { mode: 0o600 });
            yield* retryLockedRename(fs.rename(`${file}.new`, file));
          }),
        )
        .pipe(
          Effect.catch((error) => Effect.logWarning("Could not save the persona reports", error)),
        ),
  } satisfies NonNullable<PersonaRelay["saved"]>;
});
