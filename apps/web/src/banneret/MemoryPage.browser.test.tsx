import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { MemoryPage } from "./memoryPage/MemoryPage";
import type { MemoryView, NewNote } from "./memoryView";
import {
  type AtViewport,
  expectUnclipped,
  forEachViewport,
  NARROW_VIEWPORT,
  windowRect,
} from "./test/viewports";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const base = {
  source: "chat",
  why: "",
  flaggedBy: "",
  reason: "",
  version: "1",
  trust: "confirmed",
  kind: "feedback",
};
const note = (key: string, scope: string, text: string, extra: object = {}) => ({
  ...base,
  key,
  scope,
  text,
  ...extra,
});
/** A moment far past any test, so an Undo offer outlasts the checks (the page caps it at five seconds). */
const FAR = Date.UTC(2100, 0, 1);
const notes = [
  note("deploy", "project", "Deploy with the staging script."),
  note("dotfiles", "workspace", "Dotfiles live in the home repo.", { source: "added by you" }),
  note("plain", "personal", "Answer in plain language.", { trust: "pinned", kind: "user" }),
  note("waiting", "workspace", "A proposal waits in To review.", { trust: "proposed" }),
] as never;

function fake(over: Partial<MemoryView> = {}): MemoryView {
  return {
    ref: { environmentId: "e" as never, threadId: "t" as never },
    counts: undefined,
    place: "p",
    notes,
    chat: undefined,
    error: undefined,
    writable: true,
    revision: 0,
    refresh: vi.fn(),
    apply: vi.fn().mockResolvedValue(undefined),
    proposals: undefined as never,
    retarget: vi.fn(),
    add: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue({ undoId: "u1", expiresAt: FAR }),
    undo: vi.fn().mockResolvedValue(undefined),
    ...over,
  } as MemoryView;
}

/** A page whose saved notes show up in its list, as they do once the server has been read again. */
function Saving(props: {
  readonly add?: (input: NewNote) => Promise<void>;
  readonly layers?: readonly NewNote["scope"][];
  readonly start?: readonly object[];
}) {
  const [rows, setRows] = useState<readonly object[]>(props.start ?? (notes as never));
  const view = fake({
    notes: rows as never,
    async add(input) {
      await props.add?.(input);
      const saved = note("added", input.scope, input.text, {
        source: "added by you",
        pathGlobs: input.pathGlobs,
      });
      setRows((current) => [saved, ...current]);
    },
  });
  return <MemoryPage view={view} {...(props.layers ? { layers: props.layers } : {})} />;
}

type Screen = Awaited<ReturnType<typeof render>>;

async function fillNewNote(screen: Screen, text: string, paths = "") {
  await screen.getByRole("button", { name: "New note" }).click();
  const dialog = screen.getByRole("dialog");
  await dialog.getByLabelText("Note", { exact: true }).fill(text);
  await dialog.getByLabelText(/Only when touching these paths/).fill(paths);
  return dialog;
}

it("shows where a saved note applies", async () => {
  const view = fake({
    notes: [
      note("scoped", "project", "Check the lockfile.", {
        file: "package.json",
        pathGlobs: ["src/example.ts", "migrations/**"],
        providers: ["codex"],
      }),
    ] as never,
  });
  await using screen = await render(<MemoryPage view={view} />);
  await expect.element(screen.getByText("package.json")).toBeVisible();
  await expect.element(screen.getByText("src/example.ts, migrations/**")).toBeVisible();
  await expect.element(screen.getByText("codex")).toBeVisible();
});

it("reveals a new note that the search would have hidden", async () => {
  await using screen = await render(
    <Saving layers={["personal"]} start={[note("sum", "personal", "Summarize changes first.")]} />,
  );
  await screen.getByLabelText("Search notes").fill("summarize");
  const dialog = await fillNewNote(screen, "Keep fixtures small.", "src/example.ts");
  await dialog.getByRole("button", { name: "Save note" }).click();
  await expect.element(screen.getByText("Keep fixtures small.")).toBeVisible();
  await expect.element(screen.getByText("src/example.ts")).toBeVisible();
  await expect.element(screen.getByLabelText("Search notes")).toHaveValue("");
});

