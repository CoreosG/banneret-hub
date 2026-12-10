import { describe, expect, it } from "vite-plus/test";

import { readBanneretSafeguards, safeguardAsksFirst } from "./banneretSafeguards.ts";

describe("safeguardAsksFirst", () => {
  const tools = {
    pull_request_merge: "ask",
    "mcp:linear": "ask",
    "mcp:linear/list_issues": "auto",
    "mcp:github/merge": "ask",
  } as const;
  const asks = (tool: string, server?: string, otherNames?: ReadonlyArray<string>) =>
    safeguardAsksFirst(tools, { tool, server }, otherNames);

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
    expect(asks("create_issue", "co-linear")).toBe(true);
    expect(asks("create_issue", "Linear")).toBe(true);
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
