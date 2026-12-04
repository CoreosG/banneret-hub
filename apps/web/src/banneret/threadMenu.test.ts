import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { banneretThreadMenu } from "./threadMenu";
import { useQuestion } from "./threadMoveStore";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });
vi.mock("../state/environments", () => ({ readEnvironment: () => ({ label: "Workshop" }) }));
vi.mock("../state/peerLinks", () => ({ peerLinkEnvironment: {} }));
vi.mock("../state/session", () => ({ readEnvironmentScope: () => true }));

const env = "local" as EnvironmentId;
const thread = (id: string, projectId: string, title = id) => ({
  environmentId: env,
  id: id as ThreadId,
  projectId: projectId as ProjectId,
  title,
  archivedAt: null,
  settledAt: null,
  settledOverride: null,
  source: { scratchWorkspaceId: null },
});
const project = (id: string, title: string, root: string, extra = {}) => ({
  environmentId: env,
  id: id as ProjectId,
  title,
  workspaceRoot: root,
  ...extra,
});
const projects = [
  project("scratch", "No project", "/scratch", { isScratch: true }),
  project("mine", "My app", "/me/app"),
  project("co", "Company app", "/co/app"),
  project("former-scratch", "No project", "/me/previous-scratch"),
  project("legacy", "No project", "/Users/user-a/.t3/scratch", { legacyScratch: true }),
];
const threads = [
  thread("in-mine", "mine", "Notes"),
  thread("other-mine", "mine", "Other notes"),
  thread("in-co", "co", "Guild invites"),
  thread("loose", "scratch", "Scratch pad"),
  thread("old-loose", "legacy", "Old pad"),
];

vi.mock("../state/entities", () => ({
  readProjects: () => projects,
  readProject: (ref: { projectId: string }) => projects.find((p) => p.id === ref.projectId) ?? null,
  readThreadShell: (ref: { threadId: string }) =>
    threads.find((t) => t.id === ref.threadId) ?? null,
  readThreadShells: () => threads,
}));

const ref = (id: string) => ({ environmentId: env, threadId: id as ThreadId });
const labels = (items: ReadonlyArray<ContextMenuItem<string>>) => items.map((item) => item.label);
const find = (items: ReadonlyArray<ContextMenuItem<string>>, label: string) =>
  items.find((item) => item.label === label);
/** The items of the Orchestrator submenu, where every role item lives. */
const roles = (menu: { items: ReadonlyArray<ContextMenuItem<string>> }) =>
  find(menu.items, "Orchestrator")!.children!;

beforeEach(() => {
  vi.mocked(runAtomCommand).mockReset();
  useOrchestrators.setState({ byRelay: {} });
  useQuestion.setState({ question: null, busy: false });
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [
      {
        id: "company",
        name: "Company",
        kind: "enterprise",
        projectKeys: [`path:${env}:/co/app`],
        updatedAt: "2026-12-01T00:00:00Z",
        relay: { origin: "https://relay.example.com", displayName: "Company" },
      },
    ],
    activeId: null,
  });
});

