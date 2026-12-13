import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId, type BanneretFeedState } from "@t3tools/contracts";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { MemoryImportSetting } from "./MemoryTransfer";
import { useFeatureChoices } from "./featuresStore";
import { act, render } from "../../test/render";
import { usePrimaryEnvironmentId } from "../state/environments";
import { storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { useWorkspacesStore } from "./workspacesStore";
import { page } from "vite-plus/test/browser";
import { searchSettings, settingsNavGroups } from "../components/settings/settingsSearch";
import { learning, models, roundup } from "./memoryChip/fixtures.testkit";
import { MemoryPreferences, MemorySettings } from "./MemorySettings";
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

const scopeFixture = vi.hoisted(() => ({ personalOnly: false }));

vi.mock("../components/settings/SettingsScopeContext", async (load) => ({
  ...(await load<typeof import("../components/settings/SettingsScopeContext")>()),
  useSettingsScope: () => ({
    scope: { kind: "all" },
    connectedEnvironments: [
      { environmentId: "local", label: "Local" },
      ...(scopeFixture.personalOnly ? [] : [{ environmentId: "remote", label: "Remote" }]),
    ],
  }),
}));

vi.mock("../state/environments", { spy: true });

const respond = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag.startsWith("memory.") || args[1].tag.startsWith("server.banneretMemory")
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
  await using screen = await render(<MemoryPreferences />);
  const remote = screen.getByRole("switch", { name: "Use Banneret memory on Remote" });
  const local = screen.getByRole("switch", { name: "Use Banneret memory on Local" });
  const manage = screen.getByRole("button", { name: "Manage memory and workflow reviews" });
  await expect.element(remote).toBeEnabled();
  expect(manage.elements()).toHaveLength(0);
  await remote.click();
  await expect.element(remote).toBeChecked();
  await expect.element(local).not.toBeChecked();
  await expect.element(manage).toBeVisible();
  expect(manage.elements()).toHaveLength(1);
  expect(
    respond.mock.calls.findLast(([, command]) => command.tag === "memory.setSetting")?.[2],
  ).toEqual({ environmentId: "remote", input: { enabled: true } });
  failWrite = true;
  await remote.click();
  await expect.element(screen.getByText("Could not save memory setting.")).toBeVisible();
  await expect.element(remote).toBeChecked();
  await expect.element(manage).toBeVisible();
  failWrite = false;
  await remote.click();
  await expect.element(remote).not.toBeChecked();
  await expect.element(manage).not.toBeInTheDocument();
});

