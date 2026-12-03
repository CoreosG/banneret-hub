import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  RunId,
  TASK_LEASE_WS_METHODS,
  type ContextMenuItem,
  type PauseStatus,
} from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { useStore } from "zustand";
import { act, render, stubGlobal } from "../../../test/render";
import { ChatCanvas } from "../../components/chat/ChatCanvas";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  selectCanvasMeasurements,
  type ChatCanvasStore,
} from "../../components/chat/canvasStore";
import {
  PanelLayoutControls,
  WorkspaceTitlebarControls,
} from "../../components/chat/PanelLayoutControls";
import { ThreadDetailsCard } from "../../components/chat/ThreadDetailsCard";
import { PopoverCreateHandle } from "../../components/ui/popover";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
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

function DetailsToggle({
  canvas,
  handle,
}: {
  canvas: ChatCanvasStore;
  handle: ReturnType<typeof PopoverCreateHandle>;
}) {
  const inlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, thread, "inline"),
  );
  const mode = useStore(
    canvas,
    (state) =>
      resolveChatCanvasModel({
        measurements: selectCanvasMeasurements(state, false),
        detailsCardMeasurement: state.detailsCardMeasurement,
        threadRef: thread,
        preview: null,
        detailsCardInlineOpen: inlineOpen,
      }).detailsCardMode,
  );
  const open = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, thread, mode),
  );
  return (
    <WorkspaceTitlebarControls
      showMaximizeControl={false}
      rightPanelOpen={false}
      animationsActive={false}
      maximized={false}
      onToggleMaximized={() => {}}
    >
      <PanelLayoutControls
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={open}
        threadPanelPresentation={mode}
        threadPanelPopoverHandle={handle}
        threadPanelShortcutLabel={null}
        rightPanelAvailable={false}
        rightPanelOpen={false}
        rightPanelShortcutLabel={null}
        onToggleTerminal={() => {}}
        onToggleRightPanel={() => {}}
        onToggleThreadPanel={() =>
          useRightPanelStore.getState().setThreadPanelOpen(thread, mode, !open)
        }
      />
    </WorkspaceTitlebarControls>
  );
}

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
  desktop,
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
  desktop?: { manyNotes?: boolean; onDetailsAction?: () => void };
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
  const notes = desktop?.manyNotes
    ? Array.from({ length: 40 }, (_, index) => ({
        ...note,
        key: `checklist-${index + 1}`,
        text: `Keep the checklist for step ${index + 1}.`,
      }))
    : memory === "populated"
      ? [{ ...note, trust: personalMain ? "proposed" : note.trust }]
      : [];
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
                    total: notes.length,
                    proposed: personalMain ? 1 : 0,
                    disputed: 0,
                    main: personalMain,
                  },
            );
          case TASK_LEASE_WS_METHODS.orchestrator:
            return success({ main: personalMain ? thread.threadId : null, projects: {} });
          case "memory.list":
            return success(notes);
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
  const anchor = { current: null as HTMLElement | null };
  const handle = PopoverCreateHandle();
  const canvas = createChatCanvasStore();
  const conversation = (
    <section
      aria-label="Conversation"
      data-workspace-area="conversation"
      tabIndex={-1}
      className="relative flex min-h-0 flex-1 flex-col bg-background"
    >
      <MemoryStrip
        {...thread}
        renderTimeline={({ footer, wrapTimeline }) =>
          wrapTimeline(
            <div className="min-h-0 flex-1 overflow-auto p-4">
              Plan the release.
              {footer}
              {desktop?.manyNotes && <button type="button">Approve command</button>}
            </div>,
          )
        }
      />
      {!desktop && <textarea aria-label="Message" className="shrink-0 rounded border p-4" />}
    </section>
  );
  const view = (
    <div
      ref={
        desktop
          ? () => {
              const root = document.documentElement;
              if (root.classList.contains("electron")) return;
              root.classList.add("electron");
              return () => root.classList.remove("electron");
            }
          : undefined
      }
    >
      <div className="flex h-dvh" data-slot="sidebar-wrapper">
        {withPauseHost && <PauseHost />}
        <aside className="hidden w-64 shrink-0 border-r bg-muted p-4 md:block">Threads</aside>
        <div data-banneret-tabs-frame={desktop ? "on" : undefined}>
          <div data-banneret-tabs-bar>{desktop && "Release checklist"}</div>
          <div data-banneret-tabs-body>
            <main data-chat-column className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <header
                ref={(element) => {
                  anchor.current = element;
                }}
                data-chat-header
                className="drag-region relative flex h-(--workspace-topbar-height) shrink-0 items-center px-4"
              >
                {desktop && <DetailsToggle canvas={canvas} handle={handle} />}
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
              {desktop ? (
                <CanvasWithComposer store={canvas}>
                  {conversation}
                  <ThreadDetailsCard
                    threadRef={thread}
                    anchor={anchor}
                    handle={handle}
                    contentKey="release"
                  >
                    {() => (
                      <div className="h-48 p-4">
                        Release thread details
                        {desktop.onDetailsAction && (
                          <button
                            type="button"
                            className="mt-4 block"
                            onClick={desktop.onDetailsAction}
                          >
                            Open details
                          </button>
                        )}
                      </div>
                    )}
                  </ThreadDetailsCard>
                </CanvasWithComposer>
              ) : (
                conversation
              )}
            </main>
          </div>
        </div>
        {withEmbedded && (
          <aside data-side-chat-pane className="w-80">
            <EmbeddedThreadTitle thread={embedded} title="Embedded thread" />
          </aside>
        )}
      </div>
    </div>
  );
  const screen = await render(
    personalMain || desktop ? <ToastProvider>{view}</ToastProvider> : view,
  );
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

