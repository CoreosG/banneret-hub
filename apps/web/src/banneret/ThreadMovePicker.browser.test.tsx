import "../index.css";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  ThreadMoveInput,
  ThreadMovePlan,
} from "@t3tools/contracts";
import { DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useCommandPaletteThreadActions } from "../components/CommandPaletteThreadActions";
import { toastManager } from "../components/ui/toast";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectInside, expectUnclipped, forEachViewport, windowRect } from "./test/viewports";
import { banneretThreadMenu, withBanneretItems } from "./threadMenu";
import { ThreadMoveHost } from "./ThreadMoveHost";
import { ThreadMovePicker, useMovePaletteItems } from "./ThreadMovePicker";
import { closeMovePicker, moveThread, openMovePicker } from "./threadMoveStore";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
const { env, ref, menuOf, handoff } = vi.hoisted(() => {
  const env = "local" as EnvironmentId;
  return {
    env,
    ref: { environmentId: env, threadId: "t1" as ThreadId },
    // The thread menu, set once the test file's imports have loaded.
    menuOf: {} as { build?: typeof import("./threadMenu").withBanneretItems },
    // Upstream's "Continue on another machine…": whether this client may start it, and the dialog it opens.
    handoff: {
      canMove: true,
      open: vi.fn(),
      // The linked machines the handoff dialog would offer, and whether the picker asked for them.
      options: [] as { environmentId: string; reason: string | null }[],
      asked: [] as boolean[],
    },
  };
});
vi.mock(import("../state/threadHandoff"), async (original) => ({
  ...(await original()),
  readCanMoveThreads: () => handoff.canMove,
  openThreadHandoffDialog: handoff.open,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => {
    handoff.asked.push(atom !== null);
    return { data: atom === null ? null : { options: handoff.options } };
  }) as never,
}));
// The linked machines that have a wake command, as the thread's machine lists them.
const wake = vi.hoisted(() => {
  type Machine = { environmentId: string; command: string; answers: boolean };
  const state: { machines: Machine[]; version: number; set: (machines: Machine[]) => void } = {
    machines: [],
    // A new list is a new atom, so no earlier answer is reused.
    version: 0,
    set: (machines) => {
      state.machines = machines;
      state.version += 1;
    },
  };
  return state;
});
vi.mock(import("./machineWake"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  const byVersion = Atom.family((key: string) =>
    Atom.make(Effect.sync(() => (key.endsWith(`:${wake.version}`) ? wake.machines : []))),
  );
  return {
    ...(await original()),
    wakeableAtom: ((environmentId: EnvironmentId) =>
      byVersion(`${environmentId}:${wake.version}`)) as never,
  };
});
vi.mock(import("../threadRoutes"), async (original) => ({
  ...(await original()),
  resolveThreadRouteRef: () => ref,
}));
vi.mock("../hooks/useThreadActionMenu", () => ({
  useThreadActionMenu: () => ({ readMenu: () => menuOf.build!(ref, [], async () => {}) }),
}));

const project = (id: string, title: string, root: string, extra = {}) => ({
  environmentId: env,
  id: id as ProjectId,
  title,
  workspaceRoot: root,
  ...extra,
});
const baseProjects = [
  project("scratch", "No project", "/scratch", { isScratch: true }),
  project("website", "Website", "/me/website"),
  project("notes", "Notes", "/me/notes"),
  project("docs-site", "Docs site", "/me/docs-site"),
  project("billing", "Billing", "/co/billing"),
  project("docs", "Docs", "/co/docs"),
  project("archived", "Old journal", "/me/journal", { archivedAt: "2026-01-01T00:00:00Z" }),
  project("away", "Elsewhere", "/vault/elsewhere", { environmentId: "remote" }),
];
const duplicates = [
  project("web-app", "App", "/co/web/app"),
  project("mobile-app", "App", "/co/mobile/app"),
];
let projects = baseProjects;
const thread: Record<string, unknown> = {
  environmentId: env,
  id: "t1" as ThreadId,
  projectId: "website" as ProjectId,
  title: "Fix header spacing",
  archivedAt: null,
  settledAt: null,
  settledOverride: null,
  source: { scratchWorkspaceId: null },
};
vi.mock("../state/entities", () => ({
  readProjects: () => projects,
  readProject: (target: { projectId: string; environmentId: string }) =>
    projects.find((p) => p.id === target.projectId && p.environmentId === target.environmentId) ??
    null,
  readThreadShell: () => thread,
  readThreadShells: () => [thread],
}));