it("lifts a layer filter that would hide a new note, and keeps a search that shows it", async () => {
  await using screen = await render(<Saving />);
  await screen.getByLabelText("Layer").selectOptions("workspace");
  await screen.getByLabelText("Search notes").fill("staging");
  const dialog = await fillNewNote(screen, "Staging is rebuilt nightly.");
  await dialog.getByRole("radio", { name: "Project" }).click();
  await dialog.getByRole("button", { name: "Save note" }).click();
  await expect.element(screen.getByText("Staging is rebuilt nightly.")).toBeVisible();
  await expect.element(screen.getByLabelText("Layer")).toHaveValue("");
  await expect.element(screen.getByLabelText("Search notes")).toHaveValue("staging");
});

it("keeps the draft and filters when a save fails, and drops the draft on Cancel", async () => {
  const save = Promise.withResolvers<void>();
  await using screen = await render(<Saving add={() => save.promise} />);
  await screen.getByLabelText("Layer").selectOptions("workspace");
  await screen.getByLabelText("Search notes").fill("dotfiles");
  const dialog = await fillNewNote(screen, "Unrelated words.", "src/example.ts");
  const saveButton = dialog.getByRole("button", { name: "Save note" });
  await saveButton.click();
  await expect.element(saveButton).toBeDisabled();
  save.reject(new Error("SQLITE_BUSY: raw detail"));
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Could not save the note. Check it for secrets and try again.");
  expect(screen.getByText(/SQLITE_BUSY/).query()).toBeNull();
  await expect.element(saveButton).toBeEnabled();
  // Once filled, the textarea's text is part of its wrapping label.
  await expect.element(dialog.getByLabelText(/^Note/)).toHaveValue("Unrelated words.");
  await expect
    .element(dialog.getByLabelText(/Only when touching these paths/))
    .toHaveValue("src/example.ts");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => screen.getByRole("dialog").query(), { timeout: 5_000 }).toBeNull();
  await expect.element(screen.getByLabelText("Layer")).toHaveValue("workspace");
  await expect.element(screen.getByLabelText("Search notes")).toHaveValue("dotfiles");
  await screen.getByRole("button", { name: "New note" }).click();
  await expect.element(dialog.getByLabelText("Note", { exact: true })).toHaveValue("");
  await expect.element(dialog.getByLabelText(/Only when touching these paths/)).toHaveValue("");
  expect(dialog.getByRole("alert").query()).toBeNull();
});

it("drops the draft on Escape", async () => {
  await using screen = await render(<MemoryPage view={fake()} />);
  const dialog = await fillNewNote(screen, "Half written.", "/abs");
  await dialog.getByRole("button", { name: "Save note" }).click();
  await expect.element(dialog.getByRole("alert")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => screen.getByRole("dialog").query(), { timeout: 5_000 }).toBeNull();
  await screen.getByRole("button", { name: "New note" }).click();
  await expect.element(dialog.getByLabelText("Note", { exact: true })).toHaveValue("");
  await expect.element(dialog.getByLabelText(/Only when touching these paths/)).toHaveValue("");
  expect(dialog.getByRole("alert").query()).toBeNull();
});

it("keeps the draft after a press beside the dialog", async () => {
  await using screen = await render(<MemoryPage view={fake()} />);
  const dialog = await fillNewNote(screen, "Half written.", "src/example.ts");
  await userEvent.click(document.querySelector('[data-slot="dialog-viewport"]')!, {
    position: { x: 5, y: 5 },
  });
  await expect.poll(() => screen.getByRole("dialog").query(), { timeout: 5_000 }).toBeNull();
  await screen.getByRole("button", { name: "New note" }).click();
  await expect.element(dialog.getByLabelText(/^Note/)).toHaveValue("Half written.");
  await expect
    .element(dialog.getByLabelText(/Only when touching these paths/))
    .toHaveValue("src/example.ts");
});

