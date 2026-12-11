// "Continue on another machine", and an agent's request to move, offer only the projects the move
// would accept.
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId, type ThreadHandoffOption } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { HandoffRequestCard } from "../components/chat/HandoffRequestCard";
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
vi.mock(import("../state/threadHandoff"), async (original) => {
  const yes = Atom.make(true);
  return { ...(await original()), canMoveThreadsAtom: (() => yes) as never };
});
vi.mock(import("../state/peerLinks"), async (original) => ({
  ...(await original()),
  useLinkableMachines: (() => []) as never,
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

/** The machine's answer for a thread with no Git remote; this client knows two projects there. */
function offer(option: ThreadHandoffOption) {
  world.options = [option];
  world.synced = [
    { environmentId: laptop, id: "docs", title: "Docs" },
    { environmentId: laptop, id: "billing", title: "Billing" },
  ];
}

/** The dialog for that thread. */
function open(option: ThreadHandoffOption) {
  offer(option);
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

/** The card an agent's request to move to the laptop leaves in its thread. */
const mountCard = (option: ThreadHandoffOption) => {
  offer(option);
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HandoffRequestCard
        environmentId={EnvironmentId.make("desk")}
        item={
          {
            type: "handoff_request",
            id: "ask-1",
            threadId: ThreadId.make("t1"),
            environmentId: laptop,
            handoffStatus: "pending",
          } as never
        }
        visibility="local"
      />
    </RegistryContext.Provider>,
  );
};
const card = () => page.getByRole("region", { name: "Move this thread" });
const cardPicker = () => card().getByRole("combobox", { name: "Choose a project" });

it("adds none of the projects it knows to a cut list on an agent's move request", async () => {
  await using _screen = await mountCard(machine({ projectChoicesComplete: true }));
  const move = card().getByRole("button", { name: "Move", exact: true });
  await expect.element(move).toBeDisabled();
  await cardPicker().click();
  await expect.element(project("Docs")).toBeVisible();
  await expect.element(project("Billing")).not.toBeInTheDocument();
  await project("Docs").click();
  await expect.element(move).toBeEnabled();
});

it("adds the projects it knows to an uncut list on an agent's move request", async () => {
  await using _screen = await mountCard(machine());
  await cardPicker().click();
  await expect.element(project("Docs")).toBeVisible();
  await expect.element(project("Billing")).toBeVisible();
});

forEachViewport("continue on another machine with a cut project list", async (at) => {
  using _dialog = open(machine({ projectChoicesComplete: true }));
  await using _screen = await mount();
  await expect.element(picker()).toBeVisible();
  expectClickable(picker().element(), "Choose a project");
  expectNoPageScroll();
  await at.screenshot();
});