menuOf.build = withBanneretItems;

let planFor: (input: ThreadMoveInput) => ThreadMovePlan = () => ({ mode: "move", endedRoles: [] });
const moves: ThreadMoveInput[] = [];
const copies: ThreadMoveInput[] = [];
/** Holds a plan answer back until the test releases it. */
let planGate: ((input: ThreadMoveInput) => Promise<void> | undefined) | null = null;

/** Fresh stores and mocks for one test, put back when it ends. */
function setup() {
  const storage = keepBrowserStorage();
  projects = baseProjects;
  delete thread.handoff;
  handoff.canMove = false;
  handoff.options = [];
  handoff.asked.length = 0;
  wake.set([]);
  handoff.open.mockReset();
  planFor = () => ({ mode: "move", endedRoles: [] });
  moves.length = 0;
  copies.length = 0;
  planGate = null;
  vi.spyOn(toastManager, "add");
  vi.mocked(runAtomCommand).mockImplementation((async (
    _registry: unknown,
    command: { label: string },
    args: { input: ThreadMoveInput },
  ) => {
    if (command.label === "banneret:thread-move-plan") {
      await planGate?.(args.input);
      return AsyncResult.success(planFor(args.input));
    }
    if (command.label === "banneret:thread-move" || command.label === "banneret:thread-copy") {
      (command.label === "banneret:thread-copy" ? copies : moves).push(args.input);
      return AsyncResult.success({ threadId: "t1" });
    }
    return AsyncResult.success({ workspaces: [], main: null, projects: {} });
  }) as never);
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [
      {
        id: "company",
        name: "Company workspace",
        kind: "enterprise",
        projectKeys: [
          `path:${env}:/co/billing`,
          `path:${env}:/co/docs`,
          `path:${env}:/co/web/app`,
          `path:${env}:/co/mobile/app`,
        ],
        updatedAt: "2026-12-01T00:00:00Z",
        relay: { origin: "https://relay.example.com", displayName: "Company" },
      },
    ],
    activeId: null,
  });
  return {
    [Symbol.dispose]() {
      closeMovePicker();
      vi.mocked(runAtomCommand).mockReset();
      vi.mocked(toastManager.add).mockRestore();
      storage[Symbol.dispose]();
    },
  };
}

const dialog = () => page.getByRole("dialog", { name: "Move thread" });
const search = () => page.getByPlaceholder("Move “Fix header spacing” to…");
const option = (name: string, group?: string) =>
  (group ? page.getByRole("group", { name: group }) : page).getByRole("option", {
    name,
    exact: true,
  });
const continueRow = () => page.getByRole("option", { name: "Continue on another machine…" });
const toast = (index = 0) => vi.mocked(toastManager.add).mock.calls[index]?.[0];

it("opens from the thread menu, lists this machine's places and leaves the archived out", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMovePicker />);
  await banneretThreadMenu(ref)!.run("banneret-move");
  await expect.element(search()).toHaveFocus();
  const personal = page.getByRole("group", { name: "Default" });
  await expect.element(personal.getByText("Website")).toBeVisible();
  await expect.element(personal.getByText("Current")).toBeVisible();
  await expect.element(option("No project", "Default")).toHaveAttribute("data-highlighted");
  await expect.element(page.getByText("Old journal")).not.toBeInTheDocument();
  await expect.element(page.getByText("Elsewhere")).not.toBeInTheDocument();
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog()).not.toBeInTheDocument();
});