it("refuses paths the server would refuse, says why and keeps them to correct", async () => {
  const view = fake();
  await using screen = await render(<MemoryPage view={view} />);
  const dialog = await fillNewNote(screen, "Keep fixtures small.");
  const input = dialog.getByLabelText(/Only when touching these paths/);
  const outside = (entry: string) =>
    `“${entry}” is not a path inside the project. Use one such as src/example.ts or migrations/**.`;
  const cases = [
    ["/etc/hosts", outside("/etc/hosts")],
    ["C:\\repo\\src\\a.ts", outside("C:\\repo\\src\\a.ts")],
    ["\\\\server\\share\\a.ts", outside("\\\\server\\share\\a.ts")],
    ["src/ok.ts, ../sibling/a.ts", outside("../sibling/a.ts")],
    ["src\\..\\..\\a.ts", outside("src\\..\\..\\a.ts")],
    ["./", outside("./")],
    [
      Array.from({ length: 17 }, (_, i) => `f${i}`).join(","),
      "Use at most 16 paths. You listed 17.",
    ],
    [
      `ok, ${"a".repeat(257)}`,
      "Path 2 is longer than 256 characters. Use a shorter pattern, such as src/**.",
    ],
  ] as const;
  for (const [paths, message] of cases) {
    await input.fill(paths);
    await dialog.getByRole("button", { name: "Save note" }).click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent(message);
    await expect.element(input).toHaveValue(paths);
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
  }
  expect(view.add).not.toHaveBeenCalled();
});

it("accepts Windows separators and the longest allowed list", async () => {
  const view = fake();
  await using screen = await render(<MemoryPage view={view} />);
  const paths = [
    "src\\example.ts",
    ".\\docs\\a.md",
    "a".repeat(256),
    ...Array.from({ length: 13 }, (_, i) => `f${i}`),
  ];
  const dialog = await fillNewNote(screen, "Keep fixtures small.", paths.join(", "));
  await dialog.getByRole("button", { name: "Save note" }).click();
  // Sent as typed: the server turns the separators around.
  await vi.waitFor(() =>
    expect(view.add).toHaveBeenCalledWith(expect.objectContaining({ pathGlobs: paths })),
  );
});

it("lists settled notes per layer with counts, and searches and filters them", async () => {
  await using screen = await render(<MemoryPage view={fake()} />);
  await expect.element(screen.getByRole("region", { name: "Project" })).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "Personal · all your workspaces" }))
    .toBeVisible();
  await expect.element(screen.getByText("Stays on your own machines.")).toBeVisible();
  // A proposal belongs to To review, not to this page.
  expect(screen.getByText("A proposal waits in To review.").query()).toBeNull();
  await expect.element(screen.getByRole("option", { name: "All layers (3)" })).toBeInTheDocument();
  await screen.getByLabelText("Search notes").fill("plain");
  expect(screen.getByText("Deploy with the staging script.").query()).toBeNull();
  await expect.element(screen.getByText("Answer in plain language.")).toBeVisible();
  await screen.getByLabelText("Search notes").fill("");
  await screen.getByLabelText("Layer").selectOptions("workspace");
  expect(screen.getByText("Answer in plain language.").query()).toBeNull();
  await expect.element(screen.getByText("Dotfiles live in the home repo.")).toBeVisible();
});

it("shows no way to change a note unless the session is a verified person's", async () => {
  await using screen = await render(<MemoryPage view={fake({ writable: false })} />);
  await expect.element(screen.getByText("Deploy with the staging script.")).toBeVisible();
  expect(screen.getByRole("button", { name: "New note" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /^(Pin|Edit|Delete) / }).query()).toBeNull();
});

