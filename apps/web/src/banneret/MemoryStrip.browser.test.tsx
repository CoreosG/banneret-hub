import { type ChatFollows, EnvironmentId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { formatBytes } from "../lib/formatBytes";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { setMemoryPanel } from "./chat/memoryPanel";
import { useMemoryAvailability, memoryThreadKey } from "./memoryCommand";
import { ChatFollowsList } from "./ChatFollowsList";
import { MemoryStrip, useMemoryStrip } from "./MemoryStrip";
import { expectNoPageScroll, expectUnclipped, forEachViewport } from "./test/viewports";
import "~/index.css";

const respond = vi.hoisted(() => vi.fn());
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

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
    // The server names where each read came from and whether the session is a verified person's.
    runAtomCommand: async (...args: Parameters<typeof respond>) => {
      const result = await respond(...args);
      const value = result?.value;
      if (result?._tag !== "Success" || !value) return result;
      if (args[1].tag === "memory.summary")
        return { ...result, value: { place: "p", person: true, ...value } };
      if (args[1].tag === "memory.list")
        return { ...result, value: value.map((note: object) => ({ place: "p", ...note })) };
      return result;
    },
  };
});

async function openPanel(ref: Parameters<typeof setMemoryPanel>[0]) {
  await vi.waitFor(() =>
    expect(useMemoryAvailability.getState().threads[memoryThreadKey(ref)]).toBe(true),
  );
  await act(() => setMemoryPanel(ref, true));
}

it("shows counts and storage disclosure only for an orchestrator", async () => {
  const environmentId = EnvironmentId.make("machine");
  respond.mockReset().mockImplementation(async (_registry, { tag }, { input }) => ({
    _tag: "Success",
    value:
      tag === "memory.summary" && input.threadId === "orchestrator"
        ? { total: 7, proposed: 2, disputed: 1 }
        : tag === "memory.list"
          ? []
          : null,
  }));
  await using _ordinary = await render(
    <MemoryStrip environmentId={environmentId} threadId={ThreadId.make("ordinary")} />,
  );
  await vi.waitFor(() =>
    expect(respond.mock.calls.some(([, { tag }]) => tag === "memory.summary")).toBe(true),
  );
  expect(page.getByText(/unencrypted/).query()).toBeNull();
  const ref = { environmentId, threadId: ThreadId.make("orchestrator") };
  await using _orchestrator = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  await expect.element(page.getByText("Stored unencrypted on this machine")).toBeVisible();
  await expect.element(page.getByText(/4 confirmed notes · 2 proposed · 1 disputed/)).toBeVisible();
});

it("opens a scoped inline command card, searches notes and closes it", async () => {
  const { openMemoryCommand } = await import("./memoryCommand");
  const ref = { environmentId: EnvironmentId.make("machine"), threadId: ThreadId.make("search") };
  const note = {
    key: "format",
    text: "Two spaces",
    kind: "reference",
    scope: "project",
    trust: "confirmed",
    source: "guide",
    why: "",
    reason: "",
    flaggedBy: "",
    version: "1",
  };
  respond.mockImplementation(async (_registry, _command, { input }) => ({
    _tag: "Success",
    value: "pendingOnly" in input ? [note] : { total: 1, proposed: 0, disputed: 0 },
  }));
  await using screen = await render(<MemoryStrip {...ref} />);
  const promptRef = { current: "/memory spaces" };
  expect(
    openMemoryCommand(
      { routeThreadRef: ref, composerDraftTarget: ref, composerRef: { current: null }, promptRef },
      promptRef.current,
    ),
  ).toBe(true);
  expect(promptRef.current).toBe("");
  const search = screen.getByRole("searchbox");
  await expect.element(search).toBeVisible();
  await expect.element(screen.getByText("Two spaces")).toBeVisible();
  await search.fill("absent");
  await expect.element(screen.getByText("No matching notes.")).toBeVisible();
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(search).not.toBeInTheDocument();
});