it("opens from the thread.move shortcut, mod+alt+m, on the open thread", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMoveHost />);
  expect(DEFAULT_KEYBINDINGS.find((rule) => rule.command === "thread.move")?.key).toBe("mod+alt+m");
  await userEvent.keyboard("{Control>}{Alt>}m{/Alt}{/Control}");
  await expect.element(dialog()).toBeVisible();
});

it("is Move thread to… in the command palette, in place of the menu's Move to…", async () => {
  using _world = setup();
  let run: (() => Promise<void>) | undefined;
  function Actions() {
    const menuRows = useCommandPaletteThreadActions({ threadRef: ref, projectCwd: null });
    const [move] = useMovePaletteItems();
    run = move?.run;
    return (
      <p>
        {move?.title as string} {move?.shortcutCommand}{" "}
        {menuRows.some((row) => row.value === "thread-action:banneret-move") ? "twice" : "once"}
      </p>
    );
  }
  await using screen = await render(
    <>
      <Actions />
      <ThreadMovePicker />
    </>,
  );
  await expect.element(screen.getByText("Move thread to… thread.move once")).toBeVisible();
  await run!();
  await expect.element(dialog()).toBeVisible();
});

it("filters on place and workspace, underlines the match and says when nothing matches", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await userEvent.keyboard("doc");
  await expect.element(option("Docs site", "Default")).toHaveAttribute("data-highlighted");
  await expect.element(option("Docs", "Company workspace")).toBeVisible();
  await expect.element(page.getByText("Notes")).not.toBeInTheDocument();
  await expect.element(page.getByText("Doc", { exact: true }).first()).toHaveClass(/underline/);
  await search().fill("company");
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Default" })).not.toBeInTheDocument();
  await search().fill("no-such-place");
  await expect.element(page.getByText("No matching destinations.")).toBeVisible();
});

it("skips the current place with the arrows, moves on Enter, and Undo moves it back", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await expect.element(option("No project", "Default")).toHaveAttribute("data-highlighted");
  // Docs site, Notes, then past Website (current) to Company workspace's No project.
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  await expect
    .element(option("No project", "Company workspace"))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{Enter}");
  await expect.element(dialog()).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(toast()).toMatchObject({ title: "Moved to Company workspace · No project" }),
  );
  expect(moves[0]).toEqual({
    threadId: "t1",
    projectId: null,
    destinationWorkspace: { environmentId: env, workspaceId: "company" },
  });
  expect(toast()?.actionProps?.children).toBe("Undo");
  (toast()!.actionProps as { onClick: () => void }).onClick();
  await vi.waitFor(() => expect(toast(1)).toMatchObject({ title: "Moved to Default · Website" }));
  expect(moves[1]).toEqual({ threadId: "t1", projectId: "website" });
});

it("shows a whole-workspace refusal once on the group label and skips its rows", async () => {
  using _world = setup();
  planFor = (input) =>
    input.destinationWorkspace?.workspaceId === "company" ||
    ["billing", "docs"].includes(input.projectId ?? "")
      ? { mode: "refused", reason: "Release the task first", endedRoles: [] }
      : { mode: "move", endedRoles: [] };
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await expect.element(page.getByText("Release the task first")).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "Billing" }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{End}");
  await expect.element(option("Notes", "Default")).toHaveAttribute("data-highlighted");
});

it("scopes a refusal of one workspace's No project to its row, not the whole workspace", async () => {
  using _world = setup();
  planFor = (input) =>
    input.destinationWorkspace?.workspaceId === "company"
      ? { mode: "refused", reason: "Already there", endedRoles: [] }
      : { mode: "move", endedRoles: [] };
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  const row = page.getByRole("option", { name: "No project" }).nth(1);
  await expect.element(row).toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByText("Already there")).toBeVisible();
  await expect.element(option("Billing", "Company workspace")).not.toHaveAttribute("aria-disabled");
});

