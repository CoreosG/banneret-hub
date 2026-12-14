import { act, render } from "../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { MemoryModeSettings } from "./MemoryModeSettings";
import { MemoryModeNotice } from "./MemoryModeNotice";
import { useWorkspacesStore } from "./workspacesStore";
import {
  expectInside,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
  windowRect,
} from "./test/viewports";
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
  {
    provider: "Claude",
    file: "testing.md",
    key: "testing",
    text: "Use npm test.",
    scope: "project",
  },
];
/** A preview of one new note and one refused file. */
const plan = {
  review: "first-review",
  destination: { orchestrator: "Main chat", main: true, project: "Release app" },
  proposals,
  duplicates: 0,
  conflicts: 0,
  personal: 0,
  rejected: 1,
  saved: 0,
  staged: 0,
  changed: false,
};
const submitted = { ...plan, proposals: [], staged: 1 };
const success = (value: unknown) => ({ _tag: "Success", value });
const failure = { _tag: "Failure" };

function machine(
  unavailable: string | null = null,
  importing: (input: { review: string | null }) => unknown = (input) =>
    success(input.review === null ? plan : submitted),
  modeFailures = 0,
) {
  const modes = new Map<string | null, string>();
  respond.mockImplementation(async (_registry, { tag }, { input }) => {
    if (tag === "memory.getMode") {
      const mode = modes.get(input.workspaceId);
      return success({ mode: mode ?? "layered", updatedAt: mode ? updatedAt : null, unavailable });
    }
    if (tag === "memory.setMode") {
      if (modeFailures-- > 0) return failure;
      modes.set(input.workspaceId, input.mode);
      return success({ ...view, mode: input.mode, updatedAt });
    }
    if (tag === "memory.importProvider") return importing(input);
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
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  // By click: a keyboard pick depends on highlight timing and on where an earlier test left the pointer.
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
  const dialog = page.getByRole("dialog", { name: "Import learned memory?" });
  await expect.element(dialog.getByRole("button", { name: "Choose files…" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(mode).toHaveTextContent("Layered");
  expect(modes.size).toBe(0);
  expect(respond.mock.calls.some(([, command]) => command.tag === "memory.importProvider")).toBe(
    false,
  );
});

it("skips import for the selected workspace and returns to Layered without a prompt", async () => {
  using _workspace = workspaceFixture();
  const modes = machine();
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const workspace = screen.getByRole("combobox", { name: "Workspace" });
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await workspace.selectOptions("design");
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
  await page.getByRole("button", { name: "Skip import" }).click();
  await expect.element(mode).toHaveTextContent("Banneret-only");
  expect(modes.get("design")).toBe("banneret_only");
  await workspace.selectOptions("");
  await expect.element(mode).toHaveTextContent("Layered");
  await workspace.selectOptions("design");
  await expect.element(mode).toHaveTextContent("Banneret-only");
  await mode.click();
  await page.getByRole("option", { name: "Layered" }).click();
  await expect.element(mode).toHaveTextContent("Layered");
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
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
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
        "1 file not imported: unsupported, too large, over the 16-file limit or containing private text.",
      ),
    )
    .toBeVisible();
  // Where the notes go, before anyone agrees to it.
  await expect.element(dialog.getByText(/into Default on Test box/)).toBeVisible();
  await expect.element(dialog.getByText(/main orchestrator “Main chat”/)).toBeVisible();
  await expect.element(dialog.getByText("Only the project Release app")).toBeVisible();
  expect(dialog.getByText(/private.md|BEGIN PRIVATE KEY/).query()).toBeNull();
  expect(modes.size).toBe(0);
  await dialog.getByRole("button", { name: "Import proposals" }).click();
  await expect.element(mode).toHaveTextContent("Banneret-only");
  const imports = respond.mock.calls.filter(
    ([, command]) => command.tag === "memory.importProvider",
  );
  expect(imports.map(([, , { input }]) => input.review)).toEqual([null, "first-review"]);
  expect(new Set(imports.map(([, , { input }]) => input.batch)).size).toBe(1);
});

it("explains when Banneret-only is unavailable and leaves Layered selectable", async () => {
  using _workspace = workspaceFixture();
  machine("Automatic memory capture has no available model.");
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toHaveTextContent("Layered");
  await expect
    .element(screen.getByText("Automatic memory capture has no available model."))
    .toBeVisible();
  await mode.click();
  await expect
    .element(page.getByRole("option", { name: "Banneret-only" }))
    .toHaveAttribute("aria-disabled", "true");
});

it("offers only Layered when Banneret memory is off, even with a saved Banneret-only mode", async () => {
  using _workspace = workspaceFixture();
  const modes = machine("Built-in memory is off or unavailable in this workspace.");
  modes.set(null, "banneret_only");
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled={false} />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await expect.element(mode).toHaveTextContent("Layered");
  await expect
    .element(screen.getByText("Turn on Banneret memory to choose Banneret-only."))
    .toBeVisible();
  await mode.click();
  const options = page.getByRole("listbox");
  await expect.element(options.getByRole("option", { name: "Layered" })).toBeVisible();
  expect(options.getByRole("option").elements()).toHaveLength(1);
  expect(modes.get(null)).toBe("banneret_only");
});

const commandsSent = (tag: string) =>
  respond.mock.calls.filter(([, command]) => command.tag === tag).map(([, , { input }]) => input);

/** Picks files in an open offer and names their provider. */
async function choose(...files: File[]) {
  const dialog = page.getByRole("dialog", { name: "Import learned memory?" });
  await expect.element(dialog).toBeVisible();
  const fileInput = dialog.element().querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(() => {
    const picked = new DataTransfer();
    for (const file of files) picked.items.add(file);
    fileInput.files = picked.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await dialog.getByRole("combobox", { name: "Provider" }).selectOptions("Claude");
  return dialog;
}

const testingFile = () => new File(["Use npm test."], "testing.md");

it("asks for a fresh review after a refused or failed import, without turning the mode on", async () => {
  using _workspace = workspaceFixture();
  let reviews = 0;
  const submissions = [
    success({ ...plan, proposals: [], changed: true }),
    failure,
    success(submitted),
  ];
  const modes = machine(null, (input) =>
    input.review === null
      ? success({ ...plan, review: `review-${++reviews}` })
      : submissions.shift(),
  );
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
  const dialog = await choose(testingFile());
  const importNotes = dialog.getByRole("button", { name: "Import proposals" });
  await importNotes.click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent(
      "This import changed since you reviewed it, so nothing was saved. Review it again.",
    );
  expect(modes.size).toBe(0);
  await importNotes.click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Could not save provider notes for review. Review the list and try again.");
  expect(modes.size).toBe(0);
  await importNotes.click();
  await expect.element(mode).toHaveTextContent("Banneret-only");
  // Each submission carries the review shown just before it.
  expect(
    commandsSent("memory.importProvider").flatMap(({ review }) => (review ? [review] : [])),
  ).toEqual(["review-1", "review-2", "review-3"]);
});

it("saves only the mode on a retry after the notes are staged", async () => {
  using _workspace = workspaceFixture();
  const modes = machine(null, undefined, 1);
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
  const dialog = await choose(testingFile());
  await dialog.getByRole("button", { name: "Import proposals" }).click();
  await expect
    .element(dialog.getByText("1 proposal saved for review. Banneret-only is not on yet."))
    .toBeVisible();
  expect(modes.size).toBe(0);
  expect(dialog.getByRole("button", { name: "Skip import" }).query()).toBeNull();
  await dialog.getByRole("button", { name: "Enable Banneret-only" }).click();
  await expect.element(mode).toHaveTextContent("Banneret-only");
  expect(commandsSent("memory.importProvider")).toHaveLength(2);
});

it("finds notes it already saved when the answer to a submission was lost", async () => {
  using _workspace = workspaceFixture();
  let stored = false;
  const modes = machine(null, (input) => {
    if (input.review !== null) {
      stored = true;
      return failure;
    }
    return success(stored ? { ...plan, proposals: [], rejected: 0, saved: 1 } : plan);
  });
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
  const dialog = await choose(testingFile());
  await dialog.getByRole("button", { name: "Import proposals" }).click();
  const enable = dialog.getByRole("button", { name: "Enable Banneret-only" });
  await expect.element(enable).toBeVisible();
  expect(dialog.getByRole("alert").query()).toBeNull();
  expect(modes.size).toBe(0);
  await enable.click();
  await expect.element(mode).toHaveTextContent("Banneret-only");
});

it("offers no import when nothing is new and counts what it left out", async () => {
  using _workspace = workspaceFixture();
  const modes = machine(null, () =>
    success({ ...plan, proposals: [], duplicates: 1, conflicts: 2, personal: 1, rejected: 0 }),
  );
  await using screen = await render(
    <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />,
  );
  const mode = screen.getByRole("combobox", { name: "Memory mode" });
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await page.getByRole("option", { name: "Banneret-only" }).click();
  const dialog = await choose(testingFile());
  await expect
    .element(dialog.getByText("Nothing new to import. Choose other files or skip the import."))
    .toBeVisible();
  for (const line of [
    "1 note not added again: already saved or repeated.",
    "2 notes not imported: another note already uses the same name. Existing notes are not changed.",
    "1 personal note not imported into workspace memory.",
  ])
    await expect.element(dialog.getByText(line)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Import proposals" }).query()).toBeNull();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(mode).toHaveTextContent("Layered");
  expect(modes.size).toBe(0);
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
    // A mixed batch: one new note beside every kind that is left out. Then nothing new at all.
    const mixed = { ...plan, duplicates: 1, conflicts: 1, personal: 1 };
    let answer: unknown = mixed;
    machine(null, () => success(answer));
    await using screen = await render(
      <div className="mx-auto max-w-3xl bg-background p-4 text-foreground">
        <MemoryModeSettings environmentId={environmentId} label="Test box" enabled />
      </div>,
    );
    const mode = screen.getByRole("combobox", { name: "Memory mode" });
    await expect.element(mode).toBeEnabled();
    expectUnclipped(mode.element(), "memory mode", "x");
    await mode.click();
    const options = page.getByRole("listbox");
    const banneretOnly = options.getByRole("option", { name: "Banneret-only" });
    await expect.element(banneretOnly).toBeVisible();
    expectInside(options.element(), windowRect(), "memory mode options");
    expectUnclipped(banneretOnly.element(), "Banneret-only option", "both");
    await at.screenshot();
    await banneretOnly.click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    expectUnclipped(dialog.element(), "import offer", "x");
    expectUnclipped(
      dialog.getByRole("button", { name: "Choose files…" }).element(),
      "choose files",
      "both",
    );
    expectNoPageScroll();
    const review = await choose(testingFile());
    await expect.element(review.getByText("Use npm test.")).toBeVisible();
    for (const name of ["Cancel", "Skip import", "Import proposals"])
      expectUnclipped(review.getByRole("button", { name }).element(), name, "both");
    expectUnclipped(review.element(), "import review", "x");
    const leftOut = review.getByRole("list", { name: "Not imported" });
    await expect.element(leftOut).toBeVisible();
    expect(leftOut.getByRole("listitem").elements()).toHaveLength(4);
    expectUnclipped(leftOut.element(), "left out counts", "x");
    expectNoPageScroll();
    await at.screenshot("review");
    answer = { ...mixed, proposals: [], conflicts: 2 };
    await choose(testingFile());
    const nothing = review.getByText(
      "Nothing new to import. Choose other files or skip the import.",
    );
    await expect.element(nothing).toBeVisible();
    for (const name of ["Cancel", "Skip import", "Choose files…"])
      expectUnclipped(review.getByRole("button", { name }).element(), name, "both");
    expectNoPageScroll();
    await at.screenshot("nothing new");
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