function CanvasWithComposer({ store, children }: { store: ChatCanvasStore; children: ReactNode }) {
  const [composer, setComposer] = useState<HTMLDivElement | null>(null);
  return (
    <ChatCanvas
      store={store}
      threadRef={thread}
      preview={null}
      composerOverlayElement={composer}
      rightPanelOpen={false}
    >
      {children}
      <div
        ref={setComposer}
        data-chat-composer-overlay
        className="absolute inset-x-0 bottom-0 z-20"
      >
        <textarea aria-label="Message" />
      </div>
    </ChatCanvas>
  );
}

const title = () => page.getByRole("button", { name: "Thread actions for Release checklist" });
const menu = () => page.getByRole("menu");
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const memoryChip = () => page.getByRole("button", { name: "Memory open. Close Memory" });
const toolChip = () => page.getByRole("button", { name: "Tool access limited. Open Tool access" });
const pauseChip = () => page.getByRole("button", { name: "Your agents are paused" });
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
  await expect.element(memoryPanel().getByText("0 confirmed notes · 1 proposed")).toBeVisible();
  await expect.element(memoryPanel().getByText(note.text)).toBeVisible();
  await expect
    .element(memoryPanel().getByRole("button", { name: "Review my workflow" }))
    .toBeVisible();
  const close = memoryPanel().getByRole("button", { name: "Close Memory" }).element();
  await vi.waitFor(() => expectClickable(close, "Close Memory with a notification visible"));
  const { x, y, width, height } = close.getBoundingClientRect();
  await commands.clickAt(x + width / 2, y + height / 2);
  await expect.element(memoryPanel()).not.toBeInTheDocument();
  await expect.element(page.getByText("Main orchestrator ready")).toBeVisible();
});

async function clickHeaderControl(button: Element, point: "center" | "right" | "bottom") {
  const bounds = button.getBoundingClientRect();
  const x = point === "right" ? bounds.right - 2 : bounds.x + bounds.width / 2;
  const y = point === "bottom" ? bounds.bottom - 2 : bounds.y + bounds.height / 2;
  const hit = document.elementFromPoint(x, y);
  expect(button.contains(hit), `${point} hits ${hit?.outerHTML.slice(0, 300)}`).toBe(true);
  await commands.clickAt(x, y);
}

