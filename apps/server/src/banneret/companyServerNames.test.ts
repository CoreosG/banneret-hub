import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId, type ResolvedMcpServer } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as CompanyServerNames from "./companyServerNames.ts";
import { readStoredSafeguards } from "./relay/Enrolment.ts";
import { markCompanyEntry } from "./sources/ownCopies.ts";

const server = {
  enabled: true,
  transport: { type: "http" as const, url: "https://mcp.example.test/mcp", headers: [] },
};
const project = ProjectId.make("project-a");
const reserved = "Names starting with co- are reserved for company servers. Choose another name.";

const relay = { relayOrigin: "https://relay.example.test", displayName: "Example", label: "One" };
const safeguards = {
  approvals: { expiryMinutes: 10, tools: {} },
  deviceConfirmation: true,
  crossWorkspaceGrants: false,
};
const joined = { ...relay, state: "configured", machineId: "m1", kind: "laptop", safeguards };
const replaced = { relayOrigin: relay.relayOrigin, state: "none", held: { safeguards } };

/** The guarded settings on a machine whose join files hold `joins`. */
const onMachine = <A, E>(
  joins: ReadonlyArray<object | string>,
  saved: Parameters<typeof ServerSettingsService.layerTest>[0],
  use: (settings: ServerSettingsService["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join((yield* ServerConfig.ServerConfig).stateDir, "banneret", "relays");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* Effect.forEach(joins, (join, index) =>
      fs.writeFileString(
        path.join(dir, `${String(index).padStart(16, "0")}.json`),
        typeof join === "string" ? join : JSON.stringify(join),
      ),
    );
    return yield* Effect.flatMap(ServerSettingsService, use).pipe(
      Effect.provide(
        CompanyServerNames.layer.pipe(Layer.provide(ServerSettingsService.layerTest(saved))),
      ),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "company-server-names-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

it.effect("refuses a new co- server, or a rename to one, on a machine in a company", () =>
  onMachine([joined], { mcpServers: { tracker: server } }, (settings) =>
    Effect.gen(function* () {
      const added = yield* Effect.flip(
        settings.updateSettings({ mcpServers: { "co-tracker": server } }),
      );
      expect(added.message).toBe(reserved);
      for (const save of [
        // A rename is a removal and an addition in one save.
        settings.updateSettings({ mcpServers: { tracker: null, "co-tracker": server } }),
        settings.updateSettings({
          projectSettingsOverrides: { [project]: { mcpServers: { "co-tracker": server } } },
        }),
        settings.updateProjectMcpServer(project, "co-tracker", server),
      ])
        expect((yield* Effect.flip(save)).message).toBe(reserved);
      const after = yield* settings.getSettings;
      expect(Object.keys(after.mcpServers)).toEqual(["tracker"]);
      expect(after.projectSettingsOverrides).toEqual({});
      const other = yield* settings.updateSettings({ mcpServers: { "company-notes": server } });
      expect(Object.keys(other.mcpServers)).toEqual(["tracker", "company-notes"]);
    }),
  ),
);

it.effect("leaves a co- server saved earlier editable and removable", () =>
  onMachine([joined], { mcpServers: { "co-old": server } }, (settings) =>
    Effect.gen(function* () {
      yield* settings.updateSettings({ mcpServers: { "co-old": { ...server, enabled: false } } });
      yield* settings.updateProjectMcpServer(project, "co-old", server);
      yield* settings.updateProjectMcpServer(project, "co-old", null);
      const removed = yield* settings.updateSettings({ mcpServers: { "co-old": null } });
      expect(removed.mcpServers).toEqual({});
      expect(
        (yield* Effect.flip(settings.updateSettings({ mcpServers: { "co-old": server } }))).message,
      ).toBe(reserved);
    }),
  ),
);

const saveOne = (settings: ServerSettingsService["Service"]) =>
  settings.updateSettings({ mcpServers: { "co-tracker": server } });

it.effect("saves any name on a machine in no company, as upstream does", () =>
  Effect.forEach(
    [
      [],
      [{ ...relay, state: "revoked", reason: "Removed" }],
      [{ relayOrigin: relay.relayOrigin, state: "none" }],
    ],
    (joins) =>
      onMachine(joins, {}, (settings) =>
        Effect.map(saveOne(settings), (saved) =>
          expect(Object.keys(saved.mcpServers)).toEqual(["co-tracker"]),
        ),
      ),
  ),
);

it.effect("counts a join being replaced, or a join file it cannot read, as a company", () =>
  Effect.forEach([[replaced], ["not json"]], (joins) =>
    onMachine(joins, {}, (settings) =>
      Effect.map(Effect.flip(saveOne(settings)), (error) => expect(error.message).toBe(reserved)),
    ),
  ),
);

// A file that does not decode counts as a company, so this shows the join fixtures do.
it.effect("reads the safeguards saved with a join, and none from an unreadable file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const dir = path.join(stateDir, "banneret", "relays");
    yield* fs.makeDirectory(dir, { recursive: true });
    for (const [name, body] of [
      ["0000000000000001.json", JSON.stringify(joined)],
      ["0000000000000002.json", JSON.stringify(replaced)],
      ["0000000000000003.json", "not json"],
    ] as const)
      yield* fs.writeFileString(path.join(dir, name), body);
    expect(yield* readStoredSafeguards(stateDir)).toEqual([safeguards, safeguards]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const own = (name: string, url = "https://own.example.test/mcp") => ({
  name,
  transport: { type: "http" as const, url, headers: [] },
});
const bridge = (name: string, url: string) => ({
  name,
  transport: { type: "stdio" as const, command: "npx", args: ["mcp-remote", url], env: [] },
});
const toolsWith = (servers: ReadonlyArray<ResolvedMcpServer>) => ({
  servers,
  disabledSkills: [],
  fingerprint: "f",
});

it("leaves a thread's own server out when the Hub's has its name", () => {
  const tools = toolsWith([own("co-x"), own("tracker")]);
  const hub = { pluginClaude: { "co-x": {} } } as never;
  expect(CompanyServerNames.withoutHubStandIns(tools, hub)).toEqual({
    ...tools,
    servers: [own("tracker")],
  });
  expect(CompanyServerNames.withoutHubStandIns(tools, undefined)).toBe(tools);
});

it("leaves out a server under another name that goes to a company server's address", () => {
  const entry = markCompanyEntry(
    {},
    { threadId: ThreadId.make("t"), sourceId: "x", url: "https://mcp.example.test/mcp" },
  );
  const hub = { pluginClaude: { "co-x": entry } } as never;
  const kept = [
    own("other-path", "https://mcp.example.test/other"),
    own("other-host", "https://mcp.example.org/mcp"),
    own("other-port", "https://mcp.example.test:8443/mcp"),
    bridge("other-bridge", "https://mcp.example.org/mcp"),
  ];
  const tools = toolsWith([
    own("same", "https://mcp.example.test/mcp"),
    own("written-differently", "HTTPS://MCP.Example.Test:443/mcp/?session=1"),
    bridge("through-a-bridge", "https://mcp.example.test/mcp"),
    ...kept,
  ]);
  expect(CompanyServerNames.withoutHubStandIns(tools, hub).servers).toEqual(kept);
});
