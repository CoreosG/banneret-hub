import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as CursorAgentSdk from "@t3tools/provider-cursor/server/CursorAgentSdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";

import { ServerConfig } from "../../config.ts";
import { answerPolicy, withAnswerTurn } from "../chat/turnPolicy.ts";
import { relayHash } from "../relay/Enrolment.ts";
import { inThread, ORIGIN } from "../sources/company.testkit.ts";
import { writeSavedOwnership } from "../sources/ownership.ts";
import { put, workspacesFilePath } from "../Workspaces.ts";
import { layer } from "./cursor.ts";
import { McpSessionRegistry } from "./session.ts";
import { markCompanyEntry, suppressedCompanyCopies } from "../sources/ownCopies.ts";

const threadId = ThreadId.make("cursor-thread");

function fixture() {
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

  const guarded = layer.pipe(Layer.provide(base), Layer.provideMerge(McpProviderSessions.layer));
  return {
    initial,
    company,
    toolkit,
    plugin,
    openInput,
    openOptions,
    turnOptions,
    opened,
    sent,
    guarded,
  };
}

it.effect("maps only the current thread's plugin servers on open and send", () => {
  const {
    initial,
    company,
    toolkit,
    plugin,
    openInput,
    openOptions,
    turnOptions,
    opened,
    sent,
    guarded,
  } = fixture();
  return Effect.gen(function* () {
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
    yield* sessions.set({
      ...initial,
      soloPlugins: { companyWorkspace: false, pluginCursor: { "banneret-plugin-example": plugin } },
    });
    const agent = yield* runner.open(openInput);
    yield* runner.open({ ...openInput, threadId: ThreadId.make("other-thread") });
    expect(opened).toEqual([
      { ...openOptions, mcpServers: { "banneret-plugin-example": plugin, "t3-code": toolkit } },
      { ...openOptions, local: { settingSources: ["team", "mdm"] }, mcpServers: {} },
    ]);

    const current = { ...plugin, headers: { Authorization: "Bearer current" } };
    yield* sessions.set({
      ...initial,
      authorizationHeader: "Bearer current",
      soloPlugins: {
        companyWorkspace: false,
        pluginCursor: { "banneret-plugin-example": current },
      },
    });
    yield* agent.send({ message: "first turn", options: turnOptions }).pipe(Effect.ignore);
    yield* sessions.clear(threadId);
    yield* agent.send({ message: "second turn", options: openOptions }).pipe(Effect.ignore);
    expect(sent).toEqual([
      { mcpServers: { "banneret-plugin-example": current, "t3-code": toolkit } },
      { ...openOptions, mcpServers: {} },
    ]);

    yield* sessions.set({
      ...initial,
      soloPlugins: { companyWorkspace: true, pluginCursor: { "co-example": company } },
    });
    const withOwnCopy = {
      mcpServers: {
        ...openOptions.mcpServers,
        personal: { type: "stdio" as const, command: "unused" },
      },
    };
    yield* agent.send({ message: "company turn", options: withOwnCopy }).pipe(Effect.ignore);
    // No active-run projection is available. The dispatched message still selects answer tools.
    const { answerTurn } = answerPolicy("agent-ask:example:delivery", {
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: null,
    });
    yield* agent
      .send({ message: "answer turn", options: withOwnCopy })
      .pipe(withAnswerTurn(answerTurn), Effect.ignore);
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
  }).pipe(Effect.provide(guarded));
});

it.live("gives a company chat the folder's AGENTS.md, and no other chat anything", () => {
  const { initial, openInput, guarded } = fixture();
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "cursor-instructions-" });
    yield* fs.writeFileString(`${folder}/AGENTS.md`, "SENTINEL-COMPANY-RULES");
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
    const agent = yield* runner.open({
      ...openInput,
      options: { ...openInput.options, local: { cwd: folder } },
    });
    const read = Effect.suspend(() => agent.instructions!);

    // No session, and a chat run outside the workspace sandbox, which has no workspace flag.
    expect(yield* read).toBeUndefined();
    yield* sessions.set({ ...initial, soloPlugins: {} });
    expect(yield* read).toBeUndefined();
    yield* sessions.set({ ...initial, soloPlugins: { companyWorkspace: false } });
    expect(yield* read).toBeUndefined();
    yield* sessions.set({ ...initial, soloPlugins: { companyWorkspace: true } });
    expect(yield* read).toContain("SENTINEL-COMPANY-RULES");

    // A reopened agent keeps it.
    yield* agent.send({ message: "company turn" }).pipe(Effect.ignore);
    expect(yield* read).toContain("SENTINEL-COMPANY-RULES");
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(guarded, NodeServices.layer)));
});

