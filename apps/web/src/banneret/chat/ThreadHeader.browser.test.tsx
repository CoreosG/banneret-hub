import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  RunId,
  TASK_LEASE_WS_METHODS,
  type ContextMenuItem,
  type PauseStatus,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import type { CDPSession } from "playwright";
import { ToastProvider, toastManager } from "../../components/ui/toast";
import { MemoryStrip } from "../MemoryStrip";
import { expectNoDragControls } from "../test/dragRegions";
import { PauseHost, pauseKey, usePause } from "../Pause";
import { useFeatureChoices } from "../featuresStore";
import { useWorkspacesStore } from "../workspacesStore";
import { relayKey, useEnrolmentStore } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { memoryThreadKey, useMemoryAvailability } from "../memoryCommand";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectClickable,
  expectInside,
  expectNoOverlap,
  expectNoPageScroll,
  forEachViewport,
  windowRect,
} from "../test/viewports";
import { chatRpc } from "./client";
import { ChatHeader, EmbeddedThreadTitle } from "./ThreadHeader";
import "~/index.css";
import "../tabs/tabsFrame.css";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  enterprise: vi.fn(),
  rpc: vi.fn(),
  denied: new Set<string>(),
  machines: [] as EnvironmentId[],
}));
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => fixture.navigate,
}));
vi.mock(import("../useEnterpriseFeed"), async (original) => ({
  ...(await original()),
  useEnterpriseFeed: fixture.enterprise,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => fixture.machines,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: ({ threadId, environmentId }) =>
    threadId === "embedded"
      ? null
      : ({
          id: threadId,
          environmentId,
          branch: null,
          worktreePath: null,
          title: "Release checklist",
          runtime: null,
          latestRun: null,
        } as ReturnType<typeof import("~/state/entities").readThreadShell>),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      /^(memory|plugins|banneretPause)\./.test(args[1].tag) || args[1].tag === "leases.orchestrator"
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(!fixture.denied.has(args[1].tag)) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: (_registry: unknown, command: { tag: string }, input: unknown) =>
      fixture.rpc(command.tag, input),
  };
});

const environmentId = EnvironmentId.make("desk");
const thread = { environmentId, threadId: ThreadId.make("release") };
const target = { environmentId, relayOrigin: "https://workspace.test" };
const otherMachine = EnvironmentId.make("studio");
const embedded = { environmentId, threadId: ThreadId.make("embedded") };
const otherRelay = "https://second.test";

function pauseScope(active: "company" | null = null) {
  const priorWorkspaces = useWorkspacesStore.getState();
  const priorEnrolments = useEnrolmentStore.getState();
  useWorkspacesStore.setState({
    activeId: active,
    byEnvironment: {},
    local: [
      {
        id: "company",
        kind: "enterprise",
        name: "First workspace",
        projectKeys: [],
        updatedAt: "2026-01-01T00:00:00Z",
        relay: { origin: target.relayOrigin, displayName: "First workspace" },
      },
    ],
  });
  useEnrolmentStore.setState({
    views: {
      [environmentId]: [
        {
          workspaceId: "company",
          relayOrigin: target.relayOrigin,
          state: "configured",
          displayName: "First workspace",
        },
        {
          workspaceId: "second",
          relayOrigin: otherRelay,
          state: "configured",
          displayName: "Second workspace",
        },
      ],
    },
  });
  return {
    [Symbol.dispose]() {
      useWorkspacesStore.setState(priorWorkspaces, true);
      useEnrolmentStore.setState(priorEnrolments, true);
    },
  };
}
const idle: PauseStatus = { paused: false, localPaused: false, held: 0, running: [] };
const note = {
  key: "release-format",
  text: "Use a numbered checklist.",
  kind: "reference",
  scope: "project",
  trust: "confirmed",
  source: "Project review",
  why: "",
  reason: "",
  flaggedBy: "",
  version: "1",
};