it("labels a rule reminder separately from chat messages and shows its source and totals", async () => {
  respond.mockImplementation(async (_registry, command) => ({
    _tag: "Success",
    value:
      command.tag === "memory.summary"
        ? {
            total: 1,
            proposed: 0,
            disputed: 0,
            reminders: {
              fired: 3,
              acknowledged: 1,
              contested: 1,
              latest: [
                {
                  key: "format",
                  text: "Use two spaces.",
                  source: "Owner review",
                  trust: "confirmed",
                },
              ],
            },
          }
        : command.tag === "memory.list"
          ? []
          : null,
  }));
  const ref = {
    environmentId: EnvironmentId.make("machine"),
    threadId: ThreadId.make("reminders"),
  };
  await using screen = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  await expect
    .element(screen.getByRole("complementary").getByText("Rule reminder · format"))
    .toBeVisible();
  await expect.element(screen.getByText("Use two spaces.")).toBeVisible();
  await expect.element(screen.getByText("Source: Owner review")).toBeVisible();
  await expect.element(screen.getByText(/3 fired · 1 acknowledged · 1 contested/)).toBeVisible();
});

it("runs Review my workflow locally from the composer and presents the report in chat", async () => {
  const ref = {
    environmentId: EnvironmentId.make("machine"),
    threadId: ThreadId.make("main-workflow"),
  };
  let runs = 0;
  respond.mockImplementation(async (_registry, command, { input }) => {
    if (command.tag === "memory.summary")
      return { _tag: "Success", value: { main: true, total: 0, proposed: 0, disputed: 0 } };
    if (command.tag === "memory.list") return { _tag: "Success", value: [] };
    if (command.tag === "memory.preferences") return { _tag: "Success", value: null };
    if (input.action === "run") runs++;
    return {
      _tag: "Success",
      value: {
        weekly: false,
        report: runs
          ? {
              created: 1,
              retries: 2,
              failures: 0,
              waiting: 0,
              disputed: 0,
              corrections: 0,
              proposed: 0,
              stale: 0,
              contested: 0,
              fired: 0,
              acknowledged: 0,
              pending: false,
            }
          : null,
      },
    };
  });
  await using screen = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  const action = screen.getByRole("button", { name: "Review my workflow" });
  await expect.element(action).toBeVisible();
  expect(runs).toBe(0);
  await action.click();
  await vi.waitFor(() => expect(runs).toBe(1));
  await expect.element(action).toBeEnabled();
  await expect
    .element(
      screen
        .getByRole("region", { name: "Memory" })
        .getByRole("article", { name: "Workflow review result" }),
    )
    .toBeVisible();
  await screen.getByRole("button", { name: "Close Memory" }).click();
  runs = 0;
  const { openMemoryCommand } = await import("./memoryCommand");
  const promptRef = { current: "Review my workflow" };
  expect(
    openMemoryCommand(
      { routeThreadRef: ref, composerDraftTarget: ref, composerRef: { current: null }, promptRef },
      promptRef.current,
    ),
  ).toBe(true);
  await expect
    .element(screen.getByRole("article", { name: "Workflow review result" }))
    .toBeVisible();
  await vi.waitFor(() => expect(runs).toBe(1));
  expect(promptRef.current).toBe("");
});

it("removes a note only after confirmation and preserves the exact note on cancel", async () => {
  const ref = { environmentId: EnvironmentId.make("machine"), threadId: ThreadId.make("removal") };
  const note = {
    key: "release-format",
    text: "Use a numbered checklist.",
    kind: "reference",
    scope: "personal",
    trust: "pinned",
    source: "Release review",
    version: "original-version",
  };
  let notes = [note];
  respond.mockReset().mockImplementation(async (_registry, { tag }) => {
    if (tag === "memory.review") notes = [];
    return {
      _tag: "Success",
      value:
        tag === "memory.summary"
          ? { total: notes.length, proposed: 0, disputed: 0 }
          : tag === "memory.list"
            ? notes
            : null,
    };
  });
  await using screen = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  const remove = screen.getByRole("button", { name: "Remove", exact: true });
  const confirmation = page.getByRole("alertdialog", { name: "Remove this note?" });
  const requests = () =>
    respond.mock.calls.filter(([, command]) => command.tag === "memory.review");
  await remove.click();
  await expect.element(confirmation).toBeVisible();
  expect(requests()).toHaveLength(0);
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect.element(confirmation).not.toBeInTheDocument();
  await expect.element(screen.getByText(note.text)).toBeVisible();
  expect(requests()).toHaveLength(0);
  await remove.click();
  await confirmation.getByRole("button", { name: "Remove note" }).click();
  await expect.element(screen.getByText(note.text)).not.toBeInTheDocument();
  expect(requests()).toHaveLength(1);
  expect(requests()[0]?.[2]).toEqual({
    environmentId: ref.environmentId,
    input: {
      threadId: ref.threadId,
      key: note.key,
      version: note.version,
      action: { kind: "remove" },
    },
  });
});

