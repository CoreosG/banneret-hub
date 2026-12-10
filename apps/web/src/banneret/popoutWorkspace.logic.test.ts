import type { BanneretWorkspace } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { popoutWorkspaceVerdict } from "./popoutWorkspace.logic";

const workspace = (id: string, name: string) => ({ id, name }) as BanneretWorkspace;
const acme = workspace("acme", "Acme");
const globex = workspace("globex", "Globex");

const verdict = (input: Partial<Parameters<typeof popoutWorkspaceVerdict>[0]>) =>
  popoutWorkspaceVerdict({
    bound: "acme",
    workspaces: [acme, globex],
    loaded: true,
    threadWorkspaceId: "acme",
    ...input,
  });

describe("popoutWorkspaceVerdict", () => {
  it("binds a new pop-out to the workspace its thread is in, and labels it", () => {
    expect(verdict({ bound: undefined })).toEqual({ kind: "show", id: "acme", label: "Acme" });
    expect(verdict({ bound: undefined, threadWorkspaceId: null })).toEqual({
      kind: "show",
      id: null,
      label: "Default",
    });
  });

  it("keeps showing the thread under its own workspace, whichever one is active", () => {
    // The active workspace is not an input: a switch in the main window cannot change the answer.
    expect(verdict({})).toEqual({ kind: "show", id: "acme", label: "Acme" });
  });

  it("adds nothing for a person without workspaces", () => {
    expect(verdict({ bound: undefined, workspaces: [], threadWorkspaceId: null })).toEqual({
      kind: "show",
      id: null,
      label: null,
    });
  });

  it("refuses a workspace the person has left, though its thread falls back to Default", () => {
    expect(verdict({ workspaces: [globex], threadWorkspaceId: null })).toEqual({ kind: "refuse" });
    expect(verdict({ workspaces: [], threadWorkspaceId: null })).toEqual({ kind: "refuse" });
  });

  it("refuses a left workspace without waiting for anything else to load", () => {
    expect(verdict({ workspaces: [], loaded: false, threadWorkspaceId: undefined })).toEqual({
      kind: "refuse",
    });
  });

  it("refuses a thread whose project moved to another workspace", () => {
    expect(verdict({ threadWorkspaceId: "globex" })).toEqual({ kind: "refuse" });
    expect(verdict({ threadWorkspaceId: null })).toEqual({ kind: "refuse" });
    expect(verdict({ bound: null, threadWorkspaceId: "acme" })).toEqual({ kind: "refuse" });
  });

  it("refuses a thread no workspace may show", () => {
    expect(verdict({ threadWorkspaceId: undefined })).toEqual({ kind: "refuse" });
    expect(verdict({ bound: undefined, threadWorkspaceId: undefined })).toEqual({ kind: "refuse" });
  });

  it("shows nothing, and stays open, until it can tell", () => {
    expect(verdict({ loaded: false, threadWorkspaceId: undefined })).toEqual({ kind: "wait" });
    expect(verdict({ bound: undefined, loaded: false, threadWorkspaceId: null })).toEqual({
      kind: "wait",
    });
  });
});
