// "Continue on another machine" offers only the projects the move would accept.
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId, type ThreadHandoffOption } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { ThreadHandoffDialogHost } from "../components/chat/ThreadHandoffDialog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { openThreadHandoffDialog, threadHandoffDialogThreadAtom } from "../state/threadHandoff";
import { expectClickable, expectNoPageScroll, forEachViewport } from "./test/viewports";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const world = vi.hoisted(() => ({
  options: [] as unknown[],
  /** The projects this client has synced from the other machine. */
  synced: [] as unknown[],
}));
vi.mock(import("../state/query"), async (original) => {
  const refresh = () => {};
  return {
    ...(await original()),
    useEnvironmentQuery: (() => ({
      data: { options: world.options },
      error: null,
      refresh,
    })) as never,
  };
});
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: (() => ({ projectId: "scratch" })) as never,
  useProject: (() => null) as never,
  useProjects: (() => world.synced) as never,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentMachines: (() => new Map()) as never,
}));
vi.mock("../hooks/useAddProjectTargets", () => ({ useAddProjectTargets: () => [] }));
vi.mock("../hooks/useLogicalProjectEnvironments", () => ({
  useLogicalProjectEnvironments: () => [],
}));
vi.mock("./HandoffWake", () => ({ HandoffWake: () => null }));

const laptop = EnvironmentId.make("laptop");
const machine = (extra: Partial<ThreadHandoffOption> = {}): ThreadHandoffOption => ({
  environmentId: laptop,
  label: "Laptop",
  projectId: null,
  reason: "Pick a project",
  projectSelectionRequired: true,
  projectChoices: [{ id: ProjectId.make("docs"), title: "Docs" }],
  ...extra,
});

/** The dialog for a thread with no Git remote, which this client also knows two projects for. */
function open(option: ThreadHandoffOption) {
  world.options = [option];
  world.synced = [
    { environmentId: laptop, id: "docs", title: "Docs" },
    { environmentId: laptop, id: "billing", title: "Billing" },
  ];
  openThreadHandoffDialog({
    environmentId: EnvironmentId.make("desk"),
    threadId: ThreadId.make("t1"),
  });
  return {
    [Symbol.dispose]: () => appAtomRegistry.set(threadHandoffDialogThreadAtom, null),
  };
}

const mount = () =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadHandoffDialogHost />
    </RegistryContext.Provider>,
  );

const dialog = () => page.getByRole("dialog", { name: "Continue on another machine" });
const picker = () => dialog().getByRole("combobox", { name: "Choose a project" });
const project = (name: string) => page.getByRole("option", { name, exact: true });

it("adds none of the projects it knows to a list the machine cut", async () => {
  using _dialog = open(machine({ projectChoicesComplete: true }));
  await using _screen = await mount();
  await picker().click();
  await expect.element(project("Docs")).toBeVisible();
  await expect.element(project("Billing")).not.toBeInTheDocument();
  await project("Docs").click();
  await expect.element(dialog().getByRole("button", { name: "Move to Laptop" })).toBeEnabled();
});

it("adds the projects it knows to a list the machine did not cut", async () => {
  using _dialog = open(machine());
  await using _screen = await mount();
  await picker().click();
  await expect.element(project("Docs")).toBeVisible();
  await expect.element(project("Billing")).toBeVisible();
});

it("cannot pick a machine with no project left, and says why", async () => {
  using _dialog = open(
    machine({
      reason: "No project there can take this thread.",
      projectSelectionRequired: false,
      projectChoices: [],
      projectChoicesComplete: true,
    }),
  );
  await using _screen = await mount();
  await expect.element(dialog().getByText("No project there can take this thread.")).toBeVisible();
  await expect
    .element(dialog().getByRole("radio", { name: /Laptop/ }))
    .toHaveAttribute("aria-disabled", "true");
  await expect.element(picker()).not.toBeInTheDocument();
  await expect.element(dialog().getByRole("button", { name: "Move thread" })).toBeDisabled();
});

forEachViewport("continue on another machine with a cut project list", async (at) => {
  using _dialog = open(machine({ projectChoicesComplete: true }));
  await using _screen = await mount();
  await expect.element(picker()).toBeVisible();
  expectClickable(picker().element(), "Choose a project");
  expectNoPageScroll();
  await at.screenshot();
});
