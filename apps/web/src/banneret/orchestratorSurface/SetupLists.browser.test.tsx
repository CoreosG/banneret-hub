import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { storeEnrolmentView, useEnrolmentStore } from "../enrolmentStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { thread } from "./surface.testkit";
import {
  companySetup,
  fakeSetup,
  fakeWatch,
  NOW,
  personalSetup,
  usageFor,
  watchStatus,
} from "./setup.testkit";
import { SetupTab } from "./SetupTab";
import { forgetSetup, setSetupClient } from "./setupStore";
import { forgetWatch, setWatchClient } from "./watchStore";

const allowed = vi.hoisted(() => ({ value: true }));
const usage = vi.hoisted(() => ({ value: undefined as unknown, person: true }));
vi.mock("./watchRpc", () => ({
  watchCommand: { permissionAtom: () => Atom.make(true) },
  rpcWatchClient: {},
}));
vi.mock("./setupRpc", () => ({
  setupCommand: { permissionAtom: () => Atom.make(allowed.value) },
  rpcSetupClient: {},
}));
vi.mock("../usageGuard/store", () => ({
  useUsageGuard: () => usage.value as never,
  useCanChangeUsageGuard: () => usage.person,
}));

const role = {
  role: "main",
  environmentId: "desk",
  relayOrigin: "https://relay.test",
  projectId: null,
} as never;
const toggled = vi.fn();
function Tab({ workspaceId = "company", folded = [] as string[] }) {
  return (
    <div className="w-[24rem]">
      <SetupTab
        threadRef={thread}
        role={role}
        workspaceId={workspaceId}
        workspaceName={workspaceId === "personal" ? "Default" : "Company workspace"}
        folded={folded}
        toggle={toggled}
        now={NOW}
      />
    </div>
  );
}
const mount = (props: Parameters<typeof Tab>[0] = {}) =>
  render(
    <RouterProvider
      router={
        createRouter({
          routeTree: createRootRoute({ component: () => <Tab {...props} /> }),
          history: createMemoryHistory({ initialEntries: ["/"] }),
        }) as never
      }
    />,
  );
const arrange = (
  tab = companySetup(),
  options: { allowed?: boolean; person?: boolean; workspace?: string } = {},
) => {
  allowed.value = options.allowed ?? true;
  usage.person = options.person ?? true;
  usage.value = usageFor(options.workspace ?? "company");
  const setup = fakeSetup(tab);
  setSetupClient(setup.client);
  forgetSetup();
  setWatchClient(fakeWatch(watchStatus()).client);
  forgetWatch();
  toggled.mockClear();
  return setup;
};
/** Puts the transports and what was read back when the test ends. */
const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    setSetupClient(null);
    forgetSetup();
    setWatchClient(null);
    forgetWatch();
  },
});

it("shows a company's own machines enrolled there, with load, disk and what is wrong", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  using _timers = fakeTimers({ now: NOW, shouldAdvanceTime: true });
  arrange();
  await using screen = await mount();
  await expect.element(screen.getByRole("button", { name: /^Machines/ })).toBeVisible();
  await expect.element(screen.getByText("1 of 2 online")).toBeVisible();
  await expect.element(screen.getByText("Company machines")).toBeVisible();
  await expect.element(screen.getByText("Build machine 1")).toBeVisible();
  await expect
    .element(screen.getByRole("meter", { name: "Load" }))
    .toHaveAttribute("aria-valuenow", "94");
  await expect
    .element(screen.getByRole("meter", { name: "Disk" }))
    .toHaveAttribute("aria-valuenow", "48");
  await expect.element(screen.getByText("Heavy load: new agents will wait.")).toBeVisible();
  await expect.element(screen.getByText("Offline since 2 h ago")).toBeVisible();
  // Nothing the server did not send: no limit, no pool slots, no Default wording.
  await expect.element(screen.getByText(/Limit:/)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/agent slots/)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/No company limits apply/)).not.toBeInTheDocument();
});

