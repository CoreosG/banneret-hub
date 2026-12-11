import { describe, expect, it } from "vite-plus/test";

import { describeToolKey, knownMcpServers, safeguardsToSave } from "./safeguards.logic";

describe("knownMcpServers", () => {
  const gateway = {
    enabled: true,
    servers: [
      { name: "Linear", summary: "https://linear.example.test", signIn: "signed-in" },
      {
        name: "files",
        summary: "files-server",
        unavailable: "runs-locally",
        signIn: "no-sign-in",
      },
    ],
  } as const;

  it("keys a company server by its id", () => {
    expect(knownMcpServers([{ sourceId: "wiki", title: "Company wiki" }], [], null)).toEqual([
      { name: "wiki", title: "Company wiki" },
    ]);
  });

  it("offers no own server under the company's co- prefix", () => {
    expect(
      knownMcpServers([{ sourceId: "Wiki", title: "Company wiki" }], ["co-wiki", "wiki"], null),
    ).toEqual([{ name: "wiki", title: "Company wiki" }]);
  });

  it("marks the person's own servers whose calls skip the Hub", () => {
    const servers = knownMcpServers([], ["Linear", "files"], gateway);
    expect(servers).toEqual([
      { name: "linear", title: "Linear" },
      { name: "files", title: "files", unenforced: true },
    ]);
    expect(describeToolKey("mcp:files", servers).unenforced).toBe(true);
    expect(describeToolKey("mcp:linear", servers).unenforced).toBeUndefined();
  });

  it("marks every own server while the gateway is off, and none before it answers", () => {
    expect(knownMcpServers([], ["Linear"], { ...gateway, enabled: false })[0]?.unenforced).toBe(
      true,
    );
    expect(knownMcpServers([], ["Linear"], null)[0]?.unenforced).toBeUndefined();
  });
});

describe("safeguardsToSave", () => {
  it("clears the role's field when every control is at its default", () => {
    expect(
      safeguardsToSave({
        approvals: { expiryMinutes: 30, tools: {} },
        deviceConfirmation: false,
        crossWorkspaceGrants: false,
      }),
    ).toEqual({});
  });
});
