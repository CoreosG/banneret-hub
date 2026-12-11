import { describe, expect, it } from "vite-plus/test";

import {
  readBanneretSafeguards,
  safeguardAsksFirst,
  safeguardMcpKey,
  type SafeguardServerSurface,
} from "./banneretSafeguards.ts";

describe("safeguardAsksFirst", () => {
  const tools = {
    pull_request_merge: "ask",
    "mcp:linear": "ask",
    "mcp:linear/list_issues": "auto",
    "mcp:github/merge": "ask",
  } as const;
  const asks = (
    tool: string,
    server?: string,
    otherNames?: ReadonlyArray<string>,
    surface: SafeguardServerSurface = "upstream",
  ) =>
    safeguardAsksFirst(
      tools,
      server === undefined ? { tool } : { tool, server, surface },
      otherNames,
    );

  it("runs anything the list does not name", () => {
    expect(asks("pull_request_merge")).toBe(true);
    expect(asks("pull_request_create")).toBe(false);
    expect(asks("merge", "gitlab")).toBe(false);
  });

  it("lets the most specific key win", () => {
    expect(asks("create_issue", "linear")).toBe(true);
    expect(asks("list_issues", "linear")).toBe(false);
    expect(asks("merge", "github")).toBe(true);
    expect(asks("comment", "github")).toBe(false);
  });

  it("matches a company server under the name threads run it by", () => {
    expect(asks("create_issue", "co-linear", [], "plugin")).toBe(true);
    expect(asks("create_issue", "Linear", [], "plugin")).toBe(true);
  });

  it("keeps the co- prefix for the company: a member's own server under it is another one", () => {
    expect(asks("create_issue", "co-linear")).toBe(false);
    expect(asks("create_issue", "linear")).toBe(true);
    // At the company server's address it is that server under another name.
    expect(asks("create_issue", "co-linear", ["linear"])).toBe(true);
  });

  it("keys an imported server by the name the import gave it", () => {
    expect(asks("create_issue", "linear-2")).toBe(false);
    expect(safeguardMcpKey("linear-2", "create_issue")).toBe("mcp:linear-2/create_issue");
  });

  it("covers a tool whose name holds a slash only by its server's key", () => {
    expect(safeguardMcpKey("github", "repos/merge")).toBeNull();
    expect(asks("repos/merge", "linear")).toBe(true);
    expect(asks("repos/merge", "github")).toBe(false);
  });

  it("asks when another name for the same address asks", () => {
    expect(asks("create_issue", "tracker", ["linear"])).toBe(true);
  });
});

describe("readBanneretSafeguards", () => {
  const safeguards = {
    approvals: { expiryMinutes: 5, tools: { pull_request_merge: "ask" } },
    deviceConfirmation: false,
    crossWorkspaceGrants: false,
  } as const;

  it("reads a member's safeguards", () => {
    expect(readBanneretSafeguards({ workflow: { safeguards } }, 0)).toEqual(safeguards);
  });

  it("answers nothing for an absent, malformed or expired value", () => {
    expect(readBanneretSafeguards({ workflow: {} }, 0)).toBeUndefined();
    expect(
      readBanneretSafeguards({ workflow: { safeguards: { deviceConfirmation: true } } }, 0),
    ).toBeUndefined();
    expect(
      readBanneretSafeguards(
        { expiresAt: "2000-01-01T00:00:00.000Z", workflow: { safeguards } },
        Date.parse("2001-01-01T00:00:00.000Z"),
      ),
    ).toBeUndefined();
  });
});