it("shows the active company's memory, skills, and search ownership in Settings", async () => {
  using cleanup = new DisposableStack();
  const workspaces = useWorkspacesStore.getState();
  const enrolment = useEnrolmentStore.getState();
  const feed = useRelayFeedStore.getState();
  cleanup.defer(() => {
    useWorkspacesStore.setState(workspaces, true);
    useEnrolmentStore.setState(enrolment, true);
    useRelayFeedStore.setState(feed, true);
    vi.mocked(usePrimaryEnvironmentId).mockRestore();
  });
  const environmentId = EnvironmentId.make("local");
  const workspaceId = "company";
  const origin = "https://relay.example.test";
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  useWorkspacesStore.setState({
    byEnvironment: {},
    activeId: workspaceId,
    local: [
      {
        id: workspaceId,
        name: "Example Company",
        kind: "enterprise",
        projectKeys: [],
        updatedAt: "2026-12-01T00:00:00Z",
        relay: { origin, displayName: "Example Company" },
      },
    ],
  });
  storeEnrolmentView(environmentId, {
    state: "configured",
    workspaceId,
    relayOrigin: origin,
  });

  const absent = { joined: true, value: null, fetchedAt: null };
  const today = vi.spyOn(feedRpc, "today").mockResolvedValue(absent);
  const needs = vi.spyOn(feedRpc, "needs").mockResolvedValue(absent);
  const subscribe = vi.spyOn(feedRpc, "subscribe").mockImplementation((_, onState) => {
    onState({
      joined: true,
      live: true,
      since: null,
      sectionsKnown: true,
      revision: 1,
      sections: [],
      board: null,
      map: null,
      feed: null,
      graveyard: null,
      team: null,
      needsCount: null,
      elsewhere: {
        memory: { owner: "external", source: "notes", title: "Shared Notes", prefix: "notes" },
        skills: { owner: "off" },
        search: {
          owner: "external",
          source: "catalogue",
          title: "Company Catalogue",
          prefix: "catalogue",
        },
      },
    } satisfies BanneretFeedState);
    return () => {};
  });
  cleanup.defer(() => {
    today.mockRestore();
    needs.mockRestore();
    subscribe.mockRestore();
  });
  respond.mockResolvedValue({ _tag: "Success", value: false });

  await using screen = await render(<MemorySettings />);
  const notices = [
    "Memory: owned by Shared Notes.",
    "Skills: turned off at Example Company.",
    "Search: owned by Company Catalogue.",
  ];
  for (const notice of notices) await expect.element(screen.getByText(notice)).toBeVisible();

  await act(() => useWorkspacesStore.setState({ activeId: null }));
  for (const notice of notices)
    await expect.element(screen.getByText(notice)).not.toBeInTheDocument();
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
        : command.tag === "memory.repoSetting"
          ? { url: "" }
          : command.tag === "memory.gitCopyKey"
            ? { state: "off", status: "" }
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
  forEachViewport(`Memory settings in ${theme} mode`, async (at) => {
    using resources = new DisposableStack();
    const root = document.documentElement;
    const before = root.className;
    resources.defer(() => {
      root.className = before;
    });
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    respond.mockImplementation(async (_registry, { tag }, { environmentId }) => {
      if (tag === "memory.getSetting") return { _tag: "Success", value: environmentId === "local" };
      if (tag === "server.banneretMemoryModels") return { _tag: "Success", value: models() };
      if (tag === "server.banneretMemoryRoundup")
        return { _tag: "Success", value: roundup({ learning: learning() }) };
      if (tag === "memory.personalNotes")
        return { _tag: "Success", value: { person: true, notes: [], deleted: null } };
      return {
        _tag: "Success",
        value:
          tag === "memory.targets"
            ? [ThreadId.make("orchestrator")]
            : tag === "memory.workflow"
              ? { weekly: true }
              : tag === "memory.repoSetting"
                ? { url: "", enterprise: true }
                : tag === "memory.gitCopyKey"
                  ? { state: "off", status: "" }
                  : null,
      };
    });
    await using screen = await render(
      <div className="flex h-dvh overflow-hidden bg-background text-foreground">
        <aside className="w-60 shrink-0 border-r max-md:w-14" />
        <main className="min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WorkspacePageContainer>
            <MemoryPreferences />
          </WorkspacePageContainer>
        </main>
      </div>,
    );
    await screen
      .getByRole("button", { name: "Manage memory and workflow reviews" })
      .first()
      .click();
    const repository = screen.getByRole("textbox", { name: "Repository address" });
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
    const scroll = screen.container.querySelector("main")!;
    expect(scroll.scrollWidth, "No horizontal settings scroll").toBeLessThanOrEqual(
      scroll.clientWidth + 1,
    );
    expect(controls.title.getBoundingClientRect().height).toBeLessThan(42);
    expectNoOverlap(controls);
    for (const [label, element] of Object.entries(controls)) expectUnclipped(element, label, "x");
    expectNoPageScroll();
    screen.getByRole("heading", { name: "Memory", exact: true }).element().scrollIntoView();
    await at.screenshot();
  });
}

it("lists Memory in Settings navigation and finds the page, notes and models from search", () => {
  expect(settingsNavGroups(false, false).flatMap(({ paths }) => paths)).toContain(
    "/settings/memory",
  );
  const results = searchSettings("memory");
  for (const id of ["memory", "memory-models", "banneret-memory"])
    expect(results).toContainEqual(expect.objectContaining({ id, to: "/settings/memory" }));
  expect(searchSettings("pin note")[0]?.to).toBe("/settings/memory");
});

forEachViewport("Personal Settings Memory", async (at) => {
  using cleanup = new DisposableStack();
  scopeFixture.personalOnly = true;
  cleanup.defer(() => {
    scopeFixture.personalOnly = false;
  });
  let enabled = false;
  let notes: Array<{ key: string; version: string; text: string; trust: string }> = [];
  let previous: typeof notes = [];
  respond.mockImplementation(async (_registry, { tag }, { environmentId, input }) => {
    if (tag === "memory.getSetting")
      return { _tag: "Success", value: environmentId === "local" && enabled };
    if (tag === "memory.setSetting") return { _tag: "Success", value: (enabled = input.enabled) };
    if (tag === "server.banneretMemoryModels") return { _tag: "Success", value: models() };
    if (tag === "server.banneretMemoryRoundup")
      return { _tag: "Success", value: roundup({ learning: learning() }) };
    if (tag === "memory.personalNotes") {
      let deleted = null;
      if (input.kind === "add")
        notes = [{ key: "n1", version: "", text: input.text, trust: "confirmed" }];
      if (input.kind === "edit") notes = [{ ...notes[0]!, version: "edited", text: input.text }];
      if (input.kind === "pin") notes = [{ ...notes[0]!, version: "pinned", trust: "pinned" }];
      if (input.kind === "delete") {
        previous = notes;
        notes = [];
        deleted = { undoId: "undo", expiresAt: Date.now() + 5000 };
      }
      if (input.kind === "undo") notes = previous;
      return {
        _tag: "Success",
        value: {
          person: true,
          deleted,
          notes: notes.map((note) => ({
            ...note,
            kind: "feedback",
            scope: "personal",
            source: "added by you",
            why: "",
            flaggedBy: "",
            reason: "",
          })),
        },
      };
    }
    return { _tag: "Failure" };
  });
  await using screen = await render(
    <div className="h-dvh overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto max-w-3xl p-4">
        <MemoryPreferences />
      </div>
    </div>,
  );
  const machine = screen.getByRole("region", { name: "Local", exact: true });
  const enable = machine.getByRole("switch", { name: "Use Banneret memory on Local" });
  await expect.element(machine.getByText(/Memory is off on this machine/)).toBeVisible();
  await expect.element(machine.getByRole("button", { name: "New note" })).not.toBeInTheDocument();
  const idle = machine.getByRole("switch", { name: "Learn from idle chats on Local" });
  await expect.element(idle).not.toBeInTheDocument();
  await enable.click();
  // The learning rows come with Hub memory, and idle learning is off until the person says so.
  await expect.element(idle).not.toBeChecked();
  await expect
    .element(machine.getByRole("spinbutton", { name: "Notes: stale after (days)" }))
    .toHaveValue(45);
  const add = machine.getByRole("button", { name: "New note" });
  await add.click();
  await page.getByRole("textbox", { name: "Note", exact: true }).fill("Prefer short recaps.");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect.element(machine.getByText("Prefer short recaps.")).toBeVisible();
  await machine.getByRole("button", { name: "Edit n1", exact: true }).click();
  await machine.getByRole("textbox", { name: "Note text" }).fill("Prefer a one-line recap.");
  await machine.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(machine.getByText("Prefer a one-line recap.")).toBeVisible();
  await machine.getByRole("button", { name: "Pin n1", exact: true }).click();
  await expect
    .element(machine.getByRole("button", { name: "Unpin n1", exact: true }))
    .toBeVisible();
  await machine.getByRole("button", { name: "Delete n1", exact: true }).click();
  await expect.element(machine.getByText("Prefer a one-line recap.")).not.toBeInTheDocument();
  await machine.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(machine.getByText("Prefer a one-line recap.")).toBeVisible();
  const modelCard = machine.getByRole("heading", { name: "Memory models on Local" });
  await expect.element(modelCard).toBeVisible();
  add.element().scrollIntoView({ block: "nearest", behavior: "instant" });
  expectUnclipped(add.element(), "New note");
  expectNoPageScroll();
  await at.screenshot();
});