async function open({
  memory = "empty",
  level = "read_write",
  status = idle,
  flags = ["agents", "agent_inbox"],
  denied = [] as string[],
  scope,
  withEmbedded = false,
  withPauseHost = false,
  personalMain = false,
}: {
  memory?: "empty" | "populated" | "none";
  level?: "read" | "read_write";
  status?: PauseStatus;
  flags?: string[];
  denied?: string[];
  scope?: string;
  withEmbedded?: boolean;
  withPauseHost?: boolean;
  personalMain?: boolean;
} = {}) {
  fixture.denied.clear();
  for (const tag of denied) fixture.denied.add(tag);
  fixture.navigate.mockReset();
  fixture.enterprise.mockReturnValue(
    flags.length
      ? {
          environmentId,
          target,
          feed: { chatFlags: flags },
          workspace: { name: "Example workspace" },
        }
      : null,
  );
  usePause.setState(
    {
      [pauseKey(environmentId, scope)]: { status },
      [pauseKey(otherMachine, scope)]: { status: { ...idle, paused: true, localPaused: true } },
    },
    true,
  );
  fixture.machines = withPauseHost ? [environmentId, otherMachine] : [];
  let toolLevel: string = level;
  fixture.rpc
    .mockReset()
    .mockImplementation(
      async (tag: string, { input }: { input: { kind?: string; level?: string } }) => {
        const success = (value: unknown) => ({ _tag: "Success", value });
        switch (tag) {
          case "banneretPause.status":
            return { _tag: "Failure" };
          case "memory.summary":
            return success(
              memory === "none"
                ? null
                : {
                    total: memory === "populated" ? 1 : 0,
                    proposed: personalMain ? 1 : 0,
                    disputed: 0,
                    main: personalMain,
                  },
            );
          case TASK_LEASE_WS_METHODS.orchestrator:
            return success({ main: personalMain ? thread.threadId : null, projects: {} });
          case "memory.list":
            return success(
              memory === "populated"
                ? [{ ...note, trust: personalMain ? "proposed" : note.trust }]
                : [],
            );
          case "plugins.levels":
            return success([{ source: "banneret", level: toolLevel }]);
          case "plugins.setLevel":
            toolLevel = input.level ?? toolLevel;
            return success([{ source: "banneret", level: toolLevel }]);
          case "banneretPause.change": {
            const paused = input.kind !== "resume" && input.kind !== "resumeLocal";
            return success({ ...idle, paused, localPaused: paused });
          }
          default:
            return success(null);
        }
      },
    );
  const view = (
    <div className="flex h-dvh">
      {withPauseHost && <PauseHost />}
      <aside className="hidden w-64 shrink-0 border-r bg-muted p-4 md:block">Threads</aside>
      <main data-chat-column className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="drag-region flex h-12 shrink-0 items-center px-4">
          <ChatHeader
            activeThreadEnvironmentId={environmentId}
            activeThreadId={thread.threadId}
            activeThreadTitle="Release checklist"
            isServerThread
            activeProject={
              memory === "none"
                ? {
                    id: ProjectId.make("scratch"),
                    title: "Scratch",
                    workspaceRoot: "/workspace/scratch",
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                    environmentId,
                    isScratch: true,
                  }
                : null
            }
            parentThreadLink={null}
            onOpenThread={() => {}}
            rightPanelOpen={false}
            onNewThreadInProject={() => {}}
            onFindInThread={() => {}}
          />
        </header>
        <section
          aria-label="Conversation"
          data-workspace-area="conversation"
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col p-4"
        >
          <MemoryStrip {...thread} />
          <div className="min-h-0 flex-1 overflow-auto p-4">Plan the release.</div>
          <textarea aria-label="Message" className="shrink-0 rounded border p-4" />
        </section>
      </main>
      {withEmbedded && (
        <aside data-side-chat-pane className="w-80">
          <EmbeddedThreadTitle thread={embedded} title="Embedded thread" />
        </aside>
      )}
    </div>
  );
  const screen = await render(personalMain ? <ToastProvider>{view}</ToastProvider> : view);
  try {
    await vi.waitFor(() =>
      expect(useMemoryAvailability.getState().threads[memoryThreadKey(thread)]).toBe(
        memory !== "none",
      ),
    );
    return screen;
  } catch (error) {
    await screen[Symbol.asyncDispose]();
    throw error;
  }
}

