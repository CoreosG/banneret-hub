import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { McpServer } from "effect/ai";
import type * as EffectAcpSchema from "effect-acp/compat";

import type { AntigravityAdapterV2RuntimeInput } from "../../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import { antigravityPermissionDisposition } from "../../provider/acp/AntigravityAcpSupport.ts";
import { answerPolicy } from "../chat/turnPolicy.ts";
import { breakFile, inThread, makeHub } from "../sources/company.testkit.ts";
import { markCompanyEntry, ownAntigravityCopies } from "../sources/ownCopies.ts";
import { make } from "./antigravity.ts";

const threadId = ThreadId.make("antigravity-thread");
const COMPANY = "https://mcp.acme.test/mcp";
const hubEntry = markCompanyEntry(
  {
    type: "http" as const,
    url: "http://127.0.0.1:43123/banneret/plugins/co-acme",
    headers: { Authorization: "Bearer hub" },
  },
  { threadId, sourceId: "acme", url: COMPANY },
);

const request = (
  title: string,
  rawInput: unknown,
  kind: "execute" | "read" = "execute",
): EffectAcpSchema.RequestPermissionRequest => ({
  sessionId: "session",
  toolCall: { toolCallId: "call", title, kind, rawInput },
  options: [
    { optionId: "once", name: "Allow once", kind: "allow_once" },
    { optionId: "always", name: "Always", kind: "allow_always" },
    { optionId: "no", name: "Deny", kind: "reject_once" },
  ],
});

type Ask = Parameters<AcpSessionRuntime.AcpSessionRuntime["Service"]["handleRequestPermission"]>[0];

const open = Effect.fn(function* (soloPlugins: object, profileServers: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profile = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(path.join(profile, "config"));
  yield* fs.writeFileString(path.join(profile, "config", "mcp_config.json"), profileServers);
  yield* (yield* McpProviderSessions.McpProviderSessions).set({
    environmentId: EnvironmentId.make("environment"),
    threadId,
    providerSessionId: "mcp-session",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader: "Bearer t3",
    browserToolsAvailable: false,
    tools: {
      servers: [{ name: "copy", transport: { type: "http", url: COMPANY, headers: [] } }],
      disabledSkills: [],
      fingerprint: "test",
    },
    soloPlugins,
  });
  const opened: Array<ReadonlyArray<string>> = [];
  const record = (servers: ReadonlyArray<EffectAcpSchema.McpServer> | undefined) =>
    opened.push((servers ?? []).map((server) => ("name" in server ? String(server.name) : "")));
  let ask: Ask | undefined;
  const base = {
    resumeSession: (_: string, options?: AcpSessionRuntime.AcpSessionActivationOptions) =>
      Effect.sync(() => record(options?.httpMcpServers)),
    handleRequestPermission: (handler: Ask) => Effect.sync(() => void (ask = handler)),
  } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];
  const input = {
    cwd: profile,
    mcpServers: [],
    httpMcpServers: [
      { type: "http", name: "t3-code", url: "http://127.0.0.1:43123/mcp", headers: [] },
      { type: "http", name: "copy", url: COMPANY, headers: [] },
    ],
  } as unknown as AntigravityAdapterV2RuntimeInput;
  const withHubServers = yield* make(profile);
  const runtime = yield* withHubServers((given) =>
    Effect.sync(() => (record(given.httpMcpServers), base)),
  )(input).pipe(Effect.provideService(AgentScopeThreadId, threadId));
  return { runtime, base, input, opened, ask: () => ask! };
});

const company = {
  pluginAntigravity: { "co-acme": hubEntry },
  companyOwned: true,
  switchOffInAntigravity: (
    declared: Parameters<typeof ownAntigravityCopies>[1],
    loaded: Parameters<typeof ownAntigravityCopies>[2],
  ) => ownAntigravityCopies({ "co-acme": hubEntry }, declared, loaded),
};

