// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off - a local MCP server stands in for a company plugin.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MEMORY_REMOTE_UNCONFIRMED,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { memoryAccess } from "../memory/access.ts";
import { memorySettingsHandlers } from "../memory/settings.ts";
import { BanneretEnrolment, relayHash } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { put, workspacesFilePath } from "../Workspaces.ts";

const ORIGIN = "https://relay.example.test";
const environmentId = EnvironmentId.make("repo-privacy-test");
const threadId = ThreadId.make("repo-privacy-chat");
const shell = liveThreadShell(threadId);
// Signed in to a company relay that sets no rule against a personal Git copy.
const signedIn = Effect.succeed({ state: "configured", me: { login: "ada" } });
const layers = Layer.mergeAll(
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  Layer.mock(ThreadManagementService)({
    getThreadRecords: () =>
      Effect.succeed(idleThreadProjection(shell) as OrchestrationV2ThreadProjection),
  }),
  Layer.mock(ProjectService)({
    getShell: () =>
      Effect.succeedSome({
        workspaceRoot: "/project",
        repositoryIdentity: null,
      } as OrchestrationProjectShell),
  }),
  Layer.succeed(BanneretEnrolment, {
    ...BanneretEnrolment.defaultValue(),
    status: () => signedIn,
    relay: () =>
      Effect.succeed({
        status: signedIn,
        signedGet: () => Effect.succeed({ status: 200, body: {} }),
        secretScanner: Effect.fail("not served"),
      }),
  } as never),
  Layer.mock(BanneretRelayFeed)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "repo-privacy-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

/** A fake repository access plugin that knows one private and one public repository. */
const plugin = Effect.gen(function* () {
  const state = { offers: ["repoaccess_is_private"], urls: [] as string[] };
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const server = NodeHttp.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (rpc.id === undefined) return void response.writeHead(202).end();
        let result: object = { protocolVersion: "2025-06-18", capabilities: {} };
        if (rpc.method === "tools/list") result = { tools: state.offers.map((name) => ({ name })) };
        if (rpc.method === "tools/call") {
          const url = String(rpc.params.arguments.url);
          state.urls.push(url);
          const answer = url.endsWith("/hidden") ? true : url.endsWith("/open") ? false : null;
          result = { content: [], structuredContent: { private: answer } };
        }
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );
  const { port } = server.address() as { port: number };
  return { state, url: `http://127.0.0.1:${port}/mcp` };
});

it.effect("asks the company's repository access plugin before it saves a memory remote", () =>
  Effect.gen(function* () {
    const { state, url } = yield* plugin;
    yield* put({
      workspaces: [
        {
          id: "company",
          name: "Company",
          kind: "enterprise",
          updatedAt: "2100-01-01T00:00:00Z",
          projectKeys: [`path:${environmentId}:/project`],
          relay: { origin: ORIGIN, displayName: "Company" },
        },
      ],
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const owners = path.join(path.dirname(yield* workspacesFilePath), "capability-owners");
    yield* fs.makeDirectory(owners, { recursive: true });
    yield* fs.writeFileString(
      path.join(owners, `${relayHash(ORIGIN)}.json`),
      JSON.stringify({
        key: `${ORIGIN} m_1`,
        owners: { repoAccess: { owner: "external", source: "forge", title: "Forge", prefix: "" } },
        sources: [
          { id: "forge", title: "Forge", url, prefix: "", provides: ["repoAccess"], auth: "none" },
        ],
      }),
    );
    yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
    const access = yield* memoryAccess(threadId, environmentId);
    // Creates the note store, as reading memory does before anyone saves a copy address.
    yield* access.open(() => {});
    const save = (remote: string, confirmed: boolean) =>
      Effect.promise(() =>
        access.repo.configure(remote, false, confirmed).then(
          () => "accepted",
          (error: Error) => error.message,
        ),
      );
    const host = "https://git.example.test/team";

    expect(yield* save("https://token@git.example.test/team/hidden", false)).toBe("accepted");
    expect(state.urls).toEqual([`${host}/hidden`]);
    expect(yield* save(`${host}/open`, true)).toBe("Git copy requires a private repository.");
    expect(yield* save(`${host}/unknown`, false)).toBe(MEMORY_REMOTE_UNCONFIRMED);
    expect(yield* save(`${host}/unknown`, true)).toBe("accepted");
    state.offers = [];
    expect(yield* save(`${host}/hidden`, false)).toBe(MEMORY_REMOTE_UNCONFIRMED);
  }).pipe(Effect.scoped, Effect.provide(layers)),
);
