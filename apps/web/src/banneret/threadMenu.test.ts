import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { askProjectOrchestrators } from "./projectOffers";
import { useRightPanelStore } from "../rightPanelStore";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { personKey, useSurfaceState } from "./orchestratorSurface/surfaceState";
import { banneretThreadMenu } from "./threadMenu";
import { closeMovePicker, useMovePicker, useQuestion } from "./threadMoveStore";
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
      "Make my main orchestrator for Default",
      "Make my main orchestrator for Company",
      "Use as this project's orchestrator",
    ]);
  });

  it("Move to… is one plain item that opens the picker", async () => {
    const menu = banneretThreadMenu(ref("in-mine"))!;
    const moveTo = find(menu.items, "Move to…")!;
    expect(moveTo.children).toBeUndefined();
    expect(menu.decorate([{ id: "move-workspace", label: "Move to project…" }])).toEqual([]);
    await menu.run(moveTo.id as `banneret-${string}`);
    expect(useMovePicker.getState().ref).toEqual(ref("in-mine"));
    closeMovePicker();
  });

  it("gives the main orchestrator Retire and Replace, opens Setup, and renames Archive", async () => {
    useOrchestrators.setState({
      byRelay: {
        [relayKey({ environmentId: env, relayOrigin: PERSONAL_ORIGIN })]: {
          main: "in-mine" as ThreadId,
          projects: {},
        },
      },
    });
    const menu = banneretThreadMenu(ref("in-mine"))!;
    expect(labels(roles(menu))).toContain("Retire as main orchestrator for Default");
    expect(labels(roles(menu))).not.toContain("Make my main orchestrator for Default");
    const setup = find(roles(menu), "Orchestrator setup…")!;
    const thread = ref("in-mine");
    await menu.run(setup.id as `banneret-${string}`);
    expect(
      useRightPanelStore.getState().byThreadKey[scopedThreadKey(thread)]?.activeSurfaceId,
    ).toBe("orchestrator");
    expect(useSurfaceState.getState().byPerson[personKey(PERSONAL_ORIGIN, undefined)]?.tab).toBe(
      "setup",
    );
    const replace = find(roles(menu), "Replace main orchestrator for Default…")!;
    expect(labels(replace.children!)).toEqual(["Other notes", "Scratch pad", "Old pad"]);
    const decorated = menu.decorate([{ id: "archive", label: "Archive" }]);
    expect(decorated[0]?.label).toBe("Archive orchestrator");
  });

  it("leaves Archive and the setup item alone for an ordinary thread", () => {
    const menu = banneretThreadMenu(ref("in-mine"))!;
    expect(labels(roles(menu))).not.toContain("Orchestrator setup…");
    expect(menu.decorate([{ id: "archive", label: "Archive" }])[0]?.label).toBe("Archive");
  });

  it("reclaims the current main after a peer replacement and keeps the peer thread", async () => {
    const relayOrigin = "https://relay.example.com";
    useOrchestrators.setState({
      byRelay: {
        [relayKey({ environmentId: env, relayOrigin })]: {
          main: "in-co" as ThreadId,
          projects: {},
          elsewhere: [
            {
              role: "main",
              slot: "main",
              threadId: "peer-main" as ThreadId,
              environmentId: "peer" as EnvironmentId,
              machineId: "peer-machine",
              machine: "Peer",
              online: true,
            },
          ],
        },
      },
    });
    vi.mocked(runAtomCommand).mockResolvedValue(
      AsyncResult.success({ main: "in-co", projects: {} }) as never,
    );
    const menu = banneretThreadMenu(ref("in-co"))!;
    const reclaim = find(roles(menu), "Reclaim main orchestrator for Company")!;
    await menu.run(reclaim.id as `banneret-${string}`);
    expect(vi.mocked(runAtomCommand)).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      environmentId: env,
      input: { action: "set", threadId: "in-co", relayOrigin, replace: "keep" },
    });
  });

  it("offers no Settle for a Default main on a linked machine, only one here as well", async () => {
    vi.mocked(runAtomCommand).mockResolvedValue(
      AsyncResult.success({ main: "in-mine", projects: {} }) as never,
    );
    useOrchestrators.setState({
      byRelay: {
        [relayKey({ environmentId: env, relayOrigin: PERSONAL_ORIGIN })]: {
          main: null,
          projects: {},
          elsewhere: [
            {
              role: "main",
              slot: "main",
              threadId: "peer-main" as ThreadId,
              environmentId: "peer" as EnvironmentId,
              machineId: "peer",
              machine: "Studio",
              online: false,
            },
          ],
        },
      },
    });
    const menu = banneretThreadMenu(ref("in-mine"))!;
    const make = find(roles(menu), "Make my main orchestrator for Default")!;
    await menu.run(make.id as `banneret-${string}`);
    const { question } = useQuestion.getState();
    expect(question?.title).toBe("Set up a second main orchestrator?");
    expect(question?.lines[0]).toContain("on Studio, which is offline");
    expect(question?.buttons.map((button) => button.label)).toEqual(["Set up here too"]);
    expect(vi.mocked(runAtomCommand)).not.toHaveBeenCalled();
    await question?.buttons[0]?.run();
    expect(vi.mocked(runAtomCommand).mock.calls[0]?.[2]).toMatchObject({
      input: { action: "set", threadId: "in-mine", replace: "keep" },
    });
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
    const make = find(roles(menu), "Make my main orchestrator for Default")!;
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
      find(roles(menu), "Make my main orchestrator for Default")!.id as `banneret-${string}`,
    );
    expect(useQuestion.getState().question).toBeNull();
    expect(vi.mocked(runAtomCommand).mock.calls[0]?.[2]).toMatchObject({
      input: { action: "set", threadId: "in-mine" },
    });
  });

  it("undoes Never for this project on the first click, from what was already read", async () => {
    const list = (neverFor: ReadonlyArray<string>) =>
      AsyncResult.success({ offers: [], neverFor }) as never;
    vi.mocked(runAtomCommand).mockResolvedValue(list(["mine"]));
    await askProjectOrchestrators(env, { kind: "list", workspaceId: "personal" });
    vi.mocked(runAtomCommand).mockClear();

    const menu = banneretThreadMenu(ref("in-mine"))!;
    // Building the menu asked the server nothing.
    expect(vi.mocked(runAtomCommand)).not.toHaveBeenCalled();
    expect(labels(menu.items)).toContain("Offer a project orchestrator again");
    expect(labels(banneretThreadMenu(ref("in-co"))!.items)).not.toContain(
      "Offer a project orchestrator again",
    );

    vi.mocked(runAtomCommand).mockResolvedValue(list([]));
    await menu.run("banneret-offer-again");
    expect(vi.mocked(runAtomCommand).mock.calls[0]?.[2]).toMatchObject({
      input: { kind: "offersOn", workspaceId: "personal", projectId: "mine" },
    });
    expect(labels(banneretThreadMenu(ref("in-mine"))!.items)).not.toContain(
      "Offer a project orchestrator again",
    );
  });

  it("offers nothing without the operate scope", async () => {
    const session = await import("../state/session");
    vi.spyOn(session, "readEnvironmentScope").mockReturnValue(false);
    expect(banneretThreadMenu(ref("in-mine"))).toBeNull();
  });
});
