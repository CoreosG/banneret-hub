import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { MemoryImportSetting } from "./MemoryTransfer";
import { useFeatureChoices } from "./featuresStore";
import { act, render } from "../../test/render";
import { MemorySettings } from "./MemorySettings";
import {
  expectNoOverlap,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../components/settings/SettingsScopeContext", async (load) => ({
  ...(await load<typeof import("../components/settings/SettingsScopeContext")>()),
  useSettingsScope: () => ({
    scope: { kind: "all" },
    connectedEnvironments: [
      { environmentId: "local", label: "Local" },
      { environmentId: "remote", label: "Remote" },
    ],
  }),
}));

const respond = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag.startsWith("memory.")
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(true) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});

it("changes only the selected environment and preserves its switch on a failed write", async () => {
  let failWrite = false;
  respond.mockImplementation(async (_registry, { tag }, { input }) => {
    if (tag === "memory.setSetting")
      return failWrite ? { _tag: "Failure" } : { _tag: "Success", value: input.enabled };
    return {
      _tag: "Success",
      value:
        tag === "memory.getMode" ? { mode: "layered", updatedAt: null, unavailable: null } : false,
    };
  });
  await using screen = await render(<MemorySettings />);
  const remote = screen.getByRole("switch", { name: "Use Banneret memory on Remote" });
  const local = screen.getByRole("switch", { name: "Use Banneret memory on Local" });
  await expect.element(remote).toBeEnabled();
  await remote.click();
  await expect.element(remote).toBeChecked();
  await expect.element(local).not.toBeChecked();
  expect(
    respond.mock.calls.findLast(([, command]) => command.tag === "memory.setSetting")?.[2],
  ).toEqual({ environmentId: "remote", input: { enabled: true } });
  failWrite = true;
  await remote.click();
  await expect.element(screen.getByText("Could not save memory setting.")).toBeVisible();
  await expect.element(remote).toBeChecked();
});

it("shows the Wake agents settings search target", async () => {
  respond.mockResolvedValue({ _tag: "Success", value: false });
  await using screen = await render(<MemorySettings />);
  expect(document.getElementById("agent-wake")).not.toBeNull();
  await expect.element(screen.getByText("Who can wake your agents")).toBeVisible();
});

it("clears the open memory picker when Orchestrators is switched off", async () => {
  const local = EnvironmentId.make("local");
  const thread = ThreadId.make("company-orchestrator");
  const prior = useFeatureChoices.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => useFeatureChoices.setState(prior, true));
  respond.mockImplementation(async (_registry, command) => ({
    _tag: "Success",
    value:
      command.tag === "memory.targets"
        ? useFeatureChoices.getState()[local]?.some((choice) => !choice.enabled)
          ? []
          : [thread]
        : null,
  }));
  await using screen = await render(<MemoryImportSetting environmentId={local} />);
  const copies = screen.getByRole("heading", { name: "Memory copies" });
  // Shown before an orchestrator is chosen, and once (not twice) after.
  await expect.element(copies).toBeVisible();
  const open = screen.getByRole("button", { name: "Manage memory and workflow reviews" });
  await open.click();
  await expect.element(copies).toBeVisible();
  expect(copies.elements()).toHaveLength(1);
  const picker = screen.getByRole("combobox", { name: "Memory for chat" });
  await expect.element(picker).toHaveTextContent("Untitled orchestrator");
  await act(() =>
    useFeatureChoices.setState({
      [local]: [{ workspaceId: "company", feature: "orchestrators", enabled: false }],
    }),
  );
  await expect.element(picker).not.toBeInTheDocument();
  await open.click();
  await expect
    .element(screen.getByText("Designate an orchestrator chat to manage notes."))
    .toBeVisible();
  await expect.element(copies).toBeVisible();
});

for (const theme of ["light", "dark"]) {
  forEachViewport(`Chat memory settings in ${theme} mode`, async (at) => {
    using resources = new DisposableStack();
    const root = document.documentElement;
    const before = root.className;
    resources.defer(() => {
      root.className = before;
    });
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    respond.mockImplementation(async (_registry, { tag }) => ({
      _tag: "Success",
      value:
        tag === "memory.targets"
          ? [ThreadId.make("orchestrator")]
          : tag === "memory.workflow"
            ? { weekly: true }
            : tag === "memory.repoSetting"
              ? { url: "", enterprise: true }
              : tag === "memory.getSetting"
                ? false
                : null,
    }));
    await using screen = await render(
      <div className="flex h-dvh overflow-hidden bg-background text-foreground">
        <aside className="w-56 shrink-0 border-r p-4">Settings</aside>
        <main className="min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto max-w-3xl p-4">
            <MemorySettings />
          </div>
        </main>
      </div>,
    );
    await screen
      .getByRole("button", { name: "Manage memory and workflow reviews" })
      .first()
      .click();
    const repository = screen.getByRole("textbox", { name: "Private GitHub repository" });
    await expect.element(repository).toBeEnabled();
    const controls = {
      title: screen.getByRole("heading", { name: "Use Banneret memory on Local" }).element(),
      memory: screen.getByRole("switch", { name: "Use Banneret memory on Local" }).element(),
      picker: screen.getByRole("combobox", { name: "Memory for chat" }).element(),
      weekly: screen.getByRole("switch", { name: "Weekly workflow review" }).element(),
      repository: repository.element(),
      folder: screen.getByRole("button", { name: "Import memory folder" }).element(),
      files: screen.getByRole("button", { name: "Import provider notes" }).element(),
    };
    expect(controls.title.getBoundingClientRect().height).toBeLessThan(42);
    expectNoOverlap(controls);
    for (const [label, element] of Object.entries(controls)) expectUnclipped(element, label, "x");
    expectNoPageScroll();
    screen
      .getByRole("heading", { name: "Memory and skills from Banneret Hub" })
      .element()
      .scrollIntoView();
    await at.screenshot();
  });
}
