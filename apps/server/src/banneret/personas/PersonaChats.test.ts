import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type PersonaHubAction,
} from "@t3tools/contracts";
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
import type { PersonaDesk } from "../relay/Personas.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { makePersonaAudit, personaRpcHandlers } from "./PersonaChats.ts";
import { savedToolCalls } from "./savedToolCalls.ts";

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

const saveChats = (chats: Record<string, { readonly duty?: boolean }>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = path.dirname(yield* workspacesFilePath);
    const chat = {
      relayOrigin: "https://relay.example.com",
      personaId: "release-guide",
      personaName: "Release guide",
      folder,
      shared: [],
    };
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* fs.writeFileString(
      path.join(folder, "persona-chats.json"),
      JSON.stringify({
        chats: Object.fromEntries(
          Object.entries(chats).map(([id, extra]) => [id, { ...chat, ...extra }]),
        ),
      }),
    );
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
      yield* saveChats({ "persona-chat-duty": { duty: true } });
      expect(yield* run(true, propose("persona-chat-duty"))).toEqual({ kind: "unavailable" });
      expect(yield* run(true, propose("some-thread"))).toEqual({ kind: "unavailable" });
    }),
  );
});

/** What reached the relay's audit log, and whose lineage was read. */
const audited: Array<ReadonlyArray<string>> = [];
const uses = new Set<string>();
const lineageReads: string[] = [];
const auditLayer = Layer.mergeAll(
  Layer.mock(ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.sync(() => {
        lineageReads.push(threadId);
        // Anything named a child was delegated by the persona chat; the rest are their own roots.
        const rootThreadId = threadId.startsWith("child") ? "persona-chat-1" : threadId;
        return { lineage: { rootThreadId } } as unknown as OrchestrationV2ThreadShell;
      }),
  }),
  Layer.mock(BanneretRelayFeed)({
    personaDesk: () =>
      Effect.succeed({
        personal: {
          toolUsed: (chatId: string, tool: string, use: string) =>
            Effect.sync(() => {
              uses.add(use);
              audited.push([chatId, tool]);
            }),
        },
      } as unknown as PersonaDesk),
  }),
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "banneret-persona-audit-" })),
  Layer.provideMerge(NodeServices.layer),
);

const toolCall = (threadId: string, id: string, type: string, status = "completed") =>
  ({
    type: "turn-item.updated",
    threadId: ThreadId.make(threadId),
    payload: { id, type, status },
  }) as unknown as OrchestrationV2DomainEvent;

it.layer(auditLayer)("persona audit", (it) => {
  it.effect("reads back the unsent calls it saved", () =>
    Effect.gen(function* () {
      const session = {
        personaId: "release-guide",
        proof: {
          sessionId: "session-1",
          bundleHash: "a".repeat(64),
          model: { provider: "codex", id: "release-model" },
        },
      };
      const calls = {
        sessions: { "persona-chat-1": session },
        unsent: [
          {
            ...session,
            callId: "call-1",
            calledAt: "2026-01-01T00:00:00.000Z",
            tool: "web_search",
          },
        ],
      };
      const origin = "https://relay.example.com";
      expect(yield* (yield* savedToolCalls(origin)).read).toBeNull();
      yield* (yield* savedToolCalls(origin)).write(calls);
      expect(yield* (yield* savedToolCalls(origin)).read).toEqual(calls);
    }),
  );

  it.effect("records the calls of a chat and of the threads it delegates to, under the chat", () =>
    Effect.gen(function* () {
      yield* saveChats({ "persona-chat-1": {} });
      const audit = yield* makePersonaAudit;
      yield* audit(toolCall("persona-chat-1", "delegation", "subagent"));
      yield* audit(toolCall("child-thread", "search", "web_search", "running"));
      yield* audit(toolCall("child-thread", "search", "web_search"));
      yield* audit(toolCall("child-thread", "search", "web_search"));
      yield* audit(toolCall("child-of-child", "command", "command_execution", "failed"));
      yield* audit(toolCall("someone-else", "other", "command_execution"));
      expect(audited).toEqual([
        ["persona-chat-1", "subagent"],
        ["persona-chat-1", "web_search"],
        ["persona-chat-1", "command_execution"],
      ]);
      // Two threads can give their calls the same item id: they are still two calls.
      yield* audit(toolCall("persona-chat-1", "item_0", "web_search"));
      yield* audit(toolCall("child-thread", "item_0", "web_search"));
      expect(audited).toHaveLength(5);
      expect(uses.size).toBe(5);
      // A thread's lineage is read once.
      yield* audit(toolCall("someone-else", "another", "file_change"));
      expect(lineageReads).toEqual(["child-thread", "child-of-child", "someone-else"]);
    }),
  );
});