const title = () => page.getByRole("button", { name: "Thread actions for Release checklist" });
const menu = () => page.getByRole("menu");
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const memoryChip = () => page.getByRole("button", { name: "Memory open. Close Memory" });
const toolChip = () => page.getByRole("button", { name: "Tool access limited. Open Tool access" });
const pauseChip = () => page.getByRole("button", { name: "Paused. Resume automatic work" });
const memoryPanel = () => page.getByRole("region", { name: "Memory" });
const dialog = (name: string) => page.getByRole("dialog", { name });
const cancel = () => page.getByRole("button", { name: "Cancel", exact: true });
const stop = () => page.getByRole("button", { name: "Stop everything" });
const stopDialog = () => page.getByRole("alertdialog", { name: "Stop all?" });
const mutations = () => fixture.rpc.mock.calls.filter(([tag]) => tag === "banneretPause.change");
async function choose(name: string) {
  await title().click();
  await item(name).click();
}
const wakeAnswer = {
  id: "agent",
  owner: { id: "person", login: "operator" },
  claimName: "release",
  shortName: "release",
  provider: "codex",
  machine: { id: "desk", label: "Desk" },
  reachable: true,
  wake: "owner",
  paused: false,
};

it("opens empty Memory, shows its chip and restores conversation focus from either close control", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open();
  await expect.element(memoryChip()).not.toBeInTheDocument();
  await choose("Memory…");
  await expect.element(memoryPanel().getByText(/Notes will appear here/)).toBeVisible();
  await expect.element(memoryPanel().getByText("Stored unencrypted on this machine")).toBeVisible();
  const close = memoryPanel().getByRole("button", { name: "Close Memory" });
  await expect.element(close).toHaveFocus();
  await expect.element(memoryChip()).toBeVisible();
  expectNoDragControls(memoryPanel().element());
  expectClickable(close.element(), "Close Memory");
  await close.click();
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect.element(conversation).toHaveFocus();
  await choose("Memory…");
  await memoryChip().click();
  await expect.element(memoryPanel()).not.toBeInTheDocument();
  await expect.element(memoryChip()).not.toBeInTheDocument();
  await expect.element(conversation).toHaveFocus();
});

it("opens and closes the Personal main orchestrator's Memory while a notification is visible", async () => {
  using _storage = keepBrowserStorage();
  using restore = new DisposableStack();
  const workspaces = useWorkspacesStore.getState();
  const enrolments = useEnrolmentStore.getState();
  const orchestrators = useOrchestrators.getState();
  restore.defer(() => {
    useWorkspacesStore.setState(workspaces, true);
    useEnrolmentStore.setState(enrolments, true);
    useOrchestrators.setState(orchestrators, true);
  });
  useWorkspacesStore.setState({ activeId: null, local: [], byEnvironment: {} });
  useEnrolmentStore.setState({ views: { [environmentId]: [] } });
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId, relayOrigin: "" })]: { main: thread.threadId, projects: {} },
    },
  });

  await using _screen = await open({ flags: [], memory: "populated", personalMain: true });
  const notification = await act(() =>
    toastManager.add({
      title: "Main orchestrator ready",
      description: "Change its setup from the thread menu.",
      timeout: 0,
    }),
  );
  restore.defer(() => toastManager.close(notification));
  await title().click();
  await expect.element(item("Wake settings…")).not.toBeInTheDocument();
  await item("Memory…").click();
  await expect.element(memoryPanel().getByText("1 note · 1 proposed · 0 disputed")).toBeVisible();
  await expect.element(memoryPanel().getByText(note.text)).toBeVisible();
  await expect
    .element(memoryPanel().getByRole("button", { name: "Review my workflow" }))
    .toBeVisible();
  const close = memoryPanel().getByRole("button", { name: "Close Memory" }).element();
  const { x, y, width, height } = close.getBoundingClientRect();
  const position = { x: x + width / 2, y: y + height / 2 };
  const mouse = cdp() as unknown as CDPSession;
  await mouse.send("Input.dispatchMouseEvent", {
    ...position,
    type: "mousePressed",
    button: "left",
    clickCount: 1,
  });
  await mouse.send("Input.dispatchMouseEvent", {
    ...position,
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
  });
  await expect.element(memoryPanel()).not.toBeInTheDocument();
  await expect.element(page.getByText("Main orchestrator ready")).toBeVisible();
});

