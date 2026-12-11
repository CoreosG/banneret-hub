// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off - a local MCP server stands in for a company plugin.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MEMORY_REMOTE_UNCONFIRMED } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { verifyRemote } from "../memory/gitCopy.ts";
import { relayHash } from "../relay/Enrolment.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { remoteIsPrivate } from "./repoPrivacy.ts";

const ORIGIN = "https://relay.example.test";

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

it.live("lets a repository access plugin answer for a remote, else asks the person", () =>
  Effect.gen(function* () {
    const { state, url } = yield* plugin;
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
    const verify = Effect.fnUntraced(function* (remote: string, confirmed: boolean) {
      const answer = yield* remoteIsPrivate(ORIGIN, remote);
      return yield* Effect.promise(() =>
        verifyRemote(remote, confirmed, undefined, async () => answer).then(
          () => "accepted",
          (error: Error) => error.message,
        ),
      );
    });
    const host = "https://git.example.test/team";

    expect(yield* verify("https://token@git.example.test/team/hidden", false)).toBe("accepted");
    expect(state.urls).toEqual([`${host}/hidden`]);
    expect(yield* verify(`${host}/open`, true)).toBe("Git copy requires a private repository.");
    expect(yield* verify(`${host}/unknown`, false)).toBe(MEMORY_REMOTE_UNCONFIRMED);
    expect(yield* verify(`${host}/unknown`, true)).toBe("accepted");
    state.offers = [];
    expect(yield* verify(`${host}/hidden`, false)).toBe(MEMORY_REMOTE_UNCONFIRMED);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "repo-privacy-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(NodeCrypto.layer),
      ),
    ),
  ),
);
