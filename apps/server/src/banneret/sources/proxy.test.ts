// oxlint-disable effecttsgo/node-builtin-import -- a local company MCP server.
// A company source through the Hub's plugin proxy.
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { McpServer } from "effect/ai";

import { ServerConfig } from "../../config.ts";
import { idleThreadProjection } from "../../mcp/McpToolAccess.testkit.ts";
import { Features } from "../Features.ts";
import { approvalMachine } from "../plugins/approvals.ts";
import { levelHandlers } from "../plugins/levelHandlers.ts";
import { pluginSource, setLevel } from "../plugins/levels.ts";
import { pluginsForThread } from "../plugins/session.ts";
import { relayHash } from "../relay/Enrolment.ts";
import {
  environmentId,
  external,
  inThread,
  makeHub,
  nextApproval,
  ORIGIN,
  read,
  shellOf,
  TOOLS,
  taskToolFixture,
} from "./company.testkit.ts";
import { REQUIRED } from "./filters.ts";
import { writeSavedOwnership } from "./ownership.ts";
import { sourcesFor } from "./ThreadSources.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { listAsks } from "../safeguards.testkit.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: listAsks("fixture_chat_post", "fixture_tasks_claim", "fixture_repoAccess_grant"),
  deviceConfirmation: true,
}));

interface Call {
  method: string;
  tool?: string;
  authorization: string | undefined;
}

/** A company MCP server: two pages of tools, and a switch for the status it answers. */
const companyServer = Effect.gen(function* () {
  const state = {
    tools: [] as Array<object>,
    status: 200,
    calls: [] as Call[],
    posts: new Map<string, string>(),
  };
  const taskToolAnswer = taskToolFixture();
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const server = NodeHttp.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        state.calls.push({
          method: rpc.method,
          tool: rpc.params?.name,
          authorization: request.headers.authorization,
        });
        if (state.status !== 200) {
          response.writeHead(state.status, { "www-authenticate": "Bearer" }).end();
          return;
        }
        if (rpc.id === undefined) {
          response.writeHead(202).end();
          return;
        }
        if (rpc.method === "tools/call" && rpc.params.name === "fixture_chat_post") {
          const { idempotencyKey, text } = rpc.params.arguments;
          if (!state.posts.has(idempotencyKey)) state.posts.set(idempotencyKey, text);
        }
        const half = Math.ceil(state.tools.length / 2);
        const result =
          rpc.method === "tools/list"
            ? rpc.params?.cursor
              ? { tools: state.tools.slice(half) }
              : { tools: state.tools.slice(0, half), nextCursor: "2" }
            : rpc.method === "tools/call"
              ? taskToolAnswer(rpc.params.name, rpc.params.arguments ?? {})
              : {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  serverInfo: { name: "fixture" },
                };
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return server;
    }),
    (server) => Effect.sync(() => server.close()),
  );
  const address = server.address() as { port: number };
  return { state, url: `http://127.0.0.1:${address.port}/mcp` };
});

const hub = makeHub(McpServer.McpServer);