it("makes a note from a layer, text, kind and paths, and offers no This chat layer", async () => {
  const view = fake();
  await using screen = await render(<MemoryPage view={view} />);
  await screen.getByRole("button", { name: "New note" }).click();
  const dialog = screen.getByRole("dialog");
  await expect
    .element(dialog.getByRole("radio", { name: "Personal · all your workspaces" }))
    .toBeVisible();
  expect(dialog.getByRole("radio", { name: /This chat/ }).query()).toBeNull();
  await dialog.getByRole("radio", { name: "Personal · all your workspaces" }).click();
  await expect.element(dialog.getByText(/Applies in all your workspaces/)).toBeVisible();
  await dialog.getByLabelText("Note", { exact: true }).fill("Prefer small pull requests.");
  await dialog.getByRole("radio", { name: "Preference" }).click();
  await dialog.getByLabelText(/Only when touching these paths/).fill("migrations/**, db/*.sql");
  await dialog.getByRole("button", { name: "Save note" }).click();
  expect(view.add).toHaveBeenCalledWith({
    scope: "personal",
    kind: "preference",
    text: "Prefer small pull requests.",
    pathGlobs: ["migrations/**", "db/*.sql"],
  });
});

it("edits and pins a note through the server", async () => {
  const view = fake();
  await using screen = await render(<MemoryPage view={view} />);
  await screen.getByRole("button", { name: "Edit deploy" }).click();
  await screen.getByLabelText("Note text").fill("Deploy with the new staging script.");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(view.apply).toHaveBeenCalledWith(expect.objectContaining({ key: "deploy" }), {
    kind: "edit",
    text: "Deploy with the new staging script.",
  });
  await screen.getByRole("button", { name: "Unpin plain" }).click();
  expect(view.apply).toHaveBeenLastCalledWith(expect.objectContaining({ key: "plain" }), {
    kind: "unpin",
  });
});

it("offers Undo after a delete, and asks the server to bring the note back", async () => {
  const view = fake({ remove: vi.fn().mockResolvedValue({ undoId: "u2", expiresAt: FAR }) });
  await using screen = await render(<MemoryPage view={view} />);
  await screen.getByRole("button", { name: "Delete plain" }).click();
  expect(view.remove).toHaveBeenCalledWith(expect.objectContaining({ key: "plain" }));
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(view.undo).toHaveBeenCalledWith("u2");
});

it("takes Undo away once the server's five seconds have passed", async () => {
  const view = fake({ remove: vi.fn().mockResolvedValue({ undoId: "u3", expiresAt: 1 }) });
  await using screen = await render(<MemoryPage view={view} />);
  await screen.getByRole("button", { name: "Delete plain" }).click();
  await vi.waitFor(() => expect(view.remove).toHaveBeenCalled());
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Undo" }).query()).toBeNull());
  expect(view.undo).not.toHaveBeenCalled();
});

it("shows this chat's own summary as a read-only group, with no Pin, Edit or Delete", async () => {
  await using screen = await render(
    <MemoryPage view={fake({ chat: "Goal: ship the release.\nNext: write the notes." })} />,
  );
  const group = screen.getByRole("region", { name: "This chat" });
  await expect.element(group).toBeVisible();
  await expect.element(group.getByText("Read-only: written by memory.")).toBeVisible();
  await expect.element(group.getByText(/Goal: ship the release\./)).toBeVisible();
  expect(group.getByRole("button").query()).toBeNull();
  // Not a layer a note can be written into, and searched like the rest.
  await screen.getByLabelText("Search notes").fill("staging");
  expect(screen.getByRole("region", { name: "This chat" }).query()).toBeNull();
  await screen.getByLabelText("Search notes").fill("ship the release");
  await expect.element(screen.getByRole("region", { name: "This chat" })).toBeVisible();
  await screen.getByRole("radio", { name: "Source chat" }).click();
  await expect.element(screen.getByText("No matching notes.")).toBeVisible();
  // Without a summary there is no group.
  await using bare = await render(<MemoryPage view={fake()} />);
  expect(bare.getByRole("region", { name: "This chat" }).query()).toBeNull();
});