it("loads and saves tool levels and restores focus to either opener", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open();
  await expect.element(toolChip()).not.toBeInTheDocument();
  await choose("Tool access…");
  const levels = dialog("Tool access").getByRole("combobox", { name: "Workspace tools" });
  await expect.element(levels).toHaveValue("read_write");
  await levels.selectOptions("read");
  await expect.element(levels).toHaveValue("read");
  expect(fixture.rpc).toHaveBeenCalledWith("plugins.setLevel", {
    environmentId,
    input: { threadId: thread.threadId, source: "banneret", level: "read" },
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(title()).toHaveFocus();
  await toolChip().click();
  await expect.element(levels).toHaveValue("read");
  const done = page.getByRole("button", { name: "Done" });
  await done.click();
  await expect.element(toolChip()).toHaveFocus();
  await toolChip().click();
  await levels.selectOptions("read_write");
  await done.click();
  await expect.element(toolChip()).not.toBeInTheDocument();
  await expect.element(title()).toHaveFocus();
});

it("saves per-agent Wake settings and restores menu focus", async () => {
  using _storage = keepBrowserStorage();
  using rpc = vi.spyOn(chatRpc, "run").mockResolvedValue(wakeAnswer);
  await using _screen = await open();
  await choose("Wake settings…");
  const who = dialog("Wake settings").getByRole("combobox", { name: "Who can wake this agent" });
  await expect.element(who).toHaveValue("owner");
  await who.selectOptions("nobody");
  await dialog("Wake settings").getByRole("button", { name: "Save" }).click();
  expect(rpc).toHaveBeenLastCalledWith(target, {
    kind: "threadChat",
    thread: thread.threadId,
    settings: { name: "release", wake: "nobody" },
  });
  await expect.element(title()).toHaveFocus();
});

it("opens the shared wake preference from the desktop title menu", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({ flags: ["agent_inbox"] });
  const showContextMenu = vi.fn(
    async (items: ContextMenuItem[]) => items.find(({ label }) => label === "Wake settings…")?.id,
  );
  using _bridge = stubGlobal("desktopBridge", { showContextMenu });
  await title().click();
  await vi.waitFor(() =>
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/settings/chat",
      hash: "agent-wake",
      hashScrollIntoView: false,
    }),
  );
  expect(showContextMenu).toHaveBeenCalledOnce();
});

it("pauses new work from the menu and resumes it from the Paused chip", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open();
  await expect.element(pauseChip()).not.toBeInTheDocument();
  await choose("Pause new work");
  await expect.element(pauseChip()).toBeVisible();
  expect(mutations()).toEqual([
    ["banneretPause.change", { environmentId, input: { kind: "pause" } }],
  ]);
  await pauseChip().click();
  await expect.element(pauseChip()).not.toBeInTheDocument();
  expect(mutations().at(-1)).toEqual([
    "banneretPause.change",
    { environmentId, input: { kind: "resume" } },
  ]);
  await expect.element(title()).toHaveFocus();
});

