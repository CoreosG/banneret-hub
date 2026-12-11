// Banneret Hub: where the persona chats made on this machine are listed. The file is written with
// the first chat, so a Hub without it has no thread under a persona.
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { workspacesFilePath } from "../Workspaces.ts";

export const personaChatsPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "persona-chats.json");
});