it("Enter waits for a plan that is still pending and never makes a copy unseen", async () => {
  using _world = setup();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  planGate = (input) => (input.projectId === "docs-site" ? held : undefined);
  planFor = (input) =>
    input.projectId === "docs-site"
      ? { mode: "copy", endedRoles: [] }
      : { mode: "move", endedRoles: [] };
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(option("Docs site", "Default")).toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{Enter}");
  expect(moves).toEqual([]);
  expect(copies).toEqual([]);
  await expect.element(dialog()).toBeVisible();
  release();
  await expect.element(dialog().getByText("Copy here")).toBeVisible();
  expect(copies).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(copies).toHaveLength(1));
  expect(moves).toEqual([]);
});

it("an IME candidate's Enter does not choose a row", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  const input = search().element();
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 13,
      which: 13,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await expect.element(dialog()).toBeVisible();
  expect(moves).toEqual([]);
  expect(toast()).toBeUndefined();
});

it("clears the same thread's Undo warning when reopening the destination picker", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMovePicker />);
  using close = vi.spyOn(toastManager, "close");
  await moveThread(
    ref,
    { projectId: "notes" as ProjectId, label: "Notes" },
    {
      neverCopy: true,
      plan: { mode: "copy", endedRoles: [] },
    },
  );
  const warning = toast();
  expect(warning?.title).toBe("Could not undo the move");
  expect(warning?.id).toBeTruthy();
  await openMovePicker(ref);
  expect(close).toHaveBeenCalledWith(warning?.id);
  expect(close).not.toHaveBeenCalledWith();
  expect(copies).toEqual([]);
});

it("notes a copy or a lost role on the highlighted row, and the footer reads Copy here", async () => {
  using _world = setup();
  planFor = (input) =>
    input.projectId === "notes"
      ? { mode: "copy", endedRoles: [] }
      : input.projectId === "docs-site"
        ? { mode: "move", endedRoles: [{ role: "main", workspace: "Default" }] }
        : { mode: "move", endedRoles: [] };
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(
      option("Docs site", "Default").getByText(
        "This thread stops being your main orchestrator for Default.",
      ),
    )
    .toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(
      option("Notes", "Default").getByText(
        "Copies the conversation. Files stay in the original folder.",
      ),
    )
    .toBeVisible();
  await expect.element(dialog().getByText("Copy here")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(toast()).toMatchObject({ title: "Copied into Default · Notes" }));
});

it("names the parent folder only on projects whose names collide", async () => {
  using _world = setup();
  projects = [...baseProjects, ...duplicates];
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  const company = page.getByRole("group", { name: "Company workspace" });
  await expect.element(company.getByText("mobile", { exact: true })).toBeVisible();
  await expect.element(company.getByText("web", { exact: true })).toBeVisible();
  await expect
    .element(option("Billing", "Company workspace"))
    .toHaveAccessibleDescription("/co/billing");
});

forEachViewport("the move picker shows every place without scrolling", async (at) => {
  using _world = setup();
  handoff.canMove = true;
  handoff.options = [linked()];
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await expect.element(option("Docs", "Company workspace")).toBeVisible();
  for (const [label, element] of [
    ["Search", search().element()],
    ["Last place", option("Docs", "Company workspace").element()],
    ["Continue on another machine…", continueRow().element()],
    ["Footer", dialog().getByText("Navigate").element()],
  ] as const) {
    expectInside(element, windowRect(), label);
  }
  await expect.element(dialog()).not.toHaveAttribute("data-starting-style");
  await Promise.all(
    dialog()
      .element()
      .getAnimations()
      .map((animation) => animation.finished),
  );
  expectUnclipped(dialog().element(), "the picker");
  await at.screenshot();
});