it.live(
  "suppresses a direct company server when source lookup fails or ownership is unknown",
  () => {
    const { openInput, openOptions, opened, sent, guarded } = fixture();
    return inThread(
      threadId,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const registry = yield* McpSessionRegistry;
        const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        const issue = registry.issue({
          threadId,
          providerInstanceId: ProviderInstanceId.make("cursor"),
        });
        const url = "https://mcp.example.test/tools";
        const cap = { owner: "external", source: "example", title: "Example", prefix: "" } as const;
        yield* put({
          workspaces: [
            {
              id: "company",
              kind: "enterprise",
              name: "Example",
              updatedAt: "2026-01-01T00:00:00Z",
              projectKeys: ["path:sources-test:/project"],
              relay: { origin: ORIGIN, displayName: "Example" },
            },
          ],
        });
        yield* writeSavedOwnership(ORIGIN, {
          key: `${ORIGIN} m_1`,
          owners: { tasks: cap },
          sources: [
            { id: "example", title: "Example", url, prefix: "", provides: ["tasks"], auth: "none" },
          ],
        });
        expect((yield* issue).config.soloPlugins?.pluginCursor).toHaveProperty("co-example");
        const { stateDir } = yield* ServerConfig;
        yield* fs.writeFileString(
          `${stateDir}/banneret/capability-owners/${relayHash(ORIGIN)}.json`,
          "{",
        );
        const options = {
          ...openOptions,
          mcpServers: { duplicate: { type: "http" as const, url } },
        };

        for (const ownership of ["company", "unknown"]) {
          const { config } = yield* issue;
          expect(config.soloPlugins?.companyWorkspace).toBe(true);
          expect(config.soloPlugins?.pluginCursor).toEqual({});
          yield* sessions.set(config);
          const agent = yield* runner.open({ ...openInput, options });
          yield* agent
            .send({ message: ownership, options: { mcpServers: options.mcpServers } })
            .pipe(Effect.ignore);
          yield* fs.writeFileString(yield* workspacesFilePath, "{");
        }

        const expected = {
          mcpServers: {
            "t3-code": {
              type: "http",
              url: "http://localhost/mcp",
              headers: { Authorization: "Bearer session" },
            },
          },
        };
        expect(opened).toEqual(
          Array.from({ length: 2 }, () => ({
            ...expected,
            local: { settingSources: ["team", "mdm"] },
          })),
        );
        expect(sent).toEqual([expected, expected]);
      }).pipe(Effect.provide(guarded)),
    );
  },
);

it.effect(
  "opens a persona's Cursor agent with none of the person's or the folder's settings",
  () => {
    const { initial, toolkit, openInput, opened, guarded } = fixture();
    const persona = ThreadId.make("persona-chat-00000000-0000-4000-8000-000000000000");
    return Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      yield* sessions.set({
        ...initial,
        threadId: persona,
        soloPlugins: { companyWorkspace: true },
      });
      yield* runner.open({ ...openInput, threadId: persona });
      // The SDK reads `.cursor/mcp.json` only with the "project" or "user" source.
      expect(opened[0]?.local?.settingSources).toEqual(["team", "mdm"]);
      expect(opened[0]?.mcpServers).toEqual({ "t3-code": toolkit });
      // Nothing that runs a command or writes a file.
      expect(opened[0]?.tools).toEqual(["read", "grep", "glob", "ls", "mcp"]);
    }).pipe(Effect.scoped, Effect.provide(guarded));
  },
);