function expectMemoryHeaderAligned(panel: ReturnType<typeof memoryPanel>) {
  const heading = panel.getByRole("heading", { name: "Memory" }).element();
  const storage = panel.getByText("Stored unencrypted on this machine").element();
  expect(
    Math.abs(heading.getBoundingClientRect().left - storage.getBoundingClientRect().left),
  ).toBeLessThan(1);
}

it.each([
  [1100, false],
  [1100, true],
  [1300, true],
] as const)(
  "uses the Memory and Thread details controls by pointer at %i px with details open: %s",
  async (width, detailsOpen) => {
    using _storage = keepBrowserStorage();
    const before = useRightPanelStore.getState();
    const size = [window.innerWidth, window.innerHeight] as const;
    using restore = new DisposableStack();
    restore.defer(() => useRightPanelStore.setState(before, true));
    await page.viewport(width, 780);
    try {
      before.setThreadPanelOpen(thread, "inline", false);
      before.setThreadPanelOpen(thread, "popover", false);
      await using _screen = await open({ desktop: {} });
      const details = page.getByText("Release thread details");
      const toggle = page.getByRole("button", { name: "Toggle thread details panel" });
      const toast = await act(() =>
        toastManager.add({ title: "Main orchestrator ready", timeout: 0 }),
      );
      restore.defer(() => toastManager.close(toast));
      await expect.element(page.getByText("Main orchestrator ready")).toBeVisible();

      const viewport = page.getByRole("region", { name: "Notifications" }).element();
      const header = document.querySelector("[data-chat-header]")!;
      await Promise.all(
        viewport.getAnimations({ subtree: true }).map((animation) => animation.finished),
      );
      expect(viewport.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        header.getBoundingClientRect().bottom,
      );

      for (const point of ["center", "right", "bottom"] as const) {
        await choose("Memory…");
        if (detailsOpen) {
          await clickHeaderControl(toggle.element(), point);
          await expect.element(details).toBeVisible();
        }
        expectMemoryHeaderAligned(memoryPanel());
        const close = memoryPanel().getByRole("button", { name: "Close Memory" });
        await clickHeaderControl(close.element(), point);
        await expect.element(memoryPanel()).not.toBeInTheDocument();
        if (detailsOpen) {
          await act(() => {
            before.setThreadPanelOpen(thread, "inline", false);
            before.setThreadPanelOpen(thread, "popover", false);
          });
          await expect.element(details).not.toBeInTheDocument();
        }
      }
    } finally {
      await page.viewport(...size);
    }
  },
);