it.layer(Layer.merge(McpProviderSessions.layer, NodeServices.layer))("Antigravity", (it) => {
  it.effect("gets the Hub's servers and leaves out or refuses a person's copies", () =>
    Effect.gen(function* () {
      const { runtime, input, opened, ask } = yield* open(
        company,
        `{"mcpServers":{"mine":{"serverUrl":"${COMPANY}"},"co-acme":{"command":"other"}}}`,
      );
      yield* runtime.resumeSession("session", input);
      expect(opened).toEqual([
        ["t3-code", "co-acme-hub"],
        ["t3-code", "co-acme-hub"],
      ]);

      const asked: Array<ReadonlyArray<string>> = [];
      yield* runtime.handleRequestPermission((permission) =>
        Effect.sync(() => {
          asked.push(permission.options.map((option) => option.optionId));
          return { outcome: { outcome: "cancelled" as const } };
        }),
      );
      const refused = { outcome: { outcome: "selected", optionId: "no" } };
      expect(yield* ask()(request("MCP Tool search", { ServerName: "mine" }), {} as never)).toEqual(
        refused,
      );
      expect(yield* ask()(request("Run mcp_co-acme_search?", {}), {} as never)).toEqual(refused);
      yield* ask()(request("MCP Tool search", { ServerName: "co-acme-hub" }), {} as never);
      // An "always" answer would outlast this turn, into a read-only one.
      expect(asked).toEqual([["once", "no"]]);
    }).pipe(Effect.scoped),
  );

  it.effect("asks before anything but reading in a read-only turn", () =>
    Effect.sync(() => {
      const { runtimePolicy } = answerPolicy("agent-ask:example:delivery", {
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: null,
      });
      expect(antigravityPermissionDisposition(runtimePolicy!, request("rm x", {}))).toBe("ask");
      expect(antigravityPermissionDisposition(runtimePolicy!, request("a.ts", {}, "read"))).toBe(
        "allow",
      );
    }),
  );

  it.effect("does not start a company chat when its MCP settings cannot be read", () =>
    Effect.gen(function* () {
      const failure = yield* open(company, "{ nope").pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "AcpTransportError" });
    }).pipe(Effect.scoped),
  );

  it.effect("is left as it is without Hub servers or a company workspace", () =>
    Effect.gen(function* () {
      const { runtime, base } = yield* open({ pluginAntigravity: {} }, "{ nope");
      expect(runtime).toBe(base);
    }).pipe(Effect.scoped),
  );
});

it.live.each(["workspaces", "company servers"] as const)(
  "gets a company's limits when the Hub's %s file cannot be read",
  (file) =>
    inThread(
      threadId,
      Effect.gen(function* () {
        const { issue } = yield* makeHub(McpServer.McpServer)({ threadId, url: COMPANY });
        yield* breakFile(file);
        const { runtime, input, opened, ask } = yield* open(
          (yield* issue)!,
          `{"mcpServers":{"mine":{"serverUrl":"${COMPANY}"},"other":{"command":"x"}}}`,
        );
        yield* runtime.resumeSession("session", input);
        // The server from T3's settings is left out too.
        expect(opened).toEqual([["t3-code"], ["t3-code"]]);

        const asked: Array<ReadonlyArray<string>> = [];
        yield* runtime.handleRequestPermission((permission) =>
          Effect.sync(() => {
            asked.push(permission.options.map((option) => option.optionId));
            return { outcome: { outcome: "cancelled" as const } };
          }),
        );
        const refused = { outcome: { outcome: "selected", optionId: "no" } };
        for (const name of ["mine", "other"])
          expect(
            yield* ask()(request("MCP Tool search", { ServerName: name }), {} as never),
          ).toEqual(refused);
        yield* ask()(request("rm x", {}), {} as never);
        // No "Allow for this thread".
        expect(asked).toEqual([["once", "no"]]);
      }).pipe(Effect.provide(McpProviderSessions.layer)),
    ),
);
