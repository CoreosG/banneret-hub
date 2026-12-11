import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type ModelSelection, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as Registry from "../../mcp/McpSessionRegistry.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { McpSessionRegistry } from "../plugins/session.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { personaPreapproved, personaToolAllowed, personaToolVisible } from "./toolAccess.ts";
import { installPersonaTurnGate, personaTurnRefusal } from "./turnGate.ts";

const chat = ThreadId.make("persona-chat-tools");
const ordinary = ThreadId.make("ordinary-thread");
const asThread = (threadId: ThreadId) =>
  Effect.provideService(McpInvocationContext, { thread: { threadId } } as McpInvocationScope);

/** Admits the chat with a bundle that names one reading tool, one writing tool and one of T3's. */
const admit = (duty: boolean) =>
  installPersonaTurnGate(() =>
    Effect.succeed({
      admitted: {
        ...(duty && { duty }),
        personaName: "Release guide",
        bundleHash: "hash",
        tools: new Set(["banneret_chat_read", "banneret_chat_post", "pull_request_merge"]),
      },
    }),
  ).pipe(
    // Asked only once the gate is installed.
    Effect.andThen(
      Effect.suspend(() =>
        personaTurnRefusal({ threadId: chat, modelSelection: {} as ModelSelection }),
      ),
    ),
    Effect.map((refusal) => expect(refusal).toBeNull()),
  );

const REFUSED = [
  "pull_request_merge",
  "pull_request_create",
  "request_secret",
  "delegate_task",
  "create_threads",
  "t3_thread_send",
  "t3_thread_read",
  "t3_project_delete",
  "t3_mcp_server_update",
  "t3_submit_output",
  "schedule_task",
  "preview_act",
  "html_render",
  "banneret_memory_read",
];

it.effect("lets a persona chat use only the short list and its bundle's Banneret tools", () =>
  Effect.gen(function* () {
    yield* admit(false);
    for (const tool of [
      "send_to_user",
      "tool_search",
      "tool_call",
      "banneret_chat_read",
      "banneret_chat_post",
    ])
      expect(personaToolAllowed(chat, tool), tool).toBe(true);
    for (const tool of REFUSED) expect(personaToolAllowed(chat, tool), tool).toBe(false);
    expect(personaPreapproved(chat)).toEqual([
      "mcp__t3-code__send_to_user",
      "mcp__t3-code__tool_search",
      "mcp__t3-code__banneret_chat_read",
    ]);
    expect(personaPreapproved(ordinary)).toBeUndefined();
  }),
);

it.effect("gives a duty run only the bundle tools that read", () =>
  Effect.gen(function* () {
    yield* admit(true);
    expect(personaToolAllowed(chat, "banneret_chat_read")).toBe(true);
    expect(personaToolAllowed(chat, "banneret_chat_post")).toBe(false);
  }),
);

it.effect("hides resources and prompts from a persona thread, and nothing from another", () =>
  Effect.gen(function* () {
    const resource = personaToolVisible({ method: "resources/read", target: "send_to_user" });
    expect(yield* resource.pipe(asThread(chat))).toBe(false);
    expect(yield* resource.pipe(asThread(ordinary))).toBe(true);
    expect(yield* resource).toBe(true);
  }),
);

const toolkit = Toolkit.make(
  Tool.make("send_to_user", { success: Schema.String }),
  Tool.make("request_secret", { success: Schema.String }),
);
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Two stand-in tools behind the real filter.
const server = McpServer.toolkit(toolkit).pipe(
  Layer.provide(
    toolkit.toLayer({
      send_to_user: () => Effect.succeed("shown"),
      request_secret: () => Effect.succeed("asked"),
    }),
  ),
  Layer.merge(McpServer.visibility(personaToolVisible, { global: true })),
  Layer.provideMerge(McpServer.McpServer.layer),
);
const clientInfo = { name: "persona-tools-test", version: "1" };

it.effect("refuses the call itself, however the tool's name was learned", () =>
  Effect.gen(function* () {
    const { callTool } = yield* McpServer.McpServer;
    const call = (name: string, threadId: ThreadId) =>
      callTool({ name, arguments: {} }).pipe(
        asThread(threadId),
        Effect.provideService(McpSchema.McpServerClient, {
          clientId: 1,
          protocolVersion: "2025-06-18",
          clientCapabilities: {},
          clientInfo,
          initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
          getClient: Effect.die("unused"),
        }),
        Effect.map((result) => result.isError !== true),
        Effect.orElseSucceed(() => false),
      );
    expect(yield* call("send_to_user", chat)).toBe(true);
    expect(yield* call("request_secret", chat)).toBe(false);
    expect(yield* call("request_secret", ordinary)).toBe(true);
  }).pipe(Effect.provide(server)),
);

it.effect("issues a persona thread none of the person's MCP servers", () =>
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry.pipe(
      Effect.provideService(Registry.McpSessionRegistry, {
        issue: () =>
          Effect.succeed({
            config: {
              tools: { servers: [{ name: "mine" }], disabledSkills: ["x"], fingerprint: "f" },
            },
          }),
      } as unknown as Registry.McpSessionRegistry["Service"]),
    );
    const servers = (threadId: ThreadId) =>
      Effect.map(
        registry.issue({ threadId } as Registry.McpCredentialRequest),
        ({ config }) => config.tools,
      );
    expect(yield* servers(chat)).toEqual({
      servers: [],
      disabledSkills: ["x"],
      fingerprint: "f",
    });
    expect((yield* servers(ordinary))?.servers).toHaveLength(1);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(BanneretEnrolment)({}),
      ),
    ),
  ),
);
