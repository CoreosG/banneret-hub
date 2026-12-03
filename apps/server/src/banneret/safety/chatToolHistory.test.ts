import { assert, it } from "@effect/vitest";
import type { OrchestratorV2ScenarioResult } from "../../orchestration-v2/testkit/OrchestratorScenario.ts";
import { AcpRegistryOrchestratorReplayHarness } from "../../orchestration-v2/Adapters/AcpRegistryAdapterV2.testkit.ts";
import { chatToolHistoryInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ClaudeOrchestratorReplayHarness } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.testkit.ts";
import {
  findReplayFixture,
  runReplayFixture,
} from "../../orchestration-v2/testkit/ProviderReplayFixtures.ts";

const fixtureText = ["fixture", "0000"].join("-");

function assertPrivateInput(result: OrchestratorV2ScenarioResult, tool: string) {
  const tools = result.domainEvents.flatMap(({ type, payload }) =>
    type === "turn-item.updated" && payload.type === "dynamic_tool" ? [payload] : [],
  );
  const items = tools.filter((item) => item.toolName === tool);
  assert.isNotEmpty(items, `Expected ${tool} in ${tools.map((item) => item.toolName).join(", ")}`);
  assert.isTrue(items.every((item) => item.input === "[redacted]"));
}

it.effect("withholds Banneret chat arguments from Claude turn history", () =>
  Effect.gen(function* () {
    const fixture = findReplayFixture("claude_mcp_tool_presentation")!;
    const tool = "mcp__t3-code__banneret_agent_answer";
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
  }),
);

it("withholds chat inputs for Codex MCP and dynamic-tool names", () => {
  const input = { text: fixtureText };
  for (const tool of [
    "t3-code.banneret_chat_post",
    "t3-code.banneret_chat_ask",
    "t3-code.banneret_agent_ask",
    "banneret_chat_reply",
  ]) {
    assert.equal(chatToolHistoryInput(tool, input), "[redacted]");
  }
  assert.strictEqual(chatToolHistoryInput("t3-code.banneret_chat_read", input), input);
});

it.effect("withholds Banneret chat arguments from ACP turn history", () =>
  Effect.gen(function* () {
    const fixture = findReplayFixture("tool_call_read_only")!;
    const tool = "banneret_chat_reply";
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
          if (entry.type !== "emit_inbound" || entry.label !== "tool.package.started") return entry;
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
  }),
);
