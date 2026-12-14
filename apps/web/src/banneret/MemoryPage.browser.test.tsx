import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { MemoryPage } from "./memoryPage/MemoryPage";
import type { MemoryView } from "./memoryView";
import { expectUnclipped, forEachViewport, windowRect } from "./test/viewports";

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
