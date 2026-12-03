import { act, render } from "../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { MemoryModeSettings } from "./MemoryModeSettings";
import { MemoryModeNotice } from "./MemoryModeNotice";
import { useWorkspacesStore } from "./workspacesStore";
import { expectNoPageScroll, expectUnclipped, forEachViewport } from "./test/viewports";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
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

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("chat");
const updatedAt = "2026-12-03T20:00:00Z";
const view = { mode: "layered", updatedAt: null, unavailable: null };
const proposals = [
  { provider: "Claude", file: "testing.md", key: "testing", text: "Use npm test." },
];
const success = (value: unknown) => ({ _tag: "Success", value });

function machine(unavailable: string | null = null) {
  const modes = new Map<string | null, string>();
  respond.mockImplementation(async (_registry, { tag }, { input }) => {
    if (tag === "memory.getMode") {
      const mode = modes.get(input.workspaceId);
      return success({ mode: mode ?? "layered", updatedAt: mode ? updatedAt : null, unavailable });
    }
    if (tag === "memory.setMode") {
      modes.set(input.workspaceId, input.mode);
      return success({ ...view, mode: input.mode, updatedAt });
    }
    if (tag === "memory.importProvider") {
      return success({
        proposals: input.batch === null ? proposals : [],
        staged: input.batch ? 1 : 0,
        skipped: 1,
      });
    }
    throw new Error(tag);
  });
  return modes;
}

function workspaceFixture(): Disposable {
  respond.mockReset();
  const prior = useWorkspacesStore.getState();
  useWorkspacesStore.setState({
    activeId: null,
    local: [{ id: "design", name: "Design", kind: "solo", projectKeys: [], updatedAt }],
    byEnvironment: {},
  });
  return { [Symbol.dispose]: () => useWorkspacesStore.setState(prior, true) };
}

