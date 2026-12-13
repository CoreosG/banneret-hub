// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- the fake Claude CLI is a Node child stand-in that exits on a timer.
// A Claude CLI child collects "exit" listeners from Node, the Agent SDK and the adapter, and Node
// warns above ten (MaxListenersExceededWarning). The SDK holds up to four while a session closes,
// and each extra wait for a slow exit adds two, so the adapter keeps its own share to one here.
// The real spawn adds its process-group listener and Node's abort-signal hook on top.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as PortScanner from "../preview/PortScanner.ts";

/** A CLI that answers control requests and, like the real one, exits a moment after stdin ends. */
function fakeCli() {
  const peaks: number[] = [];
  const spawn = (_options: SpawnOptions): SpawnedProcess => {
    const stdin = new NodeStream.PassThrough();
    const stdout = new NodeStream.PassThrough();
    let peak = 0;
    peaks.push(0);
    const index = peaks.length - 1;
    const child = Object.assign(new NodeEvents.EventEmitter(), {
      stdin,
      stdout,
      killed: false,
      exitCode: null as number | null,
      kill: () => {
        setTimeout(() => child.emit("exit", null, "SIGTERM"), 20);
        return true;
      },
    });
    child.on("newListener", (event) => {
      if (event !== "exit") return;
      peak = Math.max(peak, child.listenerCount("exit") + 1);
      peaks[index] = peak;
    });
    let pending = "";
    stdin.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
        const frame = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (frame.type !== "control_request") continue;
        const response = {
          subtype: "success",
          request_id: frame.request_id,
          response:
            frame.request.subtype === "mcp_set_servers"
              ? { added: [], removed: [], errors: {} }
              : {},
        };
        stdout.write(`${JSON.stringify({ type: "control_response", response })}\n`);
      }
    });
    stdin.on("end", () => {
      stdout.end();
      setTimeout(() => child.emit("exit", 0, null), 20);
    });
    return child;
  };
  return { spawn, peaks };
}

const open = (cli: ReturnType<typeof fakeCli>, run: number) =>
  Effect.gen(function* () {
    const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
    return yield* runner.open({
      threadId: ThreadId.make(`thread-exit-listeners-${run}`),
      providerSessionId: ProviderSessionId.make(`provider-session-exit-listeners-${run}`),
      options: {
        ...ClaudeAdapterV2.makeClaudeQueryOptions({
          modelSelection: {
            instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
            model: "claude-sonnet-4-6",
          },
          nativeThreadId: `native-thread-exit-listeners-${run}`,
          title: "Exit listeners",
          resume: false,
          cwd: null,
          environment: { PATH: "/usr/bin" },
          mcpServers: {},
        }),
        pathToClaudeCodeExecutable: "/opt/claude/cli.js",
        spawnClaudeCodeProcess: cli.spawn,
      },
    });
  }).pipe(
    Effect.provide(ClaudeAdapterV2.layerQueryRunner.pipe(Layer.provide(PortScanner.layerTest))),
    Effect.provideService(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

it.effect("each Claude session's child gets one exit listener from the adapter", () =>
  Effect.gen(function* () {
    const cli = fakeCli();
    for (let run = 0; run < 5; run++) {
      const session = yield* open(cli, run);
      yield* session.close;
    }
    assert.lengthOf(cli.peaks, 5);
    for (const peak of cli.peaks) assert.isAtMost(peak, 5);
  }),
);
