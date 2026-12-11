// Banneret Hub: persona tool calls the relay has not recorded yet, saved so a restart does not lose
// them. One file per company, readable by this user only. It holds tool names and relay session
// ids, never a call's input or output.
import { PersonaHubModel } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { relayHash } from "../relay/Enrolment.ts";
import type { PersonaRelay } from "../relay/Personas.ts";
import type { SavedToolCalls } from "../relay/PersonaToolCalls.ts";
import { retryLockedRename } from "../retryLockedRename.ts";
import { workspacesFilePath } from "../Workspaces.ts";

const session = {
  personaId: Schema.String,
  proof: Schema.Struct({
    sessionId: Schema.String,
    bundleHash: Schema.String,
    model: PersonaHubModel,
  }),
};
const Saved = Schema.fromJsonString(
  Schema.Struct({
    sessions: Schema.Record(Schema.String, Schema.Struct(session)),
    unsent: Schema.Array(
      Schema.Struct({
        ...session,
        callId: Schema.String,
        calledAt: Schema.String,
        tool: Schema.String,
      }),
    ),
  }),
);
const decode = Schema.decodeUnknownEffect(Saved);
const encode = Schema.encodeEffect(Saved);

/** The queue reads once and then writes the whole file, one write at a time. */
export const savedToolCalls = Effect.fn("BanneretPersonas.savedToolCalls")(function* (
  relayOrigin: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(path.dirname(yield* workspacesFilePath), "persona-tool-calls");
  const file = path.join(folder, `${relayHash(relayOrigin)}.json`);
  return {
    // A file this build cannot read counts as empty, so the next save replaces it.
    read: Effect.gen(function* () {
      if (!(yield* fs.exists(file))) return null;
      return yield* decode(yield* fs.readFileString(file));
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not read the unsent persona tool calls", error).pipe(
          Effect.as(null),
        ),
      ),
    ),
    // A failed save is logged: the calls are still held, until the next restart.
    write: Effect.fn("BanneretPersonas.saveToolCalls")(
      function* (calls: SavedToolCalls) {
        yield* fs.makeDirectory(folder, { recursive: true });
        yield* fs.writeFileString(`${file}.new`, yield* encode(calls), { mode: 0o600 });
        yield* retryLockedRename(fs.rename(`${file}.new`, file));
      },
      Effect.catch((error) =>
        Effect.logWarning("Could not save the unsent persona tool calls", error),
      ),
    ),
  } satisfies NonNullable<PersonaRelay["toolCalls"]>;
});
