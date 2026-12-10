import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import { describe, expect, it } from "@effect/vitest";

import { sessionServers, switchedOffRules } from "./hubServers.ts";

const stdio = (name: string) => ({
  name,
  transport: { type: "stdio" as const, command: name, args: [], env: [] },
});
const session = {
  tools: { servers: [stdio("mine"), stdio("copy"), stdio("co-acme")] },
  soloPlugins: {
    pluginOpenCode: {
      "co-acme": { url: "http://127.0.0.1:3773/co-acme", headers: { Authorization: "Bearer x" } },
    },
  },
} as unknown as McpProviderSessionConfig;

describe("the servers an OpenCode session gets", () => {
  it("adds the Hub's, and drops switched-off copies and same-named ones", () => {
    const servers = sessionServers(session, false, ["copy"]);
    expect(servers.map(({ name }) => name)).toEqual(["mine", "co-acme"]);
    expect(servers[1]?.transport).toEqual({
      type: "http",
      url: "http://127.0.0.1:3773/co-acme",
      headers: [{ name: "Authorization", value: "Bearer x", sensitive: true }],
    });
  });

  it("gives a shared server none of the Hub's", () => {
    expect(sessionServers(session, true, []).map(({ transport }) => transport.type)).toEqual([
      "stdio",
      "stdio",
      "stdio",
    ]);
  });

  it("denies a copy's tools under the name OpenCode gives them", () => {
    expect(
      switchedOffRules(["acme.direct"]).map(({ action, resource }) => [action, resource]),
    ).toEqual([
      ["acme_direct_*", "*"],
      ["opencode_read_mcp_resource", "acme.direct:*"],
    ]);
  });
});