it("groups notes by the chat they came from, or how else they got here", async () => {
  const from = (id: string, title: string) => ({ origin: { threadId: id, title } });
  const view = fake({
    notes: [
      note("a", "project", "From the build chat.", from("t1", "Fix the build")),
      note("b", "workspace", "Also from the build chat.", from("t1", "Fix the build")),
      note("c", "workspace", "From the release chat.", from("t2", "Plan the release")),
      note("d", "personal", "Written by hand.", { source: "added by you" }),
    ] as never,
  });
  await using screen = await render(<MemoryPage view={view} />);
  await userEvent.click(screen.getByRole("radio", { name: "Source chat" }));
  const build = screen.getByRole("region", { name: "From chat · Fix the build" });
  await expect.element(build).toBeVisible();
  await expect.element(build.getByText("From the build chat.")).toBeVisible();
  await expect.element(build.getByText("Also from the build chat.")).toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "From chat · Plan the release" }))
    .toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Added by you" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Project" }).query()).toBeNull();
  // The layer filter still narrows it, and the controls are the same ones.
  await screen.getByLabelText("Layer").selectOptions("workspace");
  expect(screen.getByRole("region", { name: "Added by you" }).query()).toBeNull();
  await expect.element(build.getByText("Also from the build chat.")).toBeVisible();
  expect(build.getByText("From the build chat.").query()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Pin b" })).toBeVisible();
  // Back to layers.
  await userEvent.click(screen.getByRole("radio", { name: "Layer" }));
});

forEachViewport("memory page with notes per layer", async ({ screenshot }) => {
  await using screen = await render(
    <div className="chat-content-lane">
      <MemoryPage
        view={fake({
          notes: [
            ...(notes as unknown as object[]),
            note("long", "personal", "w".repeat(220)),
          ] as never,
          chat: "c".repeat(220),
        })}
      />
    </div>,
  );
  const page = screen
    .getByText("Memory page")
    .element()
    .closest("[data-memory-page]") as HTMLElement;
  await expect.element(screen.getByRole("button", { name: "New note" })).toBeVisible();
  const html = document.documentElement;
  const original = html.classList.contains("dark");
  try {
    for (const dark of [false, true]) {
      html.classList.toggle("dark", dark);
      // It scrolls inside its panel, so only its width must fit the window.
      expect(page.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
      expect(page.getBoundingClientRect().right).toBeLessThanOrEqual(windowRect().right);
      expectUnclipped(page, "memory page", "x");
      expectUnclipped(screen.getByText("w".repeat(220)).element(), "the long note", "x");
      expectUnclipped(screen.getByText("c".repeat(220)).element(), "the chat summary", "x");
      expect(page.scrollWidth, "the page does not scroll sideways").toBeLessThanOrEqual(
        page.clientWidth + 1,
      );
      await screenshot();
    }
  } finally {
    html.classList.toggle("dark", original);
  }
});

// Captures only what a person does, so it also runs against the old page for a before picture.
async function captureNotePaths({ screenshot }: AtViewport) {
  await using screen = await render(
    <div className="chat-content-lane">
      <Saving
        layers={["personal"]}
        start={[note("sum", "personal", "Summarize changes first.")]}
        add={async (input) => {
          if (input.pathGlobs?.some((path) => path.includes(":"))) throw new Error("refused");
        }}
      />
    </div>,
  );
  await screen.getByLabelText("Search notes").fill("summarize");
  let dialog = await fillNewNote(screen, "Keep fixtures small.", "src/example.ts");
  await dialog.getByRole("button", { name: "Save note" }).click();
  // Its closing animation can outlast the default wait on a large window.
  await expect.poll(() => screen.getByRole("dialog").query(), { timeout: 5_000 }).toBeNull();
  await screenshot("after-save");
  dialog = await fillNewNote(screen, "Keep builds quick.", "C:\\repo\\src\\example.ts");
  await dialog.getByRole("button", { name: "Save note" }).click();
  await expect.element(dialog.getByRole("alert")).toBeVisible();
  expectUnclipped(dialog.getByRole("alert").element(), "the refusal", "x");
  await screenshot("refused-path");
}

forEachViewport("memory note paths", captureNotePaths);
forEachViewport("memory note paths narrow", captureNotePaths, [NARROW_VIEWPORT]);