it("hides an empty section: a company panel has no Access, and an empty tab draws nothing", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  await using screen = await mount();
  await expect.element(screen.getByRole("button", { name: /^Machines/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Access/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
});

it("lists rules and skills with their source, locks the company's, and filters by source", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  await using screen = await mount();
  await expect.element(screen.getByText("1 set by Company workspace")).toBeVisible();
  await expect.element(screen.getByText("export-invoices")).toBeVisible();
  await expect.element(screen.getByLabelText("Locked by the company")).toBeVisible();
  await expect.element(screen.getByText("write-release-notes")).toBeVisible();
  await screen.getByRole("radio", { name: "Project" }).click();
  await expect.element(screen.getByText("write-release-notes")).toBeVisible();
  await expect.element(screen.getByText("export-invoices")).not.toBeInTheDocument();
  await screen.getByRole("radio", { name: "All" }).click();
  await expect.element(screen.getByText("export-invoices")).toBeVisible();
  // Instructions have no store yet, so no empty group is drawn.
  await expect.element(screen.getByText("Instructions")).not.toBeInTheDocument();
});

it("Default: own devices, access given and given away with Remove, and no company wording", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  using _timers = fakeTimers({ now: NOW, shouldAdvanceTime: true });
  arrange(personalSetup(), { workspace: "personal" });
  await using screen = await mount({ workspaceId: "personal" });
  await expect
    .element(screen.getByText("No company limits apply to your own devices."))
    .toBeVisible();
  await expect
    .element(screen.getByText("Disk is almost full: new agents may fail to save work."))
    .toBeVisible();
  await expect.element(screen.getByText("1 expired")).toBeVisible();
  await expect.element(screen.getByText("This orchestrator can reach")).toBeVisible();
  await expect.element(screen.getByText("Can reach this workspace")).toBeVisible();
  await expect.element(screen.getByText("Full access · expires in 6 days")).toBeVisible();
  await expect.element(screen.getByText("Approval required · expired 2 days ago")).toBeVisible();
  await expect.element(screen.getByText("Can reach this workspace · no expiry")).toBeVisible();
  await expect
    .element(screen.getByText("No company rules apply in the Default workspace."))
    .toBeVisible();
  await expect.element(screen.getByText(/Set by Company workspace/)).not.toBeInTheDocument();
});

it("removes a link and a grant the server lists, and shows what is left", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const setup = arrange(personalSetup(), { workspace: "personal" });
  await using screen = await mount({ workspaceId: "personal" });
  await screen.getByRole("button", { name: "Remove access: Work laptop" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "This removes the link to Work laptop. This machine will no longer reach it.",
    );
  expect(setup.removed).toEqual([]);
  await screen.getByRole("button", { name: "Remove access", exact: true }).click();
  await expect.poll(() => setup.removed.length).toBe(1);
  expect(setup.removed[0]).toEqual({ type: "link", environmentId: "laptop" });
  await expect.element(screen.getByText("Work laptop")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Remove access: Plan the release" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "This removes the grant for Plan the release. It will no longer reach this workspace.",
    );
  await screen.getByRole("button", { name: "Remove access", exact: true }).click();
  await expect.poll(() => setup.removed.length).toBe(2);
  expect(setup.removed[1]).toEqual({ type: "grant", linkId: "l1", threadId: "t1" });
  await expect.element(screen.getByText("Plan the release")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Old desk")).toBeVisible();
});

it("shows the server's refusal plainly, and reads again when the entry is already gone", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const setup = arrange(personalSetup(), { workspace: "personal" });
  await using screen = await mount({ workspaceId: "personal" });
  await expect.element(screen.getByText("Old desk")).toBeVisible();
  setup.refuseWith("not_person");
  await screen.getByRole("button", { name: "Remove access: Old desk" }).click();
  await screen.getByRole("button", { name: "Remove access", exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Only you can do this, from the Hub on your own machine.");
  const before = setup.reads.length;
  setup.refuseWith("not_found");
  await screen.getByRole("button", { name: "Remove access: Old desk" }).click();
  await screen.getByRole("button", { name: "Remove access", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("That access is already gone.");
  await expect.poll(() => setup.reads.length).toBeGreaterThan(before);
});

it("reads and draws nothing for a session that is not a verified person's or cannot operate", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  for (const options of [{ person: false }, { allowed: false }]) {
    const setup = arrange(personalSetup(), { ...options, workspace: "personal" });
    await using screen = await mount({ workspaceId: "personal" });
    await expect
      .element(screen.getByRole("radio", { name: "Reactive" }).or(screen.getByText(/Mode:/)))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^Machines/ })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /^Access/ })).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /^Rules and skills/ }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText(/Remove/)).not.toBeInTheDocument();
    expect(setup.reads).toEqual([]);
  }
});

it("draws no guessed sections when the machine cannot be read", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange().breakReads();
  await using screen = await mount();
  await expect.element(screen.getByTestId("orchestrator-setup")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Machines/ })).not.toBeInTheDocument();
});

