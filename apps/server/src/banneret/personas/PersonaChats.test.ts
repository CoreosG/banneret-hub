import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BANNERET_RELAY_FEED_WS_METHODS, type PersonaHubAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { personaRpcHandlers } from "./PersonaChats.ts";

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "banneret-persona-chats-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

/** Only the paths that stop before the relay and the threads are reached. */
const run = (verified: boolean, action: PersonaHubAction) =>
  personaRpcHandlers(Effect.succeed(verified))[BANNERET_RELAY_FEED_WS_METHODS.personas]({
    relayOrigin: "",
    action,
  }) as Effect.Effect<
    { readonly kind: string },
    never,
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
  >;

const propose = (threadId: string): PersonaHubAction => ({
  kind: "proposeMemory",
  threadId,
  text: "Check the changelog links.",
});

it.layer(layer)("persona chat actions", (it) => {
  it.effect("lets only a verified person propose a note or read the proposed ones", () =>
    Effect.gen(function* () {
      expect(yield* run(false, propose("persona-chat-1"))).toEqual({ kind: "forbidden" });
      expect(yield* run(false, { kind: "memoryProposals" })).toEqual({ kind: "forbidden" });
    }),
  );

  it.effect("takes no note from a duty run, or from a thread that is no persona chat", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = path.dirname(yield* workspacesFilePath);
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, "persona-chats.json"),
        JSON.stringify({
          chats: {
            "persona-chat-duty": {
              relayOrigin: "https://relay.example.com",
              personaId: "release-guide",
              personaName: "Release guide",
              folder,
              shared: [],
              duty: true,
            },
          },
        }),
      );
      expect(yield* run(true, propose("persona-chat-duty"))).toEqual({ kind: "unavailable" });
      expect(yield* run(true, propose("some-thread"))).toEqual({ kind: "unavailable" });
    }),
  );
});