it("hides and restores Pause in the thread title menu", async () => {
  using storage = new DisposableStack();
  storage.use(keepBrowserStorage());
  storage.use(pauseScope());
  const before = useFeatureChoices.getState();
  storage.defer(() => useFeatureChoices.setState(before, true));
  await using _screen = await open({ memory: "none", flags: [] });
  await title().click();
  await expect.element(item("Pause new work")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await act(() =>
    useFeatureChoices.setState({
      [environmentId]: [{ workspaceId: null, feature: "pause", enabled: false }],
    }),
  );
  await title().click();
  await expect.element(item("Find in thread")).toBeVisible();
  await expect.element(item("Pause new work")).not.toBeInTheDocument();
  await expect.element(item("Stop all…")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await act(() => useFeatureChoices.setState({ [environmentId]: [] }));
  await title().click();
  await expect.element(item("Pause new work")).toBeVisible();
  await expect.element(item("Stop all…")).toBeVisible();
});
it("requires a workspace for Stop all and sends only the confirmed request", async () => {
  using _storage = keepBrowserStorage();
  using _scope = pauseScope();
  const relayOrigin = otherRelay;
  await using _screen = await open({
    status: { ...idle, paused: true, localPaused: true },
  });
  await choose("Stop all…");
  await expect.element(cancel()).toHaveFocus();
  const cancelStyle = getComputedStyle(cancel().element());
  expect(cancelStyle.outlineStyle).toBe("solid");
  expect(cancelStyle.outlineWidth).toBe("2px");
  await expect.element(stop()).toBeDisabled();
  await stopDialog().getByRole("combobox", { name: "Workspace" }).selectOptions(relayOrigin);
  await cancel().click();
  await expect.element(title()).toHaveFocus();
  await choose("Stop all…");
  await expect.element(stop()).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(title()).toHaveFocus();
  expect(mutations()).toHaveLength(0);
  await choose("Stop all…");
  await stopDialog().getByRole("combobox", { name: "Workspace" }).selectOptions(relayOrigin);
  await stop().click();
  await vi.waitFor(() =>
    expect(mutations()).toEqual([
      ["banneretPause.change", { environmentId, input: { kind: "stopAll", relayOrigin } }],
    ]),
  );
  await expect.element(title()).toHaveFocus();
  await expect.element(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  expect(mutations()).toHaveLength(1);
});

it("resumes Personal after cancelling a company selection in Stop all", async () => {
  using _storage = keepBrowserStorage();
  using _scope = pauseScope();
  await using _screen = await open({ status: { ...idle, paused: true, localPaused: true } });
  await choose("Stop all…");
  await stopDialog().getByRole("combobox", { name: "Workspace" }).selectOptions(otherRelay);
  await cancel().click();
  await pauseChip().click();
  await expect.element(pauseChip()).not.toBeInTheDocument();
  expect(mutations()).toEqual([
    ["banneretPause.change", { environmentId, input: { kind: "resume" } }],
  ]);
});

it("opens and saves Tool access for the embedded thread", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({ withEmbedded: true });
  const embeddedTitle = page.getByRole("button", { name: "Thread actions for Embedded thread" });
  await embeddedTitle.click();
  fixture.rpc.mockClear();
  await item("Tool access…").click();
  const levels = dialog("Tool access").getByRole("combobox");
  await expect.element(levels).toHaveValue("read_write");
  await levels.selectOptions("read");
  expect(fixture.rpc).toHaveBeenCalledWith("plugins.levels", {
    environmentId,
    input: { threadId: embedded.threadId },
  });
  expect(fixture.rpc).toHaveBeenCalledWith("plugins.setLevel", {
    environmentId,
    input: { threadId: embedded.threadId, source: "banneret", level: "read" },
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(embeddedTitle).toHaveFocus();
});

it("keeps the banner Resume on another machine and restores it when the chip is gone", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({
    withPauseHost: true,
    status: { ...idle, paused: true, localPaused: true },
  });
  await expect.element(pauseChip()).toBeVisible();
  const banners = page.getByRole("region", { name: "Paused agents" });
  await expect
    .element(banners.nth(0).getByRole("button", { name: "Resume" }))
    .not.toBeInTheDocument();
  await expect.element(banners.nth(1).getByRole("button", { name: "Resume" })).toBeVisible();
  await _screen.unmount();
  await using _host = await render(<PauseHost />);
  await expect.element(banners.nth(0).getByRole("button", { name: "Resume" })).toBeVisible();
});

it("keeps ordinary thread actions and omits Memory and unsupported Wake settings", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({ memory: "none", flags: [] });
  await title().click();
  for (const label of ["Find in thread", "Tool access…", "Pause new work", "Stop all…"])
    await expect.element(item(label)).toBeVisible();
  await expect.element(item("Wake settings…")).not.toBeInTheDocument();
  await expect.element(item("Memory…")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(title()).toHaveFocus();
});

it("keeps read-only chips and controls from changing the machine or tool levels", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({
    level: "read",
    status: { ...idle, paused: true, localPaused: true },
    denied: ["banneretPause.change", "plugins.setLevel"],
  });
  await expect.element(pauseChip()).toBeDisabled();
  await toolChip().click();
  await expect.element(dialog("Tool access").getByRole("combobox")).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await title().click();
  await expect.element(item("Stop all…")).toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  expect(mutations()).toHaveLength(0);
});

it("uses the machine banner's Stop all when it covers the same scope", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({
    status: {
      ...idle,
      paused: true,
      localPaused: true,
      running: [{ runId: RunId.make("active"), threadId: thread.threadId, title: "Active turn" }],
    },
  });
  await expect.element(pauseChip()).toBeVisible();
  await title().click();
  await expect.element(item("Tool access…")).toBeVisible();
  await expect.element(item("Stop all…")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
});

it("explains an unavailable pause while retaining Stop all", async () => {
  using _storage = keepBrowserStorage();
  using _scope = pauseScope("company");
  await using _screen = await open({
    scope: target.relayOrigin,
    status: { ...idle, targets: [{ ...target, name: "Example workspace", supported: false }] },
  });
  await title().click();
  await expect
    .element(page.getByRole("menuitem", { name: /Pause new work.*doesn't support pause/ }))
    .toHaveAttribute("aria-disabled", "true");
  await expect.element(item("Stop all…")).toHaveAttribute("aria-disabled", "false");
  await userEvent.keyboard("{Escape}");
});

forEachViewport("Personal ordinary thread has one compact header", async (at) => {
  using _storage = keepBrowserStorage();
  await using screen = await open({ memory: "none", flags: [] });
  const header = title().element().closest("header")!;
  const project = screen.getByRole("button", { name: "New thread in No project" }).element();
  expect(screen.getByRole("button").elements()).toEqual([project, title().element()]);
  const frame = header.getBoundingClientRect();
  const projectRect = project.getBoundingClientRect();
  expectInside(title().element(), frame, "thread title");
  expect(projectRect.left - frame.left).toBeLessThanOrEqual(24);
  expect(title().element().getBoundingClientRect().left - projectRect.right).toBeLessThanOrEqual(
    32,
  );
  expectNoPageScroll();
  await title().click();
  for (const label of ["Tool access…", "Pause new work", "Stop all…"])
    await expect.element(item(label)).toBeVisible();
  await expect.element(item("Memory…")).not.toBeInTheDocument();
  await expect.element(item("Wake settings…")).not.toBeInTheDocument();
  expectInside(menu().element(), windowRect(), "Personal thread menu");
  await at.screenshot();
  await userEvent.keyboard("{Escape}");
});

forEachViewport("thread title menu and status chips fit", async (at) => {
  using _storage = keepBrowserStorage();
  using _rpc = vi.spyOn(chatRpc, "run").mockResolvedValue(wakeAnswer);
  await using _screen = await open({
    level: "read",
    status: { ...idle, paused: true, localPaused: true },
  });
  await choose("Memory…");
  await expect.element(toolChip()).toBeVisible();
  const header = title().element().closest("header")!.getBoundingClientRect();
  const controls = {
    title: title().element(),
    paused: pauseChip().element(),
    memory: memoryChip().element(),
    tools: toolChip().element(),
  };
  for (const [label, element] of Object.entries(controls)) {
    expectInside(element, header, label);
    expect(getComputedStyle(element).getPropertyValue("-webkit-app-region"), label).toBe("no-drag");
  }
  expectNoDragControls(title().element().closest("header")!);
  expectNoOverlap(controls);
  const titleEnd = controls.title.getBoundingClientRect().right;
  const firstChip = controls.paused.getBoundingClientRect().left;
  expect(firstChip - titleEnd, "the first chip sits beside the title").toBeLessThanOrEqual(16);
  await expect
    .element(page.getByRole("button", { name: "Pause new work", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Stop all", exact: true }))
    .not.toBeInTheDocument();
  expectNoPageScroll();
  await title().click();
  await expect.element(item("Stop all…")).toBeVisible();
  expectInside(menu().element(), windowRect(), "thread menu");
  expectNoDragControls(menu().element());
  await at.screenshot();
  for (const [action, popup] of [
    ["Tool access…", dialog("Tool access")],
    ["Wake settings…", dialog("Wake settings")],
    ["Stop all…", stopDialog()],
  ] as const) {
    await item(action).click();
    await expect.element(popup).toBeVisible();
    expectInside(popup.element(), windowRect(), action);
    expectNoDragControls(popup.element());
    if (action === "Stop all…")
      await expect.element(popup.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(title()).toHaveFocus();
    await title().click();
  }
  await userEvent.keyboard("{Escape}");
});

for (const memory of ["empty", "populated"] as const) {
  forEachViewport(`thread Memory fits when ${memory}`, async (at) => {
    using _storage = keepBrowserStorage();
    await using _screen = await open({ memory });
    await choose("Memory…");
    await expect
      .element(memoryPanel().getByText(memory === "empty" ? /Notes will appear here/ : note.text))
      .toBeVisible();
    const composer = page.getByRole("textbox", { name: "Message" }).element();
    expectInside(memoryPanel().element(), windowRect(), "Memory");
    expectNoDragControls(memoryPanel().element());
    expectInside(composer, windowRect(), "composer");
    expectNoOverlap({ memory: memoryPanel().element(), composer });
    expectNoPageScroll();
    await at.screenshot();
  });
}
