import "../index.css";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import { FeatureSettings } from "./FeatureSettings";
import { useFeatureChoices, useFeatureProblems } from "./featuresStore";
import { PersonalRows } from "./PersonalRows";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, expectNoPageScroll, forEachViewport } from "./test/viewports";

const environmentId = EnvironmentId.make("local");
const save = vi.hoisted(() => vi.fn());

vi.mock("../state/environments", async (load) => ({
  ...(await load<typeof import("../state/environments")>()),
  usePrimaryEnvironmentId: () => environmentId,
}));

vi.mock(import("~/environments/primary/target"), async (load) => ({
  ...(await load()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("./featuresStore", async (load) => {
  const actual = await load<typeof import("./featuresStore")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...actual,
    setFeatureCommand: { permissionAtom: () => Atom.make(true) },
    saveFeature: save,
  };
});

function fixture() {
  const cleanup = new DisposableStack();
  cleanup.use(keepBrowserStorage());
  const before = useFeatureChoices.getState();
  cleanup.defer(() => useFeatureChoices.setState(before, true));
  useFeatureChoices.setState({ [environmentId]: [] });
  save.mockImplementation(async (_id, choice) => {
    useFeatureChoices.setState({ [environmentId]: [choice] });
    return true;
  });
  return cleanup;
}

it("hides and restores the Personal orchestrator from its Settings switch", async () => {
  using _fixture = fixture();
  await using screen = await render(
    <SidebarProvider>
      <nav className="w-56 shrink-0">
        <PersonalRows />
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        <FeatureSettings />
      </main>
    </SidebarProvider>,
  );
  const row = screen.getByRole("button", { name: "Main orchestrator" });
  const control = screen.getByRole("switch", { name: "Orchestrators" });
  await expect.element(row).toBeVisible();
  await control.click();
  await expect.element(row).not.toBeInTheDocument();
  expect(save).toHaveBeenLastCalledWith(environmentId, {
    workspaceId: null,
    feature: "orchestrators",
    enabled: false,
  });
  await control.click();
  await expect.element(row).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Today" })).toBeDisabled();
  await expect.element(screen.getByText(/Today needs a relay with a Today view/)).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Pause" })).toBeEnabled();
});

it("shows a recoverable settings error while leaving the switches editable", async () => {
  using resources = fixture();
  const before = useFeatureProblems.getState();
  resources.defer(() => useFeatureProblems.setState(before, true));
  useFeatureProblems.setState({
    [environmentId]: "Damaged feature settings were saved separately.",
  });
  await using screen = await render(<FeatureSettings />);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Damaged feature settings were saved separately.");
  await expect.element(screen.getByRole("switch", { name: "Orchestrators" })).toBeEnabled();
});

for (const theme of ["light", "dark"]) {
  forEachViewport(`Banneret settings in ${theme} mode`, async (at) => {
    using resources = fixture();
    const before = document.documentElement.className;
    resources.defer(() => {
      document.documentElement.className = before;
    });
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("light", theme === "light");
    await using screen = await render(
      <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
        <FeatureSettings />
      </div>,
    );
    const workspace = screen.getByRole("combobox", { name: "Workspace" });
    await expect.element(workspace).toBeVisible();
    expectClickable(workspace.element(), "Workspace");
    expectClickable(
      screen.getByRole("switch", { name: "Orchestrators" }).element(),
      "Orchestrators",
    );
    expectNoPageScroll();
    await at.screenshot();
  });
}
