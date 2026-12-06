// Banneret Hub: the workspace tabs' model and what is saved on this device.
import type { BanneretWorkspace } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { keepBrowserStorage } from "../test/browserStorage";
import { TABS_STORAGE_KEY } from "./tabs.logic";
import { __reloadTabsForTests, useTabsStore } from "./tabsStore";
import {
  EMPTY_WORKSPACE_TABS,
  isCompanyPath,
  parseWorkspaceTabs,
  RETIRED_WORKSPACE_TABS_STORAGE_KEY,
  workspaceTabs,
  WORKSPACE_TABS_STORAGE_KEY,
} from "./workspaceTabs.logic";
import {
  __reloadWorkspaceTabsForTests,
  beginSelection,
  endSelection,
  remember,
  setSavedTabsMode,
  useWorkspaceTabsStore,
} from "./workspaceTabsStore";
import { PREVIOUS_RELEASE_TABS, PREVIOUS_RELEASE_WORKSPACE_TABS } from "./workspaceTabs.testkit";

const workspace = (id: string, name: string): BanneretWorkspace => ({
  id,
  name,
  kind: "solo",
  projectKeys: [],
  updatedAt: "2026-11-26T10:00:00.000Z",
});

const chat = (threadId: string) => ({
  href: `/env/${threadId}`,
  threadRef: { environmentId: "env", threadId },
});

const saved = () => {
  const { mode, lastRoutes } = useWorkspaceTabsStore.getState();
  return { mode, lastRoutes };
};

/** Nothing saved, as on a first start. */
function fresh() {
  localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
  __reloadWorkspaceTabsForTests();
}

describe("the tab list", () => {
  it("is Personal first, then the workspaces in the order given", () => {
    using _storage = keepBrowserStorage();
    expect(workspaceTabs([workspace("b", "Beta"), workspace("a", "Alpha")])).toEqual([
      { key: "", id: null, name: "Personal" },
      { key: "b", id: "b", name: "Beta" },
      { key: "a", id: "a", name: "Alpha" },
    ]);
  });

  it("counts the company pages, channels and linked threads as company routes", () => {
    for (const path of [
      "/today",
      "/needs",
      "/board",
      "/map",
      "/feed",
      "/team",
      "/chats",
      "/channels/c1",
    ]) {
      expect([path, isCompanyPath(path)]).toEqual([path, true]);
    }
    for (const path of ["/", "/settings/appearance", "/pull-requests", "/draft/d", "/env/t"]) {
      expect([path, isCompanyPath(path)]).toEqual([path, false]);
    }
  });
});

describe("what is saved on this device", () => {
  it("restores the setting and each workspace's last route after a reload", () => {
    using _storage = keepBrowserStorage();
    fresh();
    setSavedTabsMode("workspaces");
    remember(null, chat("one"));
    remember("ent-a", { href: "/board?label=ui", threadRef: null });
    remember("ent-a", chat("two"));
    const before = saved();
    expect(before.lastRoutes).toEqual({ "": chat("one"), "ent-a": chat("two") });
    useWorkspaceTabsStore.setState(EMPTY_WORKSPACE_TABS);
    __reloadWorkspaceTabsForTests();
    expect(saved()).toEqual(before);
    fresh();
  });

  it("keeps a selection in memory only", () => {
    using _storage = keepBrowserStorage();
    fresh();
    const first = beginSelection();
    const second = beginSelection();
    // The earlier click ending does not end the later one.
    endSelection(first);
    expect(useWorkspaceTabsStore.getState().selecting).toBe(second);
    remember(null, chat("one"));
    expect(localStorage.getItem(WORKSPACE_TABS_STORAGE_KEY)).not.toContain("selecting");
    __reloadWorkspaceTabsForTests();
    expect(useWorkspaceTabsStore.getState().selecting).toBeNull();
    fresh();
  });

  it("loads the previous release's per-project tabs as Chats, and removes them", () => {
    using _storage = keepBrowserStorage();
    localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
    localStorage.setItem(RETIRED_WORKSPACE_TABS_STORAGE_KEY, PREVIOUS_RELEASE_WORKSPACE_TABS);
    localStorage.setItem(TABS_STORAGE_KEY, PREVIOUS_RELEASE_TABS);
    __reloadTabsForTests();
    __reloadWorkspaceTabsForTests();
    expect(saved()).toEqual(EMPTY_WORKSPACE_TABS);
    expect(localStorage.getItem(RETIRED_WORKSPACE_TABS_STORAGE_KEY)).toBeNull();
    const { tabs, activeId, hidden } = useTabsStore.getState();
    expect({ tabs, activeId, hidden }).toEqual(JSON.parse(PREVIOUS_RELEASE_TABS));
    expect(localStorage.getItem(TABS_STORAGE_KEY)).toBe(PREVIOUS_RELEASE_TABS);
    localStorage.removeItem(TABS_STORAGE_KEY);
    __reloadTabsForTests();
  });

  it.each(["{}", "not json", PREVIOUS_RELEASE_WORKSPACE_TABS.replace("workspaces", "grid")])(
    "wipes a saved copy it did not write: %s",
    (raw) => {
      using _storage = keepBrowserStorage();
      expect(parseWorkspaceTabs(raw)).toBeNull();
      localStorage.setItem(WORKSPACE_TABS_STORAGE_KEY, raw);
      __reloadWorkspaceTabsForTests();
      expect(saved()).toEqual(EMPTY_WORKSPACE_TABS);
      expect(localStorage.getItem(WORKSPACE_TABS_STORAGE_KEY)).toBeNull();
    },
  );
});