it("shows no confirm or edit controls unless the server says this is a verified person's session", async () => {
  const ref = {
    environmentId: EnvironmentId.make("machine"),
    threadId: ThreadId.make("not-a-person"),
  };
  const note = {
    key: "habit",
    text: "Prefer small patches.",
    kind: "feedback",
    scope: "workspace",
    trust: "proposed",
    source: "chat",
    why: "",
    flaggedBy: "",
    reason: "",
    version: "v1",
  };
  respond.mockReset().mockImplementation(async (_registry, { tag }) => ({
    _tag: "Success",
    // The session holds the grants but the server did not verify a person.
    value:
      tag === "memory.summary"
        ? { main: true, total: 1, proposed: 1, disputed: 0, person: false }
        : tag === "memory.list"
          ? [note]
          : null,
  }));
  await using screen = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  await expect.element(screen.getByText("Prefer small patches.").first()).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm habit" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /Confirm all/ }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Dismiss habit" }).query()).toBeNull();
  expect(screen.getByText("What this chat follows").query()).toBeNull();
});

it("shows only notes read for this workspace and project, and none after a failed read", async () => {
  const ref = { environmentId: EnvironmentId.make("machine"), threadId: ThreadId.make("moved") };
  const note = (key: string, place: string) => ({
    key,
    text: `Note ${key}.`,
    kind: "feedback",
    scope: "workspace",
    trust: "confirmed",
    source: "chat",
    why: "",
    flaggedBy: "",
    reason: "",
    version: "v1",
    place,
  });
  let fail = false;
  let place = "here";
  respond.mockReset().mockImplementation(async (_registry, { tag }) => {
    if (tag === "memory.list" && fail) return { _tag: "Failure" };
    return {
      _tag: "Success",
      value:
        tag === "memory.summary"
          ? { main: true, total: 2, proposed: 0, disputed: 0, person: true, place }
          : tag === "memory.list"
            ? [note("mine", "here"), note("theirs", "elsewhere")]
            : null,
    };
  });
  await using screen = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  await expect.element(screen.getByText("Note mine.")).toBeVisible();
  // A row from another workspace or project is never shown, even though the server sent it.
  expect(screen.getByText("Note theirs.").query()).toBeNull();
  // After the thread moves and the next read fails, the old rows are gone, not left on screen.
  place = "there";
  fail = true;
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
  await vi.waitFor(() => expect(screen.getByText("Note mine.").query()).toBeNull());
});

const follows: ChatFollows = {
  provider: { driver: ProviderDriverKind.make("someAgent"), name: "Some Agent", profile: true },
  startFolder: "/repo",
  files: [
    { path: "/repo/AGENTS.md", level: "project", state: "loaded", bytes: 2048 },
    {
      path: "/repo/docs/style.md",
      level: "project",
      state: "cut",
      bytes: 4096,
      loadedBytes: 1024,
      importedBy: "/repo/AGENTS.md",
    },
  ],
  unknownLevels: ["user"],
  checks: [
    { kind: "overLimit", path: "/repo/docs/style.md", detail: "Only part of this file is read." },
  ],
  memory: {
    boxes: ["project", "personal"],
    rules: [
      {
        key: "format",
        text: "Use two spaces.",
        kind: "feedback",
        layer: "project",
        standing: true,
      },
    ],
    omitted: 1,
    providerMemory: "offRequested",
  },
  company: { name: "Example Company", joinPageLinked: false, policy: "unreadable", tools: [] },
};