it("keeps a toast clear of the docked details card at 1300 px", async () => {
  using _storage = keepBrowserStorage();
  using restore = new DisposableStack();
  const before = useRightPanelStore.getState();
  const size = [window.innerWidth, window.innerHeight] as const;
  restore.defer(() => useRightPanelStore.setState(before, true));
  await page.viewport(1300, 780);
  try {
    before.setThreadPanelOpen(thread, "inline", true);
    const onDetailsAction = vi.fn();
    await using _screen = await open({ desktop: { onDetailsAction } });
    const button = page.getByRole("button", { name: "Open details" });
    await expect.element(button).toBeVisible();
    const card = button.element().closest('[data-thread-details-panel="inline"]')!;
    expect(card).not.toBeNull();

    const id = await act(() =>
      toastManager.add({
        title: "Star on GitHub",
        description: "Support the project.",
        timeout: 0,
      }),
    );
    restore.defer(() => toastManager.close(id));
    const message = page.getByText("Star on GitHub");
    await expect.element(message).toBeVisible();
    const toast = message.element().closest("[data-position]")!;
    await Promise.all(
      toast.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
    await clickHeaderControl(button.element(), "center");
    expect(onDetailsAction).toHaveBeenCalledOnce();
    expectNoOverlap({ toast, card });
  } finally {
    await page.viewport(...size);
  }
});

it("keeps toast actions clickable and passes clicks through empty toast space", async () => {
  using _storage = keepBrowserStorage();
  using restore = new DisposableStack();
  await using _screen = await open({ desktop: {} });
  await choose("Memory…");
  const toastAction = vi.fn();
  const id = await act(() =>
    toastManager.add({
      title: "Changes saved",
      timeout: 0,
      actionProps: { children: "Open changes", onClick: toastAction },
    }),
  );
  restore.defer(() => toastManager.close(id));
  const action = page.getByRole("button", { name: "Open changes" });
  // The entering toast moves between measuring its button and sending a coordinate click.
  await action.click();
  expect(toastAction).toHaveBeenCalledOnce();

  const viewport = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]')!;
  // The viewport can grow independently of the visible toast cards.
  viewport.style.minHeight = "240px";
  const bounds = viewport.getBoundingClientRect();
  const panel = memoryPanel().element();
  const clickThrough = vi.fn();
  const target = document.createElement("button");
  target.type = "button";
  target.textContent = "Click below toast";
  target.style.cssText = `position:fixed;left:${bounds.left + 20}px;top:${bounds.bottom - 40}px`;
  target.onclick = clickThrough;
  panel.append(target);
  const targetBounds = target.getBoundingClientRect();
  const x = targetBounds.x + targetBounds.width / 2;
  const y = targetBounds.y + targetBounds.height / 2;
  expect(document.elementFromPoint(x, y)).toBe(target);
  await commands.clickAt(x, y);
  expect(clickThrough).toHaveBeenCalledOnce();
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

it("pauses all my agents from the menu and resumes from the pause chip", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open();
  await expect.element(pauseChip()).not.toBeInTheDocument();
  await choose("Pause all my agents");
  await expect.element(pauseChip()).toHaveTextContent("Your agents are paused");
  expect(mutations()).toEqual([
    ["banneretPause.change", { environmentId, input: { kind: "pause" } }],
  ]);
  await pauseChip().click();
  await dialog("Automatic work is paused").getByRole("button", { name: "Resume" }).click();
  await expect.element(pauseChip()).not.toBeInTheDocument();
  expect(mutations().at(-1)).toEqual([
    "banneretPause.change",
    { environmentId, input: { kind: "resume" } },
  ]);
  await expect.element(title()).toHaveFocus();
});

it.each(["Escape", "outside click", "Escape after the desktop menu"])(
  "dismisses the pause panel from the thread title with %s and keeps agents paused",
  async (method) => {
    using _storage = keepBrowserStorage();
    await using screen = await open({ withPauseHost: true });
    const panel = page
      .getByRole("region", { name: "Your agents are paused" })
      .filter({ hasText: "Automatic work on desk waits" });
    if (method === "Escape after the desktop menu") {
      const showContextMenu = async (items: ContextMenuItem[]) =>
        items.find(({ label }) => label === "Pause all my agents")?.id;
      using _bridge = stubGlobal("desktopBridge", { showContextMenu });
      await title().click();
      await expect.element(panel).toBeVisible();
    } else {
      await choose("Pause all my agents");
      await expect.element(panel).toBeVisible();
    }

    if (method === "outside click") await screen.locator.click({ position: { x: 2, y: 2 } });
    else await userEvent.keyboard("{Escape}");

    expect(panel.query()).toBeNull();
    await expect.element(title()).toHaveFocus();
    await expect.element(pauseChip()).toBeVisible();
    expect(mutations()).toEqual([
      ["banneretPause.change", { environmentId, input: { kind: "pause" } }],
    ]);
  },
);

it("dismisses the pause popover without resuming and restores focus on Escape", async () => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({ status: { ...idle, paused: true, localPaused: true } });
  const popup = dialog("Automatic work is paused");
  await pauseChip().click();
  await expect.element(popup.getByRole("button", { name: "Resume" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(pauseChip()).toHaveFocus();
  await pauseChip().click();
  await _screen.getByRole("textbox", { name: "Message" }).click();
  await expect.element(popup).not.toBeInTheDocument();
  expect(mutations()).toHaveLength(0);
});

it("hides and restores Pause in the thread title menu", async () => {
  using storage = new DisposableStack();
  storage.use(keepBrowserStorage());
  storage.use(pauseScope());
  const before = useFeatureChoices.getState();
  storage.defer(() => useFeatureChoices.setState(before, true));
  await using _screen = await open({ memory: "none", flags: [] });
  await title().click();
  await expect.element(item("Pause all my agents")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await act(() =>
    useFeatureChoices.setState({
      [environmentId]: [{ workspaceId: null, feature: "pause", enabled: false }],
    }),
  );
  await title().click();
  await expect.element(item("Find in thread")).toBeVisible();
  await expect.element(item("Pause all my agents")).not.toBeInTheDocument();
  await expect.element(item("Stop all…")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await act(() => useFeatureChoices.setState({ [environmentId]: [] }));
  await title().click();
  await expect.element(item("Pause all my agents")).toBeVisible();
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
  await dialog("Automatic work is paused").getByRole("button", { name: "Resume" }).click();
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
  const banners = page.getByRole("region", { name: "Your agents are paused" });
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
  for (const label of ["Find in thread", "Tool access…", "Pause all my agents", "Stop all…"])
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
    .element(page.getByRole("menuitem", { name: /Pause all my agents.*doesn't support pause/ }))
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
  for (const label of ["Tool access…", "Pause all my agents", "Stop all…"])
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
    .element(page.getByRole("button", { name: "Pause all my agents", exact: true }))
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
    await using _screen = await open({ memory, desktop: {} });
    await choose("Memory…");
    await expect
      .element(memoryPanel().getByText(memory === "empty" ? /Notes will appear here/ : note.text))
      .toBeVisible();
    const composer = page.getByRole("textbox", { name: "Message" });
    await expect.element(composer).toBeVisible();
    expectClickable(composer.element(), "Message");
    expectInside(memoryPanel().element(), windowRect(), "Memory");
    expectMemoryHeaderAligned(memoryPanel());
    expectNoDragControls(memoryPanel().element());
    expectNoPageScroll();
    await at.screenshot();
  });
}

forEachViewport("Memory scrolls above a usable composer", async (at) => {
  using _storage = keepBrowserStorage();
  await using _screen = await open({ desktop: { manyNotes: true } });
  await choose("Memory…");
  const panel = memoryPanel().element();
  const list = panel.querySelector<HTMLElement>("[data-memory-scroll]")!;
  const close = memoryPanel().getByRole("button", { name: "Close Memory" }).element();
  const last = memoryPanel().getByText("Keep the checklist for step 40.");
  await expect.element(last).toBeInTheDocument();
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect.element(composer).toBeVisible();
  const overlay = composer.element().closest("[data-chat-composer-overlay]")!;
  expect(panel.getBoundingClientRect().bottom).toBeCloseTo(overlay.getBoundingClientRect().top, 0);
  await clickHeaderControl(composer.element(), "center");
  await userEvent.keyboard("Follow up on the checklist");
  await expect.element(composer).toHaveValue("Follow up on the checklist");
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
  const approval = page.getByText("Approve command").element();
  expect(approval.closest("[inert]")).not.toBeNull();
  const { x, y, width, height } = approval.getBoundingClientRect();
  expect(panel.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);
  expect(getComputedStyle(panel).backgroundColor).toBe(
    getComputedStyle(panel.parentElement!).backgroundColor,
  );
  expectNoPageScroll();
  await at.screenshot();
  list.scrollTop = list.scrollHeight;
  expectClickable(last.element(), "last note");
  expectClickable(close, "Close Memory");
  expectNoPageScroll();
});
