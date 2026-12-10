// What counts as a person's own copy of a company server, and what is never touched.
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";

import {
  forgetLaunch,
  markCompanyEntry,
  ownAntigravityCopies,
  ownOpenCodeCopies,
  recordLaunch,
  renamedServersOf,
  switchOffInClaude,
  switchOffInCodex,
} from "./ownCopies.ts";

const COMPANY = "https://mcp.acme.test/mcp";
const hub = (url = COMPANY) =>
  markCompanyEntry(
    { url: "http://127.0.0.1:3773/banneret/plugins/co-acme" },
    { threadId: ThreadId.make("thread"), sourceId: "acme", url },
  );

const codex = (own: object, config: Record<string, never | object> = {}) =>
  switchOffInCodex({ "mcp_servers.co-acme": hub(), ...config } as never, own);

describe("a Codex copy", () => {
  it.each([
    ["the same address", { url: COMPANY }],
    ["a trailing slash and a query", { url: COMPANY + "/?x=1" }],
    ["capitals and the default port", { url: "HTTPS://MCP.Acme.Test:443/mcp" }],
    ["a bridge command", { command: "npx", args: ["mcp-remote", COMPANY] }],
  ])("is found by %s", (_, server) => {
    const plan = codex({ mine: server });
    expect(plan.config["mcp_servers.mine.enabled"]).toBe(false);
    expect(plan.copies).toEqual([{ sourceId: "acme", off: true }]);
  });

  it.each([
    ["another path", { url: "https://mcp.acme.test/other" }],
    ["another port", { url: "https://mcp.acme.test:8443/mcp" }],
    ["another scheme", { url: "http://mcp.acme.test/mcp" }],
    ["a command without the address", { command: "acme-mcp", args: ["--stdio"] }],
    ["already off", { url: COMPANY, enabled: false }],
  ])("is not %s", (_, server) => {
    // The bare source id is no identity: a person's own server of that name stays on.
    const plan = codex({ acme: server });
    expect(Object.keys(plan.config)).toEqual(["mcp_servers.co-acme"]);
    expect(plan.copies).toEqual([]);
  });

  it("never switches off a server the Hub sets in the same launch", () => {
    const plan = codex(
      { "t3-code": { url: COMPANY }, "banneret-plugin-notes": { url: COMPANY } },
      { "mcp_servers.t3-code": {}, "mcp_servers.banneret-plugin-notes": {} },
    );
    // Theirs of a Hub name would merge into the Hub's server, which the T3 and plugin names rule out.
    expect(Object.keys(plan.config).filter((key) => key.endsWith(".enabled"))).toEqual([]);
  });

  it("gives the Hub's copy a name that neither side uses", () => {
    const plan = codex(
      { "co-acme": { command: "acme", enabled: false }, "co-acme-hub": { command: "other" } },
      { "mcp_servers.co-acme-hub-2": {} },
    );
    expect(Object.keys(plan.config).sort()).toEqual([
      "mcp_servers.co-acme-hub-2",
      "mcp_servers.co-acme-hub-3",
    ]);
    // Theirs was off already, so there is nothing to tell.
    expect(plan.copies).toEqual([]);
    // The join page still has to name the server this chat has.
    expect([...plan.renamed]).toEqual([["acme", "co-acme-hub-3"]]);
  });

  it("renames nothing when neither side has the Hub's name", () => {
    expect(codex({ mine: { url: COMPANY } }).renamed.size).toBe(0);
  });

  it.each(["acme.direct", "acme=direct"])(
    "reports %s as still on: an override key cannot name it",
    (name) => {
      const plan = codex({ [name]: { url: COMPANY }, mine: { url: COMPANY } });
      expect(Object.keys(plan.config)).toEqual(["mcp_servers.co-acme", "mcp_servers.mine.enabled"]);
      expect(plan.copies).toEqual([{ sourceId: "acme", off: false }]);
    },
  );

  it("leaves a chat without company servers as it was", () => {
    const config = { "mcp_servers.notes": { url: COMPANY } };
    expect(switchOffInCodex(config, { mine: { url: COMPANY } })).toEqual({
      config,
      copies: [],
      renamed: new Map(),
    });
  });
});

describe("a renamed Hub server", () => {
  const thread = ThreadId.make("renamed");
  const names = new Map([["acme", "co-acme-hub"]]);

  it("lasts until the next launch or a new agent session", () => {
    recordLaunch(thread, "Codex", [], names);
    expect(renamedServersOf(thread)).toEqual(names);
    // Claude takes the session's server over a configured one, so it keeps co-<source>.
    recordLaunch(thread, "Claude", []);
    expect(renamedServersOf(thread)).toBeUndefined();
    recordLaunch(thread, "Codex", [], names);
    forgetLaunch(thread);
    expect(renamedServersOf(thread)).toBeUndefined();
  });
});