it("says why the company's machines can't be listed while its relay cannot give them", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  using stack = new DisposableStack();
  const enrolments = useEnrolmentStore.getState();
  stack.defer(() => useEnrolmentStore.setState(enrolments));
  const relay = (health: "healthy" | "unreachable" | "refused" | "clock_wrong" | "forbidden") =>
    act(() =>
      storeEnrolmentView(thread.environmentId, {
        state: "configured",
        workspaceId: "company",
        relayOrigin: "https://relay.test",
        health,
      }),
    );
  const setup = arrange();
  await using screen = await mount();
  await expect.element(screen.getByText("Build machine 1")).toBeVisible();

  await relay("unreachable");
  const notice = screen.getByText("Company machines can't be listed: relay unreachable.");
  await expect.element(notice).toBeVisible();
  await expect.element(screen.getByText("Build machine 1")).not.toBeInTheDocument();

  // The relay answers again: the notice stays until a new read has landed.
  setup.holdReads();
  const before = setup.reads.length;
  await relay("healthy");
  await expect.poll(() => setup.reads.length).toBeGreaterThan(before);
  await expect.element(notice).toBeVisible();
  setup.release();
  await expect.element(screen.getByText("Build machine 1")).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();

  await relay("refused");
  await expect
    .element(screen.getByText("Company machines can't be listed: the relay refused this machine."))
    .toBeVisible();
  await relay("clock_wrong");
  await expect
    .element(screen.getByText("Company machines can't be listed: this machine's clock is off."))
    .toBeVisible();
  // A relay that forbids something else still lists the machines, and they are shown.
  await relay("forbidden");
  await expect.element(screen.getByText("Build machine 1")).toBeVisible();
});

it("folds a section through the panel's own memory", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  await using screen = await mount({ folded: ["machines"] });
  await expect
    .element(screen.getByRole("button", { name: /^Machines/ }))
    .toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Build machine 1")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Rules and skills/ }).click();
  expect(toggled).toHaveBeenCalledWith("rules");
});

it("removes nothing until it is confirmed, and Cancel leaves the entry as it was", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const setup = arrange(personalSetup(), { workspace: "personal" });
  await using screen = await mount({ workspaceId: "personal" });
  await screen.getByRole("button", { name: "Remove access: Old desk" }).click();
  await expect.element(screen.getByText(/This removes the link to Old desk/)).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(screen.getByText(/This removes the link/)).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Remove access: Old desk" }))
    .toBeVisible();
  expect(setup.removed).toEqual([]);
});

it("starts the Source filter again at All when the workspace changes", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  const tabs = { company: companySetup(), personal: personalSetup() };
  setSetupClient({
    read: async (target) => tabs[target.scope === "personal" ? "personal" : "company"],
    remove: async () => tabs.personal,
  });
  function Both() {
    const [workspaceId, setWorkspaceId] = useState("company");
    return (
      <>
        <button type="button" onClick={() => setWorkspaceId("personal")}>
          Use Default
        </button>
        <Tab workspaceId={workspaceId} />
      </>
    );
  }
  await using screen = await render(
    <RouterProvider
      router={
        createRouter({
          routeTree: createRootRoute({ component: Both }),
          history: createMemoryHistory({ initialEntries: ["/"] }),
        }) as never
      }
    />,
  );
  await screen.getByRole("radio", { name: "Company" }).click();
  await expect.element(screen.getByRole("radio", { name: "Company" })).toBeChecked();
  await expect.element(screen.getByText("review-changes")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Use Default" }).click();
  await expect.element(screen.getByRole("radio", { name: "All" })).toBeChecked();
  await expect.element(screen.getByText("weekly-report")).toBeVisible();
  await expect.element(screen.getByText("review-changes")).toBeVisible();
});

it("a read that began before a removal does not bring the removed entry back", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  using timers = fakeTimers({ now: NOW, shouldAdvanceTime: true });
  const setup = arrange(personalSetup(), { workspace: "personal" });
  await using screen = await mount({ workspaceId: "personal" });
  await expect.element(screen.getByText("Work laptop")).toBeVisible();
  // The next poll begins, and is slow.
  setup.holdReads();
  await vi.advanceTimersByTimeAsync(30_000);
  await expect.poll(() => setup.reads.length).toBeGreaterThan(1);
  await screen.getByRole("button", { name: "Remove access: Work laptop" }).click();
  await screen.getByRole("button", { name: "Remove access", exact: true }).click();
  await expect.poll(() => setup.removed.length).toBe(1);
  await expect.element(screen.getByText("Work laptop")).not.toBeInTheDocument();
  // The slow read now answers with the tab as it was before the removal.
  setup.release();
  await vi.advanceTimersByTimeAsync(1_000);
  await expect.element(screen.getByText("Old desk")).toBeVisible();
  await expect.element(screen.getByText("Work laptop")).not.toBeInTheDocument();
  void timers;
});