describe("the thread menu's Banneret items", () => {
  it("offers Move to… and one Orchestrator submenu with Make my main orchestrator per workspace", () => {
    const menu = banneretThreadMenu(ref("in-mine"))!;
    expect(labels(menu.items)).toEqual(["Move to…", "Orchestrator"]);
    expect(labels(roles(menu))).toEqual([
      "Make my main orchestrator for Personal",
      "Make my main orchestrator for Company",
      "Use as this project's orchestrator",
    ]);
  });

  it("lists same-machine projects across workspaces and disables the current project", () => {
    const moveTo = find(banneretThreadMenu(ref("in-mine"))!.items, "Move to…")!;
    expect(labels(moveTo.children!)).toEqual([
      "Workshop",
      "No project",
      "Personal",
      "My app",
      "No project (project)",
      "Company",
      "Company app",
    ]);
    expect(find(moveTo.children!, "No project (project)")).toMatchObject({
      detail: "/me/previous-scratch",
    });
    expect(find(moveTo.children!, "My app")).toMatchObject({ disabled: true, checked: true });
    expect(find(moveTo.children!, "Company app")).toMatchObject({ disabled: false });
  });

  it.each([
    ["No project", null, 'Move "Notes" to No project?'],
    ["No project (project)", "former-scratch", 'Move "Notes" to No project (project)?'],
  ])(
    "selects %s and names the destination in the confirmation",
    async (label, projectId, title) => {
      vi.mocked(runAtomCommand).mockResolvedValue(
        AsyncResult.success({ mode: "move", endedRoles: [] }) as never,
      );
      const menu = banneretThreadMenu(ref("in-mine"))!;
      const destination = find(find(menu.items, "Move to…")!.children!, label)!;
      expect(destination).toMatchObject({ disabled: false });
      await menu.run(destination.id as `banneret-${string}`);
      expect(runAtomCommand).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        environmentId: env,
        input: { threadId: "in-mine", projectId },
      });
      expect(useQuestion.getState().question?.title).toBe(title);
    },
  );

  it("lists workspace destinations even when they have no projects on the machine", () => {
    useWorkspacesStore.setState((state) => ({
      local: [
        ...state.local,
        {
          id: "studio",
          name: "Studio",
          kind: "solo",
          projectKeys: [],
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ],
    }));
    const moveTo = find(banneretThreadMenu(ref("loose"))!.items, "Move to…")!;
    expect(find(moveTo.children!, "Studio")).toMatchObject({ disabled: false });
  });

  it("checks and disables the current No project workspace", () => {
    const moveTo = find(banneretThreadMenu(ref("loose"))!.items, "Move to…")!;
    expect(find(moveTo.children!, "Personal")).toMatchObject({ disabled: true, checked: true });
  });

  it("moves a thread from an earlier scratch root the server flags into the No project home", async () => {
    vi.mocked(runAtomCommand).mockResolvedValue(
      AsyncResult.success({ mode: "move", endedRoles: [] }) as never,
    );
    const menu = banneretThreadMenu(ref("old-loose"))!;
    const home = find(find(menu.items, "Move to…")!.children!, "No project")!;
    expect(home).toMatchObject({ disabled: false });
    expect(home).not.toHaveProperty("checked");
    await menu.run(home.id as `banneret-${string}`);
    expect(runAtomCommand).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      environmentId: env,
      input: { threadId: "old-loose", projectId: null },
    });
  });

  it("gives the main orchestrator Retire and Replace, and renames Archive", () => {
    useOrchestrators.setState({
      byRelay: {
        [relayKey({ environmentId: env, relayOrigin: PERSONAL_ORIGIN })]: {
          main: "in-mine" as ThreadId,
          projects: {},
        },
      },
    });
    const menu = banneretThreadMenu(ref("in-mine"))!;
    expect(labels(roles(menu))).toContain("Retire as main orchestrator for Personal");
    expect(labels(roles(menu))).not.toContain("Make my main orchestrator for Personal");
    expect(labels(roles(menu))).toContain("Orchestrator setup…");
    const replace = find(roles(menu), "Replace main orchestrator for Personal…")!;
    expect(labels(replace.children!)).toEqual(["Other notes", "Scratch pad", "Old pad"]);
    const decorated = menu.decorate([{ id: "archive", label: "Archive" }]);
    expect(decorated[0]?.label).toBe("Archive orchestrator");
  });

  it("leaves Archive and the setup item alone for an ordinary thread", () => {
    const menu = banneretThreadMenu(ref("in-mine"))!;
    expect(labels(roles(menu))).not.toContain("Orchestrator setup…");
    expect(menu.decorate([{ id: "archive", label: "Archive" }])[0]?.label).toBe("Archive");
  });

  it("asks Settle, Keep both or Cancel before replacing the main orchestrator", async () => {
    vi.mocked(runAtomCommand).mockResolvedValue(
      AsyncResult.success({ main: null, projects: {} }) as never,
    );
    useOrchestrators.setState({
      byRelay: {
        [relayKey({ environmentId: env, relayOrigin: PERSONAL_ORIGIN })]: {
          main: "other-mine" as ThreadId,
          projects: {},
        },
      },
    });
    const menu = banneretThreadMenu(ref("in-mine"))!;
    const make = find(roles(menu), "Make my main orchestrator for Personal")!;
    await menu.run(make.id as `banneret-${string}`);
    const { question } = useQuestion.getState();
    expect(question?.title).toBe("Settle the current orchestrator Other notes?");
    expect(question?.buttons.map((button) => button.label)).toEqual(["Settle", "Keep both"]);
    expect(vi.mocked(runAtomCommand)).not.toHaveBeenCalled();
    await question?.buttons[0]?.run();
    expect(vi.mocked(runAtomCommand).mock.calls[0]?.[2]).toMatchObject({
      input: { action: "set", threadId: "in-mine", replace: "settle" },
    });
  });

  it("designates at once when the slot is empty and the thread is already in the workspace", async () => {
    vi.mocked(runAtomCommand).mockResolvedValue(
      AsyncResult.success({ main: null, projects: {} }) as never,
    );
    const menu = banneretThreadMenu(ref("in-mine"))!;
    await menu.run(
      find(roles(menu), "Make my main orchestrator for Personal")!.id as `banneret-${string}`,
    );
    expect(useQuestion.getState().question).toBeNull();
    expect(vi.mocked(runAtomCommand).mock.calls[0]?.[2]).toMatchObject({
      input: { action: "set", threadId: "in-mine" },
    });
  });

  it("offers nothing without the operate scope", async () => {
    const session = await import("../state/session");
    vi.spyOn(session, "readEnvironmentScope").mockReturnValue(false);
    expect(banneretThreadMenu(ref("in-mine"))).toBeNull();
  });
});