describe("an OpenCode copy", () => {
  const find = (own: ReadonlyArray<readonly [string, unknown]>) =>
    ownOpenCodeCopies({ "co-acme": hub() }, own);

  it("is found by address, bridge command or the Hub's name", () => {
    expect(
      find([
        ["direct", { type: "remote", url: COMPANY }],
        ["bridge", { type: "local", command: ["npx", "mcp-remote", COMPANY] }],
        ["co-acme", { type: "local", command: ["something-else"] }],
      ]),
    ).toEqual({
      names: ["direct", "bridge", "co-acme"],
      copies: [{ sourceId: "acme", off: true }],
    });
  });

  it("leaves servers that are off or reach somewhere else", () => {
    expect(
      find([
        ["off", { url: COMPANY, enabled: false }],
        ["disabled", { url: COMPANY, disabled: true }],
        ["other", { url: "https://mcp.acme.test/other" }],
      ]),
    ).toEqual({ names: [], copies: [] });
  });
});

describe("an Antigravity copy", () => {
  const find = (
    declared: ReadonlyArray<readonly [string, unknown]>,
    loaded: ReadonlyArray<readonly [string, unknown]>,
  ) => ownAntigravityCopies({ "co-acme": hub() }, declared, loaded);

  it("leaves out one from T3's settings", () => {
    expect(find([["mine", { type: "http", url: COMPANY }]], [])).toMatchObject({
      leaveOut: ["mine"],
      refuse: [],
      copies: [{ sourceId: "acme", off: true }],
    });
  });

  it("says one in agy's own config is still on", () => {
    expect(
      find(
        [],
        [
          ["direct", { serverUrl: COMPANY }],
          ["bridge", { command: "npx", args: ["mcp-remote", COMPANY] }],
          ["other", { serverUrl: "https://mcp.acme.test/other" }],
        ],
      ),
    ).toMatchObject({
      leaveOut: [],
      refuse: ["direct", "bridge"],
      copies: [{ sourceId: "acme", off: false }],
    });
  });

  it("gives the Hub's server a free name beside one called the same", () => {
    const plan = find(
      [],
      [
        ["co-acme", { command: "other" }],
        ["co-acme-hub", { command: "other" }],
      ],
    );
    expect(Object.keys(plan.servers)).toEqual(["co-acme-hub-2"]);
    expect([...plan.renamed]).toEqual([["acme", "co-acme-hub-2"]]);
  });
});

describe("a Claude copy", () => {
  const claude = (
    own: ReadonlyArray<readonly [string, unknown]>,
    settings?: string | object,
    url = COMPANY,
  ) =>
    switchOffInClaude(
      {
        ...(settings === undefined ? {} : { settings }),
        mcpServers: { "co-acme": hub(url), "t3-code": {} },
      },
      own,
    );

  it("never denies a Hub name, and counts a configured server of that name as replaced", () => {
    const plan = claude([
      ["co-acme", { url: COMPANY }],
      ["t3-code", { url: COMPANY }],
    ]);
    expect(plan.settings).toEqual({
      deniedMcpServers: [{ serverUrl: COMPANY }, { serverUrl: COMPANY + "/" }],
    });
    expect(plan.copies).toEqual([{ sourceId: "acme", off: true }]);
  });

  it("keeps the copy's command and address off the command line", () => {
    const plan = claude([
      ["bridge", { command: "npx", args: [COMPANY, "--header", "secret"] }],
      ["keyed", { url: COMPANY + "?key=secret" }],
    ]);
    expect(JSON.stringify(plan.settings)).not.toContain("secret");
  });

  it("adds to a deny list the person already passed", () => {
    expect(
      claude([], { deniedMcpServers: [{ serverName: "other" }], model: "opus" }).settings,
    ).toMatchObject({
      model: "opus",
      deniedMcpServers: [{ serverName: "other" }, { serverUrl: COMPANY }, expect.anything()],
    });
  });

  it("reports a name Claude cannot deny, unless the address already covers it", () => {
    expect(claude([["My Acme", { url: COMPANY }]]).copies).toEqual([
      { sourceId: "acme", off: true },
    ]);
    expect(claude([["My Acme", { command: "x", args: [COMPANY] }]]).copies).toEqual([
      { sourceId: "acme", off: false },
    ]);
  });

  it("never sends a wildcard as an address to deny", () => {
    const plan = claude([], undefined, "https://mcp.acme.test/*");
    expect(plan.settings).toBeUndefined();
  });
});