const linked = (reason: string | null = null) => ({ environmentId: "laptop", reason });

it("offers Continue on another machine… and opens upstream's dialog for the thread", async () => {
  using _world = setup();
  handoff.canMove = true;
  handoff.options = [linked()];
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await expect.element(page.getByRole("group", { name: "Another machine" })).toBeVisible();
  await expect.element(continueRow()).toBeVisible();
  // Searching for it finds it, and it needs no place to match.
  await search().fill("another machine");
  await expect.element(continueRow()).toBeVisible();
  await expect.element(page.getByText("No matching destinations.")).not.toBeInTheDocument();
  await continueRow().click();
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(handoff.open).toHaveBeenCalledWith(ref);
  expect(moves).toEqual([]);
});

it("leaves Continue on another machine… out where the thread menu leaves it out", async () => {
  using _world = setup();
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await expect.element(continueRow()).not.toBeInTheDocument();
  // Where the row cannot show, the picker does not ask which machines could take the thread.
  expect(handoff.asked.every((asked) => !asked)).toBe(true);
  closeMovePicker();
  handoff.canMove = true;
  handoff.options = [linked()];
  Object.assign(thread, { handoff: { state: "departing" } });
  await openMovePicker(ref);
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await expect.element(continueRow()).not.toBeInTheDocument();
});

it("shows Continue on another machine… only while a linked machine can take the thread", async () => {
  using _world = setup();
  handoff.canMove = true;
  await using _screen = await render(<ThreadMovePicker />);
  // Nothing is linked.
  await openMovePicker(ref);
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await expect.element(continueRow()).not.toBeInTheDocument();
  closeMovePicker();
  // Linked, but no linked machine can take this thread now: the dialog would only say why not.
  handoff.options = [linked("No matching project there")];
  await openMovePicker(ref);
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await expect.element(continueRow()).not.toBeInTheDocument();
  closeMovePicker();
  // One that needs a project chosen counts, as in the dialog.
  handoff.options = [
    linked("No matching project there"),
    { environmentId: "desk", reason: "Pick a project", projectSelectionRequired: true } as never,
  ];
  await openMovePicker(ref);
  await expect.element(continueRow()).toBeVisible();
});

it("shows Continue on another machine… for a sleeping machine that has a wake command", async () => {
  using _world = setup();
  handoff.canMove = true;
  handoff.options = [linked("Not answering right now")];
  wake.set([{ environmentId: "laptop", command: "ssh laptop wake", answers: false }]);
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  // The dialog it opens shows that machine with Wake.
  await expect.element(continueRow()).toBeVisible();
  closeMovePicker();
  // Without a wake command, a sleeping machine still cannot take the thread now.
  wake.set([]);
  await openMovePicker(ref);
  await expect.element(option("Billing", "Company workspace")).toBeVisible();
  await expect.element(continueRow()).not.toBeInTheDocument();
});

it("puts Continue on another machine… last: End reaches it, Enter opens the dialog", async () => {
  using _world = setup();
  handoff.canMove = true;
  handoff.options = [linked()];
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await expect.element(option("No project", "Default")).toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{End}");
  await expect.element(continueRow()).toHaveAttribute("data-highlighted");
  await expect.element(dialog().getByText("Continue", { exact: true })).toBeVisible();
  // Up steps back to the last place; Down returns to the row.
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(option("Docs", "Company workspace")).toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(handoff.open).toHaveBeenCalledWith(ref);
  expect(moves).toEqual([]);
});

it("finds Continue on another machine… by search and moves nothing on Enter", async () => {
  using _world = setup();
  handoff.canMove = true;
  handoff.options = [linked()];
  await using _screen = await render(<ThreadMovePicker />);
  await openMovePicker(ref);
  await search().fill("machine");
  await expect.element(continueRow()).toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{Enter}");
  expect(handoff.open).toHaveBeenCalledWith(ref);
  expect(moves).toEqual([]);
});