describe("company sources in a thread", () => {
  it.live(
    "refuses disabled source operations, including held approvals, and refreshes discovery",
    () => {
      const threadId = ThreadId.make("thread-feature-switches");
      return inThread(
        threadId,
        Effect.gen(function* () {
          const company = yield* companyServer;
          company.state.tools = [
            ...TOOLS,
            { name: "fixture_chat_post" },
            read("fixture_search_query"),
          ];
          const t = yield* hub({ threadId, url: company.url });
          const named = external("fixture-gw");
          yield* t.publish(
            { tasks: named, skills: named, chat: named, search: named },
            {
              ...t.source,
              provides: [...t.source.provides, "chat", "search"],
            },
          );
          const features = yield* Features;
          const set = (
            feature: "teamChat" | "skills" | "knowledgeSearch" | "tasksAndLeases" | "boards",
            enabled: boolean,
          ) => features.set({ workspaceId: "ent-fixture", feature, enabled });
          expect(yield* t.names).toEqual(
            expect.arrayContaining([
              "fixture_chat_post",
              "fixture_skills_get",
              "fixture_search_query",
              "fixture_tasks_list_boards",
            ]),
          );
          const response = yield* t.subscribe;
          const notice = yield* response.stream.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.filter((line) => line.includes("notifications/tools/list_changed")),
            Stream.runHead,
            Effect.forkChild,
          );
          const approvals = yield* approvalMachine(environmentId);
          const held = yield* t.call("fixture_chat_post").pipe(Effect.forkChild);
          const next = yield* nextApproval(approvals);
          yield* set("teamChat", false);
          expect(yield* Fiber.join(notice)).toMatchObject({ _tag: "Some" });
          yield* approvals.decide(next.id, "once", "Member A", "");
          expect((yield* Fiber.join(held)).text).toContain("feature_unavailable");
          expect((yield* t.call("fixture_chat_post")).text).toContain("feature_unavailable");

          yield* set("skills", false);
          yield* set("knowledgeSearch", false);
          expect((yield* t.call("fixture_skills_get")).text).toContain("feature_unavailable");
          expect((yield* t.call("fixture_search_query")).text).toContain("feature_unavailable");
          expect((yield* t.rpc("resources/read", { uri: "skill://fixture/" })).text).toContain(
            "feature_unavailable",
          );
          const visible = yield* t.names;
          for (const name of [
            "fixture_chat_post",
            "fixture_skills_list",
            "fixture_skills_get",
            "fixture_search_query",
          ])
            expect(visible).not.toContain(name);
          expect(company.state.calls.filter((call) => call.method === "tools/call")).toEqual([]);

          yield* set("tasksAndLeases", false);
          expect(yield* t.names).toContain("fixture_tasks_list_boards");
          expect((yield* t.call("fixture_tasks_list_tasks")).text).toContain("feature_unavailable");
          yield* set("boards", false);
          expect((yield* t.call("fixture_tasks_list_boards")).text).toContain(
            "feature_unavailable",
          );
        }),
      ).pipe(withCompanyPolicy);
    },
  );

  it.live(
    "keeps hosted chat writes behind exact approval and preserves the provider retry key",
    () => {
      const threadId = ThreadId.make("thread-hosted");
      return inThread(
        threadId,
        Effect.gen(function* () {
          const company = yield* companyServer;
          const tools = ["fixture_chat_read", "fixture_chat_post", "fixture_chat_reply"];
          company.state.tools = [...tools.map(read), read("fixture_chat_admin"), ...TOOLS];
          const t = yield* hub({ threadId, url: company.url });
          yield* writeSavedOwnership(ORIGIN, {
            key: ORIGIN + " m_1",
            memberId: "member-a",
            owners: { chat: external(t.source.id) },
            sources: [{ ...t.source, provides: ["chat"] }],
            workspacePlugins: [
              {
                id: "hosted",
                title: "Hosted chat",
                mcp: { sourceId: t.source.id, contractVersion: 1, tools },
                view: { url: "https://chat.example.test/" },
              },
            ],
          });
          yield* t.issue;
          expect(yield* t.names).toEqual(tools);
          const approvals = yield* approvalMachine(environmentId);
          for (const n of [0, 1]) {
            const waiting = yield* t
              .call("fixture_chat_post", { idempotencyKey: "update-1", text: "Ready" })
              .pipe(Effect.forkChild);
            const next = yield* nextApproval(approvals);
            expect(company.state.posts.size).toBe(n);
            yield* approvals.decide(next.id, "once", "Member A", "");
            expect((yield* Fiber.join(waiting)).text).toContain("company:fixture_chat_post");
          }
          expect([...company.state.posts]).toEqual([["update-1", "Ready"]]);
          yield* t.call("fixture_chat_admin");
          expect(
            company.state.calls.filter((c) => c.method === "tools/call").map((c) => c.tool),
          ).toEqual(["fixture_chat_post", "fixture_chat_post"]);
        }),
      ).pipe(withCompanyPolicy);
    },
  );
  it.live("isolates a tools-only grant and expires pending writes on replacement", () => {
    const threadId = ThreadId.make("thread-library");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = [...TOOLS, read("fixture_library_lookup"), { name: "fixture_edit" }];
        const t = yield* hub({ threadId, url: company.url });
        const publish = (tools: string[]) =>
          writeSavedOwnership(ORIGIN, {
            key: ORIGIN + " m_1",
            memberId: "member-a",
            owners: {},
            sources: [{ ...t.source, provides: [] }],
            workspacePlugins: [
              {
                id: "library",
                title: "Library",
                mcp: { sourceId: t.source.id, contractVersion: 1, tools },
              },
            ],
          });
        yield* publish(["fixture_library_lookup", "fixture_edit"]);
        yield* t.issue;
        expect(yield* t.names).toEqual(["fixture_library_lookup", "fixture_edit"]);
        expect((yield* t.call("fixture_library_lookup")).text).toContain(
          "company:fixture_library_lookup",
        );
        for (const name of [
          "fixture_deploy_status",
          "fixture_tasks_claim",
          "tasks_claim",
          "memory_person_list",
        ])
          yield* t.call(name);
        yield* t.rpc("resources/list");
        yield* t.rpc("prompts/list");
        const approvals = yield* approvalMachine(environmentId);
        const held = yield* t.call("fixture_edit").pipe(Effect.forkChild);
        const next = yield* nextApproval(approvals);
        yield* publish(["fixture_edit"]);
        yield* approvals.decide(next.id, "once", "Member A", "");
        expect((yield* Fiber.join(held)).text).toContain("changed");
        expect((yield* t.post("tools/list")).status).toBe(404);
        expect(
          company.state.calls.filter((c) => c.method === "tools/call").map((c) => c.tool),
        ).toEqual(["fixture_library_lookup"]);
        expect(
          company.state.calls.filter((c) => c.method !== "tools/call" && c.method !== "tools/list"),
        ).toEqual([]);
      }),
    ).pipe(withCompanyPolicy);
  });

  it.live("adds co-<source> for both CLIs and applies owners, levels and approvals", () => {
    const threadId = ThreadId.make("thread-offer");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = TOOLS;
        const t = yield* hub({ threadId, url: company.url });

        const servers = yield* t.issue;
        expect(servers?.pluginClaude).toEqual({
          "co-fixture-gw": {
            type: "http",
            url: "http://localhost/banneret/plugins/co-fixture-gw",
            headers: { Authorization: "Bearer session" },
          },
        });
        expect(Object.keys(servers?.pluginCodex ?? {})).toEqual(["mcp_servers.co-fixture-gw"]);
        expect(servers?.pluginCursor).toEqual(servers?.pluginClaude);
        // The CLIs talk to the Hub only; the Hub talks to the company.
        expect(JSON.stringify(servers)).not.toContain(company.url);

        expect((yield* t.rpc("initialize")).json.result).toBeDefined();
        expect((yield* t.post("notifications/initialized", {}, null)).status).toBe(202);

        // Memory stays Banneret's here, and person tools reach no thread. Both pages come as one.
        const listing = yield* t.rpc("tools/list");
        expect(listing.json.result?.nextCursor).toBeUndefined();
        expect(listing.json.result?.tools?.map((tool) => tool.name)).toEqual([
          "fixture_tasks_list_boards",
          "fixture_tasks_list_tasks",
          "fixture_tasks_read",
          "fixture_tasks_claim",
          "fixture_tasks_release",
          "fixture_skills_list",
          "fixture_skills_get",
          "fixture_deploy_status",
          "fixture_delete_database",
        ]);
        for (const [name, reason] of [
          ["fixture_memory_search", "is not offered here"],
          ["memory_person_list", "for a person only"],
          ["fixture_memory_person_confirm", "for a person only"],
        ] as const)
          expect((yield* t.call(name)).text).toContain(reason);
        expect((yield* t.call("fixture_skills_get")).text).toContain("company:fixture_skills_get");

        // E1: the person sets a level for the source like for any other.
        expect(yield* levelHandlers["plugins.levels"]({ threadId })).toEqual([
          { source: "banneret", level: "read_write" },
          { source: "plugin:co-fixture-gw", level: "read_write" },
        ]);
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read");
        expect(yield* t.names).toContain("fixture_skills_get");
        expect(yield* t.names).not.toContain("fixture_tasks_claim");
        expect((yield* t.call("fixture_skills_get")).text).toContain("company:fixture_skills_get");
        expect((yield* t.call("fixture_tasks_claim")).text).toContain("is set to read");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "none");
        expect((yield* t.call("fixture_tasks_read")).text).toContain("is set to none");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read_write");

        // E3: a write waits for the person, and only the approved call reaches the company.
        const approvals = yield* approvalMachine(environmentId);
        const nextCard = nextApproval(approvals);
        const writes = () =>
          company.state.calls.filter(
            (c) => c.method === "tools/call" && c.tool === "fixture_tasks_claim",
          );
        const held = yield* t.call("fixture_tasks_claim", { taskId: "A-1" }).pipe(Effect.forkChild);
        const first = yield* nextCard;
        expect(first.source).toBe("plugin:co-fixture-gw");
        expect(writes()).toEqual([]);
        yield* approvals.decide(first.id, "once", "Member A", "");
        expect((yield* Fiber.join(held)).text).toContain("claimed");
        expect(writes()).toHaveLength(1);

        // Owners that change while a call waits take its approval away.
        const stale = yield* t
          .call("fixture_tasks_claim", { taskId: "A-2" })
          .pipe(Effect.forkChild);
        const second = yield* nextCard;
        yield* t.publish({ tasks: { owner: "off" }, skills: external("fixture-gw") });
        yield* approvals.decide(second.id, "once", "Member A", "");
        expect((yield* Fiber.join(stale)).text).toContain("The tool source changed.");
        expect(writes()).toHaveLength(1);
        expect(yield* t.names).not.toContain("fixture_tasks_claim");

        // The thread's session token is never sent on, and no credential is invented.
        expect(company.state.calls.every((c) => c.authorization === undefined)).toBe(true);
      }),
    ).pipe(withCompanyPolicy);
  });

  it.live("serves a company's memory with Banneret's memory switch off", () => {
    const threadId = ThreadId.make("thread-memory");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = ["search", "read", "use", "propose", "flag"].map((verb) =>
          read("fixture_banneret_memory_" + verb),
        );
        const t = yield* hub({ threadId, url: company.url });
        yield* t.publish({ memory: external("fixture-gw") });
        // The switch is off, which is how every machine starts.
        expect(yield* t.names).toHaveLength(5);
        expect((yield* t.call("fixture_banneret_memory_search")).text).toContain("company:");
      }),
    ).pipe(withCompanyPolicy);
  });

  it.live("adds nothing without sources, and drops a source that owns nothing any more", () => {
    const threadId = ThreadId.make("thread-absent");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = TOOLS;
        const t = yield* hub({ threadId, url: company.url });
        expect(Object.keys((yield* t.issue)?.pluginClaude ?? {})).toEqual(["co-fixture-gw"]);
        // Owners with nothing external, then a relay without owners: both as before sources.
        for (const owners of [{ memory: { owner: "off" as const } }, null]) {
          yield* t.publish(owners);
          expect(yield* t.issue).toMatchObject({
            pluginClaude: {},
            pluginCodex: {},
            pluginCursor: {},
          });
          expect((yield* t.post("tools/list")).status).toBe(404);
          expect(yield* levelHandlers["plugins.levels"]({ threadId })).toEqual([
            { source: "banneret", level: "read_write" },
          ]);
        }
        expect(company.state.calls).toEqual([]);
      }),
    );
  });

  // The owners file as this release writes it. A later release must still load it.
  it.live("loads the saved owners file as written", () => {
    const threadId = ThreadId.make("thread-file");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = (yield* ServerConfig).stateDir + "/banneret/capability-owners";
        yield* fs.makeDirectory(dir, { recursive: true });
        const file = `${dir}/${relayHash(ORIGIN)}.json`;
        yield* fs.writeFileString(
          file,
          '{"key":"https://relay.example.test m_1","owners":{"memory":{"owner":"external","source":"fixture-gw","title":"Example gateway","prefix":""},"chat":{"owner":"off"}},"sources":[{"id":"fixture-gw","title":"Example gateway","url":"https://mcp.example.test/gw","prefix":"","provides":["memory"],"auth":"none"}]}',
        );
        expect((yield* sourcesFor(ORIGIN)).map((source) => source.manifest.source)).toEqual([
          "co-fixture-gw",
        ]);
        // A damaged file reads as none, and the thread still starts.
        yield* fs.writeFileString(file, "{");
        expect(yield* sourcesFor(ORIGIN)).toEqual([]);
      }),
    );
  });

  it.live("gives a shared thread no company source", () => {
    const threadId = ThreadId.make("thread-shared");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        yield* hub({ threadId, url: company.url });
        const own = idleThreadProjection(shellOf(threadId)).thread;
        expect(yield* pluginsForThread(own, environmentId)).toHaveLength(1);
        expect(
          yield* pluginsForThread(
            { ...own, linkOrigin: {} as NonNullable<typeof own.linkOrigin> },
            environmentId,
          ),
        ).toEqual([]);
      }),
    );
  });

  it.live("hides only the capability that lacks a required tool", () => {
    const threadId = ThreadId.make("thread-shape");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = TOOLS.filter((tool) => tool.name !== "fixture_tasks_claim");
        const t = yield* hub({ threadId, url: company.url });
        expect(yield* t.names).toEqual([
          "fixture_skills_list",
          "fixture_skills_get",
          "fixture_deploy_status",
          "fixture_delete_database",
        ]);
        expect((yield* t.call("fixture_tasks_read")).text).toContain(
          "Example gateway does not offer fixture_tasks_claim, so its Tasks tools are off in this chat.",
        );
        expect(
          company.state.calls.some(
            (c) => c.method === "tools/call" && c.tool === "fixture_tasks_read",
          ),
        ).toBe(false);
        // The rest of the source stays usable.
        expect((yield* t.call("fixture_skills_get")).text).toContain("company:fixture_skills_get");
        company.state.tools = TOOLS;
        expect(yield* t.names).toContain("fixture_tasks_claim");
      }),
    ).pipe(withCompanyPolicy);
  });

  it.live("keeps the task tools of a source whose change requests lack a tool", () => {
    const threadId = ThreadId.make("thread-partial");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = [
          ...TOOLS,
          ...REQUIRED.changes
            .filter((name) => name !== "changes_approvers")
            .map((name) => read("fixture_" + name)),
        ];
        const t = yield* hub({ threadId, url: company.url });
        yield* t.publish(
          { tasks: external("fixture-gw"), changes: external("fixture-gw") },
          { ...t.source, provides: [...t.source.provides, "changes"] },
        );
        const names = yield* t.names;
        expect(names).toContain("fixture_tasks_claim");
        expect(names.filter((name) => name.startsWith("fixture_changes_"))).toEqual([]);
        expect((yield* t.call("fixture_changes_read")).text).toContain(
          "Example gateway does not offer fixture_changes_approvers, so its Change requests tools are off in this chat.",
        );
        expect((yield* t.call("fixture_tasks_read")).text).toContain("company:fixture_tasks_read");
      }),
    ).pipe(withCompanyPolicy);
  });

  it.live("treats the contract writes as writes, even marked read-only and in mixed case", () => {
    const threadId = ThreadId.make("thread-writes");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.tools = [
          ...TOOLS,
          read("fixture_repoAccess_list"),
          read("fixture_repoAccess_can_read"),
          read("fixture_repoAccess_grant"),
        ];
        const t = yield* hub({ threadId, url: company.url });
        yield* t.publish(
          { tasks: external("fixture-gw"), repoAccess: external("fixture-gw") },
          { ...t.source, provides: [...t.source.provides, "repoAccess"] },
        );
        expect(yield* t.names).toContain("fixture_repoAccess_grant");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read");
        expect(yield* t.names).toContain("fixture_repoAccess_list");
        expect(yield* t.names).not.toContain("fixture_repoAccess_grant");
        expect((yield* t.call("fixture_repoAccess_grant")).text).toContain("is set to read");
        yield* setLevel(threadId, pluginSource("co-fixture-gw"), "read_write");

        // A write waits for the person whatever the source says of it.
        const approvals = yield* approvalMachine(environmentId);
        const held = yield* t.call("fixture_repoAccess_grant").pipe(Effect.forkChild);
        const card = yield* nextApproval(approvals);
        expect(card.name).toBe("fixture_repoAccess_grant");
        expect(company.state.calls.some((c) => c.method === "tools/call")).toBe(false);
        yield* approvals.decide(card.id, "once", "Member A", "");
        expect((yield* Fiber.join(held)).text).toContain("company:fixture_repoAccess_grant");
      }),
    ).pipe(withCompanyPolicy);
  });

  it.live("turns the source's 401 into a sign-in message, never a 401 for the CLI", () => {
    const threadId = ThreadId.make("thread-401");
    return inThread(
      threadId,
      Effect.gen(function* () {
        const company = yield* companyServer;
        company.state.status = 401;
        const t = yield* hub({ threadId, url: company.url });
        const refused = yield* t.rpc("initialize");
        expect(refused.status).toBe(200);
        expect(refused.json.error?.message).toContain("did not accept this machine");
        expect((yield* t.rpc("tools/list")).text).toContain("did not accept this machine");
        expect(company.state.calls).toHaveLength(1);
      }),
    );
  });

  it.live.each(["oauth", "bearer_per_person"] as const)(
    "does not contact a source that needs a sign-in (%s)",
    (auth) => {
      const threadId = ThreadId.make("thread-" + auth);
      return inThread(
        threadId,
        Effect.gen(function* () {
          const company = yield* companyServer;
          const t = yield* hub({ threadId, url: company.url, auth });
          // The entry stays, so signing in later does not change the thread's MCP set.
          expect(Object.keys((yield* t.issue)?.pluginClaude ?? {})).toEqual(["co-fixture-gw"]);
          for (const method of ["initialize", "tools/list"])
            expect((yield* t.rpc(method)).json.error?.message).toContain(
              "needs your person to sign in",
            );
          expect(company.state.calls).toEqual([]);
        }),
      );
    },
  );

  it.live("says a company server cannot be reached", () => {
    const threadId = ThreadId.make("thread-down");
    return inThread(
      threadId,
      Effect.gen(function* () {
        // Nothing listens on the discard port.
        const t = yield* hub({ threadId, url: "http://127.0.0.1:9/mcp" });
        const down = yield* t.rpc("initialize");
        expect(down.status).toBe(200);
        expect(down.json.error?.message).toContain("(unreachable)");
      }),
    );
  });
});
