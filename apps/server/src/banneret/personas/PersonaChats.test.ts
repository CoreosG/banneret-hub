import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BANNERET_RELAY_FEED_WS_METHODS, type PersonaHubAction } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { personaRpcHandlers } from "./PersonaChats.ts";

// The mocks answer nothing, so a call that got past its refusal would fail the test.
const layer = Layer.mergeAll(
  Layer.mock(BanneretRelayFeed)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
  SecureRandom.layerWebCrypto,
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(ServerSettingsService)({}),
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "banneret-persona-chats-" })),
  Layer.provideMerge(NodeServices.layer),
);

const run = (verified: boolean, action: PersonaHubAction) =>
  personaRpcHandlers(Effect.succeed(verified))[BANNERET_RELAY_FEED_WS_METHODS.personas]({
    relayOrigin: "",
    action,
  });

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