it("lists what this chat follows once opened, and reads it again when a turn ends", async () => {
  const ref = { environmentId: EnvironmentId.make("machine"), threadId: ThreadId.make("follows") };
  let current = follows;
  respond.mockReset().mockImplementation(async (_registry, { tag }) => ({
    _tag: "Success",
    value:
      tag === "memory.summary"
        ? { total: 1, proposed: 0, disputed: 0 }
        : tag === "memory.list"
          ? []
          : tag === "memory.chatFollows"
            ? current
            : null,
  }));
  const reads = () =>
    respond.mock.calls.filter(([, command]) => command.tag === "memory.chatFollows");
  function Chat({ working }: { working: boolean }) {
    const view = useMemoryStrip(ref, false, working);
    return view.wrapTimeline(view.footer);
  }
  await using screen = await render(<Chat working={false} />);
  await openPanel(ref);
  const group = screen.getByText("What this chat follows");
  await expect.element(group).toBeVisible();
  // The files are read only when the person asks for them.
  expect(reads()).toHaveLength(0);
  await group.click();
  await expect.element(screen.getByText("/repo/AGENTS.md", { exact: true })).toBeVisible();
  expect(reads()[0]?.[2]).toEqual({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId },
  });
  for (const line of [
    `Project · Read · ${formatBytes(2048)}`,
    `Project · Only the first ${formatBytes(1024)} of ${formatBytes(4096)} is read · Brought in by /repo/AGENTS.md`,
    "Not known for Some Agent: which personal files it reads.",
    "This chat reads: Project, Personal. The Hub asked Some Agent to keep its own memory off.",
    "Use two spaces.",
    "Project · Standing rule",
    "1 note did not fit.",
    "The Hub could not read the company's rules, so every tool asks first.",
  ])
    await expect.element(screen.getByText(line, { exact: true })).toBeVisible();
  const checks = screen.getByRole("region", { name: "Checks" }).element().textContent;
  expect(checks).toContain("Over the size limit");
  expect(checks).toContain("Only part of this file is read.");
  // The agent changes its instructions during a turn.
  current = {
    ...follows,
    files: [{ path: "/repo/NEW.md", level: "project", state: "loaded", bytes: 10 }],
  };
  await screen.rerender(<Chat working />);
  await screen.rerender(<Chat working={false} />);
  await expect.element(screen.getByText("/repo/NEW.md", { exact: true })).toBeVisible();
});

it("says so when what the chat follows cannot be read", async () => {
  const ref = { environmentId: EnvironmentId.make("machine"), threadId: ThreadId.make("unread") };
  respond.mockReset().mockImplementation(async (_registry, { tag }) =>
    tag === "memory.chatFollows"
      ? { _tag: "Failure" }
      : {
          _tag: "Success",
          value:
            tag === "memory.summary"
              ? { total: 1, proposed: 0, disputed: 0 }
              : tag === "memory.list"
                ? []
                : null,
        },
  );
  await using screen = await render(<MemoryStrip {...ref} />);
  await openPanel(ref);
  await screen.getByText("What this chat follows").click();
  await expect.element(screen.getByText("Could not read what this chat follows.")).toBeVisible();
});

it("lets a keyboard user read the end of a long memory rule without expanding the others", async () => {
  const text = "Check the shipping address. ".repeat(22) + "Do not ship cancelled orders.";
  const short = follows.memory.rules[0]!;
  const other =
    "Check the order for duplicate charges. ".repeat(15) + "Ask before issuing a refund.";
  await using screen = await render(
    <ChatFollowsList
      follows={{
        ...follows,
        memory: {
          ...follows.memory,
          rules: [
            short,
            { ...short, key: "shipping", text },
            { ...short, key: "billing", text: other },
          ],
        },
      }}
    />,
  );
  const more = screen.getByRole("button", { name: "Show full rule" }).first();
  await expect.element(more).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText(text).query()).toBeNull();
  (more.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const less = screen.getByRole("button", { name: "Show less" });
  await expect.element(less).toHaveFocus();
  expect(screen.getByText(other).query()).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Show full rule" }))
    .toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText(text)).toBeVisible();
  await expect.element(less).toHaveAttribute("aria-controls", screen.getByText(text).element().id);
  await userEvent.keyboard(" ");
  await expect.element(more).toHaveFocus();
  await expect.element(screen.getByText(short.text)).toBeVisible();
  expect(screen.getByText(text).query()).toBeNull();
});

forEachViewport("what this chat follows", async (at) => {
  const deep = `/home/person/projects/${"a-long-folder-name/".repeat(8)}AGENTS.md`;
  await using screen = await render(
    <div className="mx-auto max-w-3xl p-4 text-sm">
      <ChatFollowsList
        follows={{
          ...follows,
          files: [{ path: deep, level: "project", state: "loaded", bytes: 2048 }],
        }}
      />
    </div>,
  );
  const path = screen.getByText(deep, { exact: true });
  await expect.element(path).toBeVisible();
  expectUnclipped(path.element(), "a long file path", "x");
  expectNoPageScroll();
  await at.screenshot();
});
