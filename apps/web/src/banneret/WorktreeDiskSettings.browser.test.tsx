// Banneret Hub: Settings → Worktrees shows each connected machine's worktree disk use, and the
// settings search finds it by "disk" and "storage".
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { act, fakeTimers, render } from "../../test/render";
import { expectUnclipped, forEachViewport } from "./test/viewports";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { searchSettings } from "../components/settings/settingsSearch";
import { useEnvironmentIdentities, useEnvironments } from "../state/environments";
import { peerLinkEnvironment } from "../state/peerLinks";
import { WorktreeDiskSection } from "./WorktreeDiskSettings";
import { worktreeDiskRpc } from "./WorktreeDiskLine";

vi.mock("../state/environments", { spy: true });
vi.mock("../state/peerLinks", { spy: true });
vi.mock(import("../components/settings/SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: vi.fn(() => ({
    connectedEnvironments: [{ environmentId: "local" }, { environmentId: "build-host" }],
  })) as never,
}));

it("lists the disk use of every connected machine, with the way to Needs you", async () => {
  using disk = vi.spyOn(worktreeDiskRpc, "disk").mockImplementation(async (environmentId) => ({
    ok: true,
    value:
      environmentId === EnvironmentId.make("local")
        ? { freeBytes: 41 * 2 ** 30, worktreesBytes: 3.2 * 2 ** 30, measuring: false }
        : { freeBytes: null, worktreesBytes: null, measuring: true },
  }));
  using _identities = vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: "local", label: "Ada laptop" },
    { environmentId: "build-host", label: "Build host" },
  ] as never);
  await using _screen = await render(<WorktreeDiskSection />);
  await expect
    .element(page.getByText("Worktrees: 3.2 GiB · 41.0 GiB free on their disk"))
    .toBeVisible();
  await expect.element(page.getByText("Measuring… 0 s", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Ada laptop")).toBeVisible();
  await expect.element(page.getByText("Build host")).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Needs you" }))
    .toHaveAttribute("href", "/needs");
  expect(disk).toHaveBeenCalledTimes(2);
});

it("shows elapsed time during a slow disk read and replaces it with the result", async () => {
  using _timers = fakeTimers();
  const slowMachine = EnvironmentId.make("build-host");
  let finished = false;
  using _disk = vi.spyOn(worktreeDiskRpc, "disk").mockImplementation(async (id) => ({
    ok: true,
    value: {
      freeBytes: 41 * 2 ** 30,
      worktreesBytes: id === slowMachine && !finished ? null : 3.2 * 2 ** 30,
      measuring: id === slowMachine && !finished,
    },
  }));
  using _identities = vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: "local", label: "Laptop" },
    { environmentId: slowMachine, label: "Build host" },
  ] as never);
  await using screen = await render(<WorktreeDiskSection />);
  const row = screen.getByRole("listitem").filter({ hasText: "Build host" });
  expect(row.getByText("Measuring… 0 s", { exact: true }).query()).not.toBeNull();
  expect(row.getByText("41.0 GiB free on their disk", { exact: false }).query()).not.toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(row.getByText("Measuring… 3 s", { exact: true }).query()).not.toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(7000));
  expect(row.getByText("Still measuring — large worktrees take a while").query()).not.toBeNull();

  finished = true;
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(row.getByText("Worktrees: 3.2 GiB · 41.0 GiB free on their disk").query()).not.toBeNull();
  expect(row.getByText(/still measuring/i).query()).toBeNull();
});

it("lists linked machines and reads disk use only when connected", async () => {
  const local = EnvironmentId.make("local");
  const direct = EnvironmentId.make("build-host");
  const connectedPeer = EnvironmentId.make("connected-peer");
  const linkedOnly = EnvironmentId.make("linked-host");
  using _scope = vi.mocked(useSettingsScope).mockReturnValue({
    connectedEnvironments: [
      {
        environmentId: local,
        serverConfig: {
          environment: { capabilities: { peerLinks: true } },
          settings: { linkedEnvironmentsEnabled: true },
        },
      },
      { environmentId: direct },
    ],
  } as never);
  const links = Atom.make(
    AsyncResult.success({
      links: [
        { environmentId: direct, label: "Build host" },
        { environmentId: connectedPeer, label: "Connected peer" },
        { environmentId: linkedOnly, label: "Linked host" },
      ],
    }),
  );
  using names = vi.spyOn(peerLinkEnvironment, "names").mockReturnValue(links as never);
  using disk = vi.spyOn(worktreeDiskRpc, "disk").mockImplementation(async (id) =>
    id === connectedPeer
      ? { ok: false, message: "Disk read failed" }
      : {
          ok: true,
          value: { freeBytes: 41 * 2 ** 30, worktreesBytes: 2 ** 30, measuring: false },
        },
  );
  using _environments = vi.mocked(useEnvironments).mockReturnValue({
    environments: [{ environmentId: connectedPeer, connection: { phase: "connected" } }],
  } as never);
  using _identities = vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local, label: "Laptop" },
    { environmentId: direct, label: "Build host" },
  ] as never);
  await using _screen = await render(<WorktreeDiskSection />);
  const linked = page.getByRole("listitem").filter({ hasText: "Linked host" });
  await expect
    .element(linked.getByText("Connect to this machine to see disk use.", { exact: true }))
    .toBeVisible();
  const peer = page.getByRole("listitem").filter({ hasText: "Connected peer" });
  await expect.element(peer.getByText("Couldn't read disk use", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Build host", { exact: true })).toBeVisible();
  expect(names).toHaveBeenCalledWith({ environmentId: local, input: {} });
  expect(disk.mock.calls.map(([id]) => id)).toEqual([local, direct, connectedPeer]);
});

it("is found in the settings search by disk, storage and space", () => {
  for (const query of ["disk", "storage", "free space", "worktree disk", "unsaved work"]) {
    const found = searchSettings(query).map((item) => item.id);
    expect(found, query).toContain("worktree-disk");
  }
  expect(searchSettings("disk")[0]?.to).toBeDefined();
  expect(searchSettings("worktree disk")[0]?.id).toBe("worktree-disk");
});

forEachViewport("Settings → Worktrees shows disk use for each machine", async (at) => {
  using _disk = vi.spyOn(worktreeDiskRpc, "disk").mockResolvedValue({
    ok: true,
    value: { freeBytes: 41 * 2 ** 30, worktreesBytes: 3.2 * 2 ** 30, measuring: false },
  });
  using _identities = vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: "local", label: "Ada laptop" },
    { environmentId: "build-host", label: "Build host" },
  ] as never);
  await using _screen = await render(<WorktreeDiskSection />);
  const lines = page.getByText("Worktrees: 3.2 GiB · 41.0 GiB free on their disk");
  await expect.element(lines.first()).toBeVisible();
  for (const line of lines.elements()) expectUnclipped(line, "the disk line");
  await at.screenshot();
});
