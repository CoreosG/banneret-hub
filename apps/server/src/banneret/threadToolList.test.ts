// A joined company thread, with servers of the person's own that would stand in for the company's.
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ThreadId, type ServerSettings } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { McpServer } from "effect/ai";

import { idleThreadProjection } from "../mcp/McpToolAccess.testkit.ts";
import { listAgentTools, resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import { withoutHubStandIns } from "./companyServerNames.ts";
import { breakFile, inThread, makeHub, shellOf } from "./sources/company.testkit.ts";
import { threadToolList } from "./threadToolList.ts";

const COMPANY = "https://mcp.fixture.test/mcp";
const http = (url: string, enabled = true) => ({
  enabled,
  transport: { type: "http" as const, url, headers: [] },
});
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    "co-fixture-gw": http("https://own.example.test/mcp"),
    "same-address": http(COMPANY),
    "same-address-off": http(COMPANY, false),
    "from-a-variable": http("${COMPANY_URL}"),
    "through-a-bridge": {
      enabled: true,
      transport: { type: "stdio", command: "npx", args: ["mcp-remote", COMPANY], env: [] },
    },
    tracker: http("https://tracker.example.test/mcp"),
  },
};
const names = (servers: ReadonlyArray<{ readonly name: string }>) =>
  servers.map((server) => server.name);

it.effect("lists for a company thread only the servers its sessions get", () => {
  const threadId = ThreadId.make("thread-tool-list");
  return inThread(
    threadId,
    Effect.gen(function* () {
      const hub = yield* makeHub(McpServer.McpServer)({ threadId, url: COMPANY });
      const thread = idleThreadProjection(shellOf(threadId)).thread;
      const all = listAgentTools({
        settings,
        projectId: thread.projectId,
        overrides: undefined,
        providers: [],
      });
      const listed = yield* threadToolList(all, settings, thread);
      expect(names(listed.mcpServers)).toEqual(["tracker"]);

      // The launch leaves the same ones out; it is handed `${VAR}` already filled in.
      const launched = resolveAgentTools(
        {
          ...settings,
          mcpServers: { ...settings.mcpServers, "from-a-variable": http(COMPANY) },
        },
        thread.projectId,
        undefined,
      );
      expect(names(launched.servers)).toContain("same-address");
      expect(names(withoutHubStandIns(launched, yield* hub.issue).servers)).toEqual(["tracker"]);
    }).pipe(Effect.provideService(HostProcess.Environment, { COMPANY_URL: COMPANY })),
  );
});

it.effect("lists none of the person's servers when their company's cannot be looked up", () => {
  const threadId = ThreadId.make("thread-tool-list-unchecked");
  return inThread(
    threadId,
    Effect.gen(function* () {
      yield* makeHub(McpServer.McpServer)({ threadId, url: COMPANY });
      const thread = idleThreadProjection(shellOf(threadId)).thread;
      yield* breakFile("company servers");
      const all = listAgentTools({
        settings,
        projectId: thread.projectId,
        overrides: undefined,
        providers: [],
      });
      expect((yield* threadToolList(all, settings, thread)).mcpServers).toEqual([]);
    }),
  );
});

it.effect("lists none of the person's servers for a persona chat", () => {
  const threadId = ThreadId.make("persona-chat-fixture");
  return inThread(
    threadId,
    Effect.gen(function* () {
      const thread = idleThreadProjection(shellOf(threadId)).thread;
      const all = listAgentTools({
        settings,
        projectId: thread.projectId,
        overrides: undefined,
        providers: [],
      });
      expect((yield* threadToolList(all, settings, thread)).mcpServers).toEqual([]);
    }),
  );
});