it("cancels the import offer without saving or importing", async () => {
  using _workspace = workspaceFixture();
  const modes = machine();
  await using screen = await render(<MemoryModeSettings environmentId={environmentId} enabled />);
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.selectOptions("banneret_only");
  const dialog = page.getByRole("dialog", { name: "Import learned memory?" });
  await expect.element(dialog.getByRole("button", { name: "Choose files…" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(mode).toHaveValue("layered");
  expect(modes.size).toBe(0);
  expect(respond.mock.calls.some(([, command]) => command.tag === "memory.importProvider")).toBe(
    false,
  );
});

it("skips import for the selected workspace and returns to Layered without a prompt", async () => {
  using _workspace = workspaceFixture();
  const modes = machine();
  await using screen = await render(<MemoryModeSettings environmentId={environmentId} enabled />);
  const workspace = screen.getByRole("combobox", { name: "Workspace" });
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await workspace.selectOptions("design");
  await expect.element(mode).toBeEnabled();
  await mode.selectOptions("banneret_only");
  await page.getByRole("button", { name: "Skip import" }).click();
  await expect.element(mode).toHaveValue("banneret_only");
  expect(modes.get("design")).toBe("banneret_only");
  await workspace.selectOptions("");
  await expect.element(mode).toHaveValue("layered");
  await workspace.selectOptions("design");
  await expect.element(mode).toHaveValue("banneret_only");
  await mode.selectOptions("layered");
  await expect.element(mode).toHaveValue("layered");
  await expect
    .element(
      screen.getByText("Banneret notes stay, and provider memory resumes from the next session."),
    )
    .toBeVisible();
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(respond.mock.calls.some(([, command]) => command.tag === "memory.importProvider")).toBe(
    false,
  );
});

it("previews only scanned proposals, identifies their source, and stages them on explicit confirmation", async () => {
  using _workspace = workspaceFixture();
  const modes = machine();
  await using screen = await render(<MemoryModeSettings environmentId={environmentId} enabled />);
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.selectOptions("banneret_only");
  const dialog = page.getByRole("dialog", { name: "Import learned memory?" });
  await expect.element(dialog).toBeVisible();
  const fileInput = dialog.element().querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(() => {
    const picked = new DataTransfer();
    picked.items.add(new File(["Use npm test."], "testing.md"));
    picked.items.add(new File(["-----BEGIN PRIVATE KEY-----"], "private.md"));
    fileInput.files = picked.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await dialog.getByRole("combobox", { name: "Provider" }).selectOptions("Claude");
  await expect.element(dialog.getByText("Claude · testing.md")).toBeVisible();
  await expect.element(dialog.getByText("Use npm test.")).toBeVisible();
  await expect
    .element(
      dialog.getByText(
        "Some files were skipped because they were unsupported, too large, or contained private text.",
      ),
    )
    .toBeVisible();
  expect(dialog.getByText(/private.md|BEGIN PRIVATE KEY/).query()).toBeNull();
  expect(modes.size).toBe(0);
  await dialog.getByRole("button", { name: "Import proposals" }).click();
  await expect.element(mode).toHaveValue("banneret_only");
  const imports = respond.mock.calls.filter(
    ([, command]) => command.tag === "memory.importProvider",
  );
  expect(imports.map(([, , { input }]) => input.batch)).toEqual([null, expect.any(String)]);
});

it("explains when Banneret-only is unavailable and leaves Layered selectable", async () => {
  using _workspace = workspaceFixture();
  machine("Automatic memory capture has no available model.");
  await using screen = await render(<MemoryModeSettings environmentId={environmentId} enabled />);
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toHaveValue("layered");
  await expect
    .element(screen.getByText("Automatic memory capture has no available model."))
    .toBeVisible();
  expect((mode.element() as HTMLSelectElement).options[1]?.disabled).toBe(true);
});

const notices = [
  ["layered", null, "This session started in Layered. The new mode applies from its next session."],
  ["unconfirmed", null, "The Hub could not confirm that provider memory is off for this session."],
  [
    "unavailable",
    "Banneret-only is not available for Cursor.",
    "Banneret-only is not available for Cursor.",
  ],
] as const;

it.each(notices)("shows the %s thread notice", async (session, sessionReason, message) => {
  respond.mockResolvedValue(
    success({ ...view, mode: "banneret_only", updatedAt, session, sessionReason }),
  );
  await using screen = await render(
    <MemoryModeNotice {...{ environmentId, threadId }} revision="1" />,
  );
  await expect.element(screen.getByText(message)).toBeVisible();
});

for (const theme of ["light", "dark"]) {
  forEachViewport(`Memory mode and import offer in ${theme}`, async (at) => {
    using _workspace = workspaceFixture();
    const root = document.documentElement;
    const before = root.className;
    using cleanup = new DisposableStack();
    cleanup.defer(() => {
      root.className = before;
    });
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    machine();
    await using screen = await render(
      <div className="mx-auto max-w-3xl bg-background p-4 text-foreground">
        <MemoryModeSettings environmentId={environmentId} enabled />
      </div>,
    );
    const mode = screen.getByRole("combobox", { name: "Memory mode" });
    await expect.element(mode).toBeEnabled();
    expectUnclipped(mode.element(), "memory mode", "x");
    await mode.selectOptions("banneret_only");
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    expectUnclipped(dialog.element(), "import offer", "x");
    expectUnclipped(
      dialog.getByRole("button", { name: "Choose files…" }).element(),
      "choose files",
      "both",
    );
    expectNoPageScroll();
    await at.screenshot();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    respond.mockResolvedValue(
      success({
        ...view,
        mode: "banneret_only",
        updatedAt,
        session: "unconfirmed",
        sessionReason: null,
      }),
    );
    await screen.rerender(
      <div className="mx-auto max-w-3xl bg-background p-4 text-foreground">
        <MemoryModeNotice {...{ environmentId, threadId }} revision="1" />
      </div>,
    );
    const notice = screen.getByRole("status");
    await expect.element(notice).toBeVisible();
    expectUnclipped(notice.element(), "memory strip notice");
    expectNoPageScroll();
  });
}
