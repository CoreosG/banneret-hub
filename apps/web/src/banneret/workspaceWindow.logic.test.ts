import { describe, expect, it } from "vite-plus/test";

import { workspaceWindowDraws, workspaceWindowsOffered } from "./workspaceWindow.logic";

describe("workspaceWindowsOffered", () => {
  const on = { desktop: true, flag: "on", workspaces: 1 };

  it("is offered on desktop with the flag on and a workspace to open", () => {
    expect(workspaceWindowsOffered(on)).toBe(true);
  });

  it("is off unless the flag reads on", () => {
    expect(workspaceWindowsOffered({ ...on, flag: null })).toBe(false);
    expect(workspaceWindowsOffered({ ...on, flag: "true" })).toBe(false);
  });

  it("is never offered in a browser or without workspaces", () => {
    expect(workspaceWindowsOffered({ ...on, desktop: false })).toBe(false);
    expect(workspaceWindowsOffered({ ...on, workspaces: 0 })).toBe(false);
  });
});

describe("workspaceWindowDraws", () => {
  it("draws threads, drafts and company pages", () => {
    for (const routeId of [
      "/_chat/",
      "/_chat/$environmentId/$threadId",
      "/_chat/draft/$draftId",
      "/_chat/today",
      "/_chat/team",
      "/_chat/channels/$channelId",
    ]) {
      expect(workspaceWindowDraws(routeId)).toBe(true);
    }
  });

  it("leaves the rest to the main window", () => {
    for (const routeId of ["/_chat/settings/general", "/_chat/usage", "/pair", "__root__"]) {
      expect(workspaceWindowDraws(routeId)).toBe(false);
    }
  });
});
