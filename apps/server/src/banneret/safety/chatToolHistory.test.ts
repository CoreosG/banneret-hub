import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import type { OrchestratorV2ScenarioResult } from "../../orchestration-v2/testkit/OrchestratorScenario.ts";
import { AcpRegistryOrchestratorReplayHarness } from "../../orchestration-v2/Adapters/AcpRegistryAdapterV2.testkit.ts";
import { CodexOrchestratorReplayHarness } from "../../orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import { chatToolHistoryInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ClaudeOrchestratorReplayHarness } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.testkit.ts";
import {
  findReplayFixture,
  runReplayFixture,
} from "../../orchestration-v2/testkit/ProviderReplayFixtures.ts";

const fixtureText = ["gh", "p_", "Z".repeat(30)].join("");

function assertPrivateInput(result: OrchestratorV2ScenarioResult, tool: string) {
  const tools = result.domainEvents.flatMap(({ type, payload }) =>
    type === "turn-item.updated" && payload.type === "dynamic_tool" ? [payload] : [],
  );
  const items = tools.filter((item) => item.toolName === tool);
  assert.isNotEmpty(items, `Expected ${tool} in ${tools.map((item) => item.toolName).join(", ")}`);
  if (tool.endsWith("banneret_memory_propose")) {
    for (const item of items) {
      assert.notInclude(JSON.stringify(item), fixtureText);
    }
    assert.isTrue(items.some((item) => JSON.stringify(item.input)?.includes("[redacted]")));
  } else {
    assert.isTrue(items.every((item) => item.input === "[redacted]"));
  }
}

it.effect.each(["banneret_agent_answer", "banneret_chat_progress", "banneret_memory_propose"])(
  "withholds %s arguments from Claude turn history",
  (name) =>
    Effect.gen(function* () {
      const fixture = findReplayFixture("claude_mcp_tool_presentation")!;
      const tool = "mcp__t3-code__" + name;
      yield* runReplayFixture({
        fixtureName: fixture.name,
        buildInput: fixture.buildInput,
        harness: ClaudeOrchestratorReplayHarness,
        driver: {
          ...fixture.providers[0]!,
          assertOutput: (result) => assertPrivateInput(result, tool),
        },
        transformTranscript: (transcript) => ({
          ...transcript,
          entries: transcript.entries.map((entry) => {
            if (entry.type !== "emit_inbound") return entry;
            return {
              ...entry,
              frame: JSON.parse(
                JSON.stringify(entry.frame)
                  .replaceAll("mcp__claude_ai_Firecrawl__firecrawl_scrape", tool)
                  .replaceAll(
                    '"url":"https://example.com","formats":["markdown"]',
                    '"text":' + JSON.stringify(fixtureText),
                  ),
              ),
            };
          }),
        }),
      });
    }).pipe(Effect.provide(NodeCrypto.layerSecureRandom)),
);

it("withholds chat inputs for Codex MCP and dynamic-tool names", () => {
  const input = { text: fixtureText };
  for (const tool of [
    "t3-code.banneret_chat_post",
    "t3-code.banneret_chat_ask",
    "t3-code.banneret_agent_ask",
    "banneret_chat_reply",
    "t3-code.banneret_chat_progress",
    "banneret_chat_progress",
  ]) {
    assert.equal(chatToolHistoryInput(tool, input), "[redacted]");
  }
  assert.strictEqual(chatToolHistoryInput("t3-code.banneret_chat_read", input), input);
});

it.effect.each(["banneret_chat_progress", "banneret_memory_propose"])(
  "withholds %s arguments from Codex turn history",
  (tool) =>
    Effect.gen(function* () {
      const fixture = findReplayFixture("tool_call_workspace_never")!;
      yield* runReplayFixture({
        fixtureName: fixture.name,
        buildInput: fixture.buildInput,
        harness: CodexOrchestratorReplayHarness,
        driver: {
          ...fixture.providers.find((provider) => provider.driver === "codex")!,
          assertOutput: (result) => assertPrivateInput(result, "t3-code." + tool),
        },
        materializeWorkspace: (transcript, workspace) =>
          Effect.succeed({
            ...transcript,
            entries: transcript.entries.map((entry) => {
              if (entry.type !== "expect_outbound" || entry.label !== "turn/start") return entry;
              const frame = entry.frame as { params: { cwd: string } };
              return { ...entry, frame: { ...frame, params: { ...frame.params, cwd: workspace } } };
            }),
          }),
        transformTranscript: (transcript) => ({
          ...transcript,
          entries: transcript.entries.map((entry) => {
            if (entry.type !== "emit_inbound") return entry;
            const frame = entry.frame as {
              params?: { item?: { type: string; id: string; status: string } };
            };
            const item = frame.params?.item;
            if (item?.type !== "commandExecution") return entry;
            return {
              ...entry,
              frame: {
                ...frame,
                params: {
                  ...frame.params,
                  item: {
                    type: "mcpToolCall",
                    id: item.id,
                    status: item.status,
                    server: "t3-code",
                    tool,
                    arguments: { text: fixtureText },
                  },
                },
              },
            };
          }),
        }),
      });
    }).pipe(Effect.provide(NodeCrypto.layerSecureRandom)),
);

it.effect.each(["banneret_chat_reply", "banneret_chat_progress", "banneret_memory_propose"])(
  "withholds %s arguments from ACP turn history",
  (tool) =>
    Effect.gen(function* () {
      const fixture = findReplayFixture("tool_call_read_only")!;
      yield* runReplayFixture({
        fixtureName: fixture.name,
        buildInput: fixture.buildInput,
        harness: AcpRegistryOrchestratorReplayHarness,
        driver: {
          ...fixture.providers.find((provider) => provider.driver === "acpRegistry")!,
          assertOutput: (result) => assertPrivateInput(result, "t3-code." + tool),
        },
        transformTranscript: (transcript) => ({
          ...transcript,
          entries: transcript.entries.map((entry) => {
            if (entry.type !== "emit_inbound" || entry.label !== "tool.package.started")
              return entry;
            const frame = entry.frame as { params: { update: object } };
            return {
              ...entry,
              frame: {
                ...frame,
                params: {
                  ...frame.params,
                  update: {
                    ...frame.params.update,
                    kind: "other",
                    title: "MCP Tool " + tool,
                    rawInput: {
                      ServerName: "t3-code",
                      ToolName: tool,
                      Arguments: { text: fixtureText },
                    },
                  },
                },
              },
            };
          }),
        }),
      });
    }).pipe(Effect.provide(NodeCrypto.layerSecureRandom)),
);
