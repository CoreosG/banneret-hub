import { EnvironmentId, ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as CursorAgentSdk from "@t3tools/provider-cursor/server/CursorAgentSdk";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";

import { layer } from "./cursor.ts";
import { markCompanyEntry, suppressedCompanyCopies } from "../sources/ownCopies.ts";

it.effect("maps only the current thread's plugin servers on open and send", () => {
  const threadId = ThreadId.make("cursor-thread");
  const instanceId = ProviderInstanceId.make("cursor");
  const nativeSessionId = ProviderSessionId.make("cursor-session");
  const initial = {
    environmentId: EnvironmentId.make("environment"),
    threadId,
    providerSessionId: "mcp-session",
    providerInstanceId: instanceId,
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader: "Bearer initial",
    browserToolsAvailable: true,
  };
  const toolkit = {
    type: "http" as const,
    url: initial.endpoint,
    headers: { Authorization: initial.authorizationHeader },
  };
  const plugin = {
    ...toolkit,
    url: "http://127.0.0.1:43123/banneret/plugins/example",
  };
  const company = markCompanyEntry(
    { ...toolkit, url: "http://127.0.0.1:43123/banneret/plugins/co-example" },
    { threadId, sourceId: "example", url: "https://tools.example.test/mcp" },
  );
  expect(
    suppressedCompanyCopies({ "co-example": company }, [
      ["my-copy", { url: "https://tools.example.test/mcp/" }],
    ]),
  ).toEqual([{ sourceId: "example", off: true }]);
  let answer = false;
  const openOptions: CursorAgentSdk.CursorAgentSdkOpenInput["options"] = {
    local: { settingSources: ["project", "user", "team", "mdm", "plugins"] },
    mcpServers: { "t3-code": toolkit },
  };
  const turnOptions = {
    mcpServers: { ...openOptions.mcpServers, "banneret-plugin-example": toolkit },
  };
  const openInput: CursorAgentSdk.CursorAgentSdkOpenInput = {
    operation: "create",
    threadId,
    providerSessionId: nativeSessionId,
    options: openOptions,
  };
  const opened: Array<CursorAgentSdk.CursorAgentSdkOpenInput["options"]> = [];
  const sent: Array<CursorAgentSdk.CursorAgentSdkSendInput<never>["options"]> = [];
  const stop = new CursorAgentSdk.CursorAgentSdkRunnerError({
    method: "test",
    cause: "Stop after capturing the call",
  });
  const base = Layer.succeed(CursorAgentSdk.CursorAgentSdkRunner, {
    open: (input) =>
      Effect.sync(() => {
        opened.push(input.options);
        return {
          agentId: "agent",
          listMessages: Effect.succeed([]),
          close: Effect.void,
          send: (turn) =>
            Effect.sync(() => sent.push(turn.options)).pipe(Effect.andThen(Effect.fail(stop))),
        };
      }),
    assertComplete: Effect.void,
  });

  return Effect.gen(function* () {
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
    yield* sessions.set({
      ...initial,
      soloPlugins: { pluginCursor: { "banneret-plugin-example": plugin } },
    });
    const agent = yield* runner.open(openInput);
    yield* runner.open({ ...openInput, threadId: ThreadId.make("other-thread") });
    expect(opened).toEqual([
      { ...openOptions, mcpServers: { "banneret-plugin-example": plugin, "t3-code": toolkit } },
      openOptions,
    ]);

    const current = { ...plugin, headers: { Authorization: "Bearer current" } };
    yield* sessions.set({
      ...initial,
      authorizationHeader: "Bearer current",
      soloPlugins: { pluginCursor: { "banneret-plugin-example": current } },
    });
    yield* agent.send({ message: "first turn", options: turnOptions }).pipe(Effect.ignore);
    yield* sessions.clear(threadId);
    yield* agent.send({ message: "second turn", options: openOptions }).pipe(Effect.ignore);
    expect(sent).toEqual([
      { mcpServers: { "banneret-plugin-example": current, "t3-code": toolkit } },
      openOptions,
    ]);

    const cursorAnswerTurn = Effect.sync(() => answer);
    yield* sessions.set({
      ...initial,
      soloPlugins: { pluginCursor: { "co-example": company }, cursorAnswerTurn },
    });
    const withOwnCopy = {
      mcpServers: {
        ...openOptions.mcpServers,
        personal: { type: "stdio" as const, command: "unused" },
      },
    };
    yield* agent.send({ message: "company turn", options: withOwnCopy }).pipe(Effect.ignore);
    answer = true;
    yield* agent.send({ message: "answer turn", options: withOwnCopy }).pipe(Effect.ignore);
    answer = false;
    yield* agent
      .send({ message: "another company turn", options: withOwnCopy })
      .pipe(Effect.ignore);
    expect(
      opened.slice(2).map((options) => [options.local?.settingSources, options.tools]),
    ).toEqual([
      [["team", "mdm"], undefined],
      [
        ["team", "mdm"],
        ["read", "grep", "glob", "ls", "mcp"],
      ],
      [["team", "mdm"], undefined],
    ]);
    const throughHub = { mcpServers: { "co-example": company, "t3-code": toolkit } };
    expect(sent.slice(2)).toEqual([throughHub, throughHub, throughHub]);
  }).pipe(
    Effect.provide(layer.pipe(Layer.provide(base), Layer.provideMerge(McpProviderSessions.layer))),
  );
});
