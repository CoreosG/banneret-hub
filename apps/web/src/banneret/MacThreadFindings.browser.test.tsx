import "../index.css";

import { createMemoryHistory } from "@tanstack/react-router";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { Persistence } from "@t3tools/client-runtime/platform";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  TASK_LEASE_WS_METHODS,
  WS_METHODS,
  type CallApproval,
  type ProjectReadFileInput,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadLaunchResult,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { openCommandPalette } from "~/commandPaletteBus";
import { draftFanoutSelectionsAtom } from "~/components/chat/chatViewSend";
import {
  DraftId,
  subscribeDraftThreadPromotion,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { environmentThreadShells } from "~/state/threads";
import {
  answerRpc,
  dispatchedCommands,
  emitThreadEvent,
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  type FakeThread,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { threadWithQuestion } from "./test/threadWithQuestion";
import { act, render } from "../../test/render";
import { setMemoryPanel } from "./chat/memoryPanel";
import { relayKey } from "./enrolmentStore";
import { useOrchestrators } from "./orchestratorStore";
import { personKey, useSurfaceState } from "./orchestratorSurface/surfaceState";
import { TABS_STORAGE_KEY } from "./tabs/tabs.logic";
import { __reloadTabsForTests } from "./tabs/tabsStore";
import { WORKSPACE_TABS_STORAGE_KEY } from "./tabs/workspaceTabs.logic";
import { __reloadWorkspaceTabsForTests } from "./tabs/workspaceTabsStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectInside, expectUnclipped, forEachViewport, windowRect } from "./test/viewports";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const driver: FakeDriver = {
    ...fakeDriver,
    connect: (entry) =>
      Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: {
          ...lease.session,
          initialConfig: Effect.map(lease.session.initialConfig, (config) => ({
            ...config,
            scratchWorkspaceRoot: "/Users/test-user/.banneret/scratch",
          })),
          subscribeServerConfig: () =>
            Stream.map(lease.session.subscribeServerConfig(), (event) =>
              event.type === "snapshot"
                ? {
                    ...event,
                    config: {
                      ...event.config,
                      scratchWorkspaceRoot: "/Users/test-user/.banneret/scratch",
                    },
                  }
                : event,
            ),
        },
      })),
  };
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
});

const replayRouting = vi.hoisted(() => ({ refresh: null as (() => Promise<boolean>) | null }));

vi.mock(import("~/components/chat/useDraftEnvironmentRouting"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useDraftEnvironmentRouting(input) {
      const routing = actual.useDraftEnvironmentRouting(input);
      return { ...routing, refreshBeforeSend: replayRouting.refresh ?? routing.refreshBeforeSend };
    },
  };
});

const sendingAccess = vi.hoisted(() => ({ pending: false, listeners: new Set<() => void>() }));

vi.mock(import("~/state/session"), async (importOriginal) => {
  const [actual, { useSyncExternalStore }] = await Promise.all([importOriginal(), import("react")]);
  function subscribe(notify: () => void) {
    sendingAccess.listeners.add(notify);
    return () => sendingAccess.listeners.delete(notify);
  }
  return {
    ...actual,
    useEnvironmentScope(environmentId, scope) {
      const granted = actual.useEnvironmentScope(environmentId, scope);
      const pending = useSyncExternalStore(subscribe, () => sendingAccess.pending);
      return granted && !(pending && scope === AuthOrchestrationOperateScope);
    },
    readEnvironmentScope(environmentId, scope) {
      return (
        !(sendingAccess.pending && scope === AuthOrchestrationOperateScope) &&
        actual.readEnvironmentScope(environmentId, scope)
      );
    },
  };
});

function setSendingAccessPending(pending: boolean) {
  sendingAccess.pending = pending;
  for (const listener of sendingAccess.listeners) listener();
}

const coldConnection = vi.hoisted(() => ({ active: false }));
const connecting = vi.hoisted(() => ({ active: false, listeners: new Set<() => void>() }));

vi.mock(import("~/state/environments"), async (importOriginal) => {
  const [actual, { useSyncExternalStore }] = await Promise.all([importOriginal(), import("react")]);
  function subscribe(notify: () => void) {
    connecting.listeners.add(notify);
    return () => connecting.listeners.delete(notify);
  }
  return {
    ...actual,
    useEnvironments() {
      const current = actual.useEnvironments();
      const pending = useSyncExternalStore(subscribe, () => connecting.active);
      if (!pending) return current;
      return {
        ...current,
        environments: current.environments.map((environment) => ({
          ...environment,
          connection: { phase: "connecting", error: null, traceId: null },
        })),
      } satisfies ReturnType<typeof actual.useEnvironments>;
    },
  };
});

function showConnecting(active: boolean) {
  connecting.active = active;
  for (const notify of connecting.listeners) notify();
}

vi.mock(import("~/connection/storage"), async (importOriginal) => {
  const storage = await importOriginal();
  return {
    ...storage,
    layer: Layer.effectContext(
      Effect.map(Layer.build(storage.layer), (context) => {
        const cache = Context.get(context, Persistence.EnvironmentCacheStore);
        return Context.add(context, Persistence.EnvironmentCacheStore, {
          ...cache,
          loadShell: (id) => (coldConnection.active ? Effect.succeedNone : cache.loadShell(id)),
          loadThread: (environmentId, threadId) =>
            coldConnection.active ? Effect.succeedNone : cache.loadThread(environmentId, threadId),
          loadServerConfig: (id) =>
            coldConnection.active ? Effect.succeedNone : cache.loadServerConfig(id),
        });
      }),
    ),
  };
});

function openRoute(
  path: string,
  router = getRouter(createMemoryHistory({ initialEntries: [path] })),
  settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>,
) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...settings,
  });
  // AppRoot mounts this router itself.
  return router.load().then(() => render(<AppRoot router={router} />, { router: false }));
}

type FakeClient = Effect.Success<ReturnType<FakeDriver["connect"]>>["session"]["client"];

function openNoProjectDraft(
  stack: DisposableStack,
  launch?: {
    readonly router: ReturnType<typeof getRouter>;
    readonly threads: FakeThread[];
    readonly published: Deferred.Deferred<FakeThread>;
    readonly client: Deferred.Deferred<FakeClient>;
  },
  router?: ReturnType<typeof getRouter>,
  draft?: { readonly id: DraftId; readonly prepare?: () => void },
) {
  const scratchProjectId = launch ? PROJECT_ID : ProjectId.make("old-scratch");
  stack.use(installFakeEnvironment(launch?.threads ?? []));
  const at = "2026-01-01T00:00:00.000Z";
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => {
      const snapshot = (
        threads: Extract<
          OrchestrationV2ShellStreamItem,
          { kind: "snapshot" }
        >["snapshot"]["threads"] = [],
      ): OrchestrationV2ShellStreamItem => ({
        kind: "snapshot",
        snapshot: {
          schemaVersion: 1,
          snapshotSequence: threads.length > 0 ? 1 : 0,
          projects: [
            {
              id: scratchProjectId,
              title: "No project",
              legacyScratch: true,
              defaultModelSelection: null,
              workspaceRoot: "/Users/test-user/.t3/scratch",
              scripts: [],
              createdAt: at,
              updatedAt: at,
            },
          ],
          threads,
          archivedThreads: [],
        },
      });
      const initial = Stream.fromIterable<OrchestrationV2ShellStreamItem>([
        snapshot(),
        { kind: "synchronized" },
      ]);
      if (!launch) return initial;
      return initial.pipe(
        Stream.concat(
          Stream.fromEffect(
            Effect.gen(function* () {
              const thread = yield* Deferred.await(launch.published);
              const client = yield* Deferred.await(launch.client);
              const family = yield* client[ORCHESTRATION_V2_WS_METHODS.getThreadFamily]({
                threadId: thread.id,
              });
              return snapshot(
                family.threads.map((shell) => ({
                  ...shell,
                  ...("scratchWorkspaceId" in thread
                    ? { scratchWorkspaceId: thread.scratchWorkspaceId as string }
                    : {}),
                })),
              );
            }),
          ),
        ),
        Stream.concat(Stream.never),
      );
    }),
  );
  if (launch) return openRoute("/", launch.router);
  const draftId = draft?.id ?? DraftId.make("saved-no-project-draft");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, scratchProjectId), draftId);
  draft?.prepare?.();
  return openRoute(`/draft/${draftId}`, router);
}

function openConversation(stack: DisposableStack, turns = 2) {
  const thread = threadWithHistory("Weekend", turns);
  stack.use(
    installFakeEnvironment([
      {
        ...thread,
        items: thread.items.map((item) =>
          item.type === "assistant_message"
            ? { ...item, text: item.text.split("\n", 1)[0]! }
            : item,
        ),
      },
    ]),
  );
  return openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
}

const question = () => page.getByRole("heading", { name: "What should we work on?" });
const reply = () => page.getByText("Answer 1 for Weekend.", { exact: true });

it("asks a plain question in a saved No project draft", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openNoProjectDraft(stack);
  await expect.element(question()).toBeVisible();
  await expect.element(page.getByText("or start without a project")).not.toBeInTheDocument();
});

it("does not show bare minimap strokes next to two visible turns", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openConversation(stack);
  await expect.element(reply()).toBeVisible();
  await expect.element(page.getByTestId("timeline-minimap")).not.toBeVisible();
});

it("keeps the gutter clear when three short turns already fit", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const size = [window.innerWidth, window.innerHeight] as const;
  await page.viewport(1600, 1000);
  try {
    await using _app = await openConversation(stack, 3);
    await expect.element(page.getByText("Answer 2 for Weekend.", { exact: true })).toBeVisible();
    await vi.waitFor(() => {
      const rail = page.getByTestId("timeline-minimap").element();
      expect(rail.querySelectorAll('[data-minimap-strip][data-in-view="true"]')).toHaveLength(3);
      expect(getComputedStyle(rail).visibility).toBe("hidden");
    });
  } finally {
    await page.viewport(...size);
  }
});

forEachViewport("a saved No project draft asks what to work on", async (at) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  resetConnectionFixture(stack);
  await using _app = await openNoProjectDraft(stack);
  await expect.element(question()).toBeVisible();
  await at.screenshot();
  expectUnclipped(question().element(), "Draft heading");
});

forEachViewport("a short conversation leaves the reply gutter clear", async (at) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _app = await openConversation(stack);
  await expect.element(reply()).toBeVisible();
  await vi.waitFor(() => expectUnclipped(reply().element(), "Assistant reply"));
  await at.screenshot();
  await expect.element(page.getByTestId("timeline-minimap")).not.toBeVisible();
});

forEachViewport(
  "a long conversation keeps the gutter clear around Memory and approvals",
  async (at) => {
    using _storage = keepBrowserStorage();
    using stack = new DisposableStack();
    gateProviderCatalog(stack).ready();
    const thread = threadWithHistory("Memory layout", 24);
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
    stack.defer(() => setMemoryPanel(threadRef, false));
    const approval = Deferred.makeUnsafe<readonly CallApproval[]>();
    stack.use(installFakeEnvironment([thread]));
    stack.use(
      answerRpc("memory.summary", () =>
        Effect.succeed({ total: 0, proposed: 0, disputed: 0, place: "p", person: true }),
      ),
    );
    stack.use(
      answerRpc("plugins.approvals", () =>
        Stream.succeed<readonly CallApproval[]>([]).pipe(
          Stream.concat(Stream.fromEffect(Deferred.await(approval))),
          Stream.concat(Stream.never),
        ),
      ),
    );
    await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);

    const rail = page.getByTestId("timeline-minimap");
    await expect.element(rail).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(
        rail.element().querySelector('[data-minimap-strip][data-in-view="true"]'),
      ).not.toBeNull();
      expect(
        rail.element().querySelector('[data-minimap-strip][data-in-view="false"]'),
      ).not.toBeNull();
    });
    if (rail.element().getAttribute("data-persistent-gutter") === "true") {
      await expect.element(rail).toBeVisible();
    }
    const markersIn = (area: DOMRect) =>
      [...rail.element().querySelectorAll("[data-minimap-strip]")].filter((marker) => {
        const box = marker.getBoundingClientRect();
        return (
          marker.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          box.left < area.right &&
          box.right > area.left &&
          box.top < area.bottom &&
          box.bottom > area.top
        );
      });

    await act(() => setMemoryPanel(threadRef, true));
    const memory = page.getByRole("region", { name: "Memory", exact: true });
    await expect.element(memory).toBeVisible();
    expect
      .soft(markersIn(memory.element().getBoundingClientRect()), "markers over Memory")
      .toHaveLength(0);
    await at.screenshot();
    await memory.getByRole("button", { name: "Close Memory" }).click();

    Deferred.doneUnsafe(
      approval,
      Effect.succeed([
        {
          id: "weekend-call",
          threadId: thread.id,
          threadTitle: thread.title,
          turn: thread.runs.at(-1)!.id,
          source: "banneret",
          name: "memory.propose",
          args: JSON.stringify({ notes: Array.from({ length: 18 }, (_, i) => `Note ${i}`) }),
          sensitive: false,
          allowAlways: true,
          created: Date.parse("2026-12-04T09:00:00.000Z"),
          state: "pending",
          actor: "",
          reason: "",
        },
      ]),
    );
    await page.getByRole("button", { name: "Review decisions" }).click();
    const card = page.getByRole("region", { name: "Exact call approval" });
    await expect.element(card).toBeVisible();
    const box = card.element().getBoundingClientRect();
    const gutterLeft = rail.element().getBoundingClientRect().left;
    const gutterAndCard = new DOMRect(gutterLeft, box.top, box.right - gutterLeft, box.height);
    expect(markersIn(gutterAndCard), "markers beside the approval card").toHaveLength(0);
    await at.screenshot();
  },
);

function resetConnectionFixture(stack: DisposableStack) {
  // The registry can keep a prior fixture's live shell after the view unmounts.
  coldConnection.active = true;
  appAtomRegistry.reset();
  stack.defer(() => {
    appAtomRegistry.reset();
    coldConnection.active = false;
  });
}

function gateProviderCatalog(stack: DisposableStack) {
  resetConnectionFixture(stack);
  stack.defer(
    subscribeDraftThreadPromotion({
      registry: appAtomRegistry,
      threadShellAtom: environmentThreadShells.quietThreadShellAtom,
      threadRefsAtom: environmentThreadShells.threadRefsAtom,
    }),
  );
  const ready = Deferred.makeUnsafe<void>();
  const connect = fakeDriver.connect;
  const closed = Deferred.makeUnsafe<never, ConnectionTransientError>();
  const client = Deferred.makeUnsafe<FakeClient>();
  const connection = vi.spyOn(fakeDriver, "connect").mockImplementation((entry) =>
    Effect.map(connect(entry), (lease) => {
      Deferred.doneUnsafe(client, Effect.succeed(lease.session.client));
      return {
        ...lease,
        session: {
          ...lease.session,
          closed: Effect.flatMap(Deferred.isDone(ready), (done) =>
            done ? Effect.never : Deferred.await(closed),
          ),
          // Let the shell subscribe while the full configuration is still on its way.
          initialConfig: Effect.flatMap(Deferred.isDone(ready), (done) =>
            done
              ? lease.session.initialConfig
              : Effect.fail(
                  new ConnectionTransientError({
                    reason: "session-pending",
                    detail: "Loading providers",
                  }),
                ),
          ),
          subscribeServerConfig: () =>
            Stream.concat(
              Stream.fromEffect(Deferred.await(ready)).pipe(Stream.drain),
              lease.session.subscribeServerConfig(),
            ),
        },
      };
    }),
  );
  stack.defer(() => connection.mockRestore());
  return {
    client,
    ready: () => Deferred.doneUnsafe(ready, Effect.void),
    fail: () =>
      Deferred.doneUnsafe(
        closed,
        Effect.fail(
          new ConnectionTransientError({ reason: "remote-unavailable", detail: "Catalog failed" }),
        ),
      ),
  };
}

it.each([
  { source: "typing", connection: "loading" },
  { source: "programmatic DOM replacement", connection: "loading" },
  { source: "replacing a file chip", connection: "loading" },
  { source: "programmatic DOM replacement", connection: "ready" },
  { source: "paste", connection: "ready" },
  { source: "typing", connection: "ready", company: true },
  { source: "IME", connection: "ready" },
])("sends a new No project draft from $source with providers $connection", sendNewNoProjectDraft);

async function sendNewNoProjectDraft({
  source,
  connection,
  company,
}: {
  source: string;
  connection: string;
  company?: boolean;
}) {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const catalog = gateProviderCatalog(stack);
  if (connection === "ready") catalog.ready();
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, ({ relativePath }: ProjectReadFileInput) =>
      Effect.succeed({
        relativePath,
        contents: "",
        byteLength: 0,
        truncated: false,
        exists: false,
      }),
    ),
  );
  const launched = Deferred.makeUnsafe<OrchestrationV2ThreadLaunchResult>();
  const launch = vi.fn((_input: OrchestrationV2ThreadLaunchInput) => Deferred.await(launched));
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  const threads: FakeThread[] = [];
  const published = Deferred.makeUnsafe<FakeThread>();
  await using _app = await openNoProjectDraft(stack, {
    router,
    threads,
    published,
    client: catalog.client,
  });

  const composer = page.getByTestId("composer-editor");
  const prompt = source === "IME" ? "週末の予定を立てる。" : "Plan the weekend.";
  await expect.element(question()).toBeVisible();
  if (connection === "ready") {
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))).not.toBeNull(),
    );
    stack.use(
      answerRpc(WS_METHODS.projectsEnsureScratch, () => Effect.succeed({ projectId: PROJECT_ID })),
    );
    if (company) {
      const { setActiveWorkspace, useWorkspacesStore } = await import("./workspacesStore");
      const previous = useWorkspacesStore.getState();
      stack.defer(() => useWorkspacesStore.setState(previous, true));
      useWorkspacesStore.setState({
        local: [
          {
            id: "company",
            name: "Company",
            kind: "solo",
            projectKeys: [],
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      });
      await act(() => setActiveWorkspace("company"));
    }
    await act(() => openCommandPalette({ open: "new-thread-in" }));
    await page.getByRole("option", { name: /^No project · Render scenarios(?:$| )/ }).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/draft\//));
    await expect.element(question()).toBeVisible();
    if (company) {
      const draftId = DraftId.make(router.state.location.pathname.slice("/draft/".length));
      const draft = useComposerDraftStore.getState().getDraftSession(draftId);
      const { scratchDraftOwner } = await import("./scratchOwnership");
      expect(scratchDraftOwner(draft?.logicalProjectKey)).toBe("company");
    }
  }
  await composer.click();
  const element = composer.element();
  const pressReturn = (isComposing = false) =>
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        isComposing,
        bubbles: true,
        cancelable: true,
      }),
    );
  if (source === "replacing a file chip") {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
    await act(() => {
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    await expect.element(composer.getByText("notes.txt", { exact: true })).toBeVisible();
  }
  if (source === "programmatic DOM replacement" || source === "replacing a file chip") {
    // Keep the edit and Return in the same task so the mutation observer has not synced the draft.
    await act(() => {
      element.textContent = prompt;
      pressReturn();
    });
  } else if (source === "paste") {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", prompt);
    await act(() => {
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    await userEvent.keyboard("{Enter}");
  } else if (source === "IME") {
    await act(() => {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      element.textContent = prompt;
      pressReturn(true);
    });
    expect(launch).not.toHaveBeenCalled();
    expect(element.textContent).toBe(prompt);
    await act(() => {
      element.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: prompt }),
      );
      pressReturn();
    });
  } else {
    await userEvent.type(composer, prompt);
    await userEvent.keyboard("{Enter}");
  }
  if (connection === "loading") {
    await expect.element(page.getByText("Waiting for providers…", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    expect(launch).not.toHaveBeenCalled();
    catalog.ready();
  }
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  if (company) expect(launch.mock.calls[0]?.[0].scratchWorkspaceId).toBe("company");

  const [{ threadId, projectId, initialMessage, title, modelSelection }] = launch.mock.calls[0]!;
  expect(projectId).toBe(PROJECT_ID);
  expect(initialMessage?.text).toBe(prompt);
  if (source === "replacing a file chip") expect(initialMessage?.attachments ?? []).toEqual([]);
  if (!threadId || !initialMessage?.messageId) throw new Error("Missing first message identity");

  const fixture = threadWithHistory(threadId, 1, modelSelection);
  const userMessage = fixture.items.find((item) => item.type === "user_message")!;
  const thread = {
    ...fixture,
    title,
    ...(company ? { scratchWorkspaceId: "company" } : {}),
    items: [{ ...userMessage, messageId: initialMessage.messageId, text: initialMessage.text }],
  };
  threads.push(thread);
  Deferred.doneUnsafe(
    launched,
    Effect.gen(function* () {
      const client = yield* Deferred.await(catalog.client);
      const result = yield* Stream.runHead(
        client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({ threadId }),
      ).pipe(Effect.orDie);
      const first = Option.getOrThrow(result);
      if (first.kind !== "snapshot") throw new Error("Missing launched thread snapshot");
      Deferred.doneUnsafe(published, Effect.succeed(thread));
      return { threadId, projection: first.projection, resumed: false, sequence: 1 };
    }),
  );

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadId}`),
  );
  const message = page
    .getByLabelText("Conversation", { exact: true })
    .getByText(prompt, { exact: true });
  await expect.element(message).toBeVisible();
  await vi.waitFor(() => expect(composer.element().textContent).toBe(""));
  expect(message.elements()).toHaveLength(1);
  expect(launch).toHaveBeenCalledOnce();
  expect(useComposerDraftStore.getState().listDraftThreadKeys()).not.toContain(
    `${ENVIRONMENT_ID}:${threadId}`,
  );
  await expect.element(page.getByText("Unsent draft", { exact: true })).not.toBeInTheDocument();
}

async function openOrchestrator(
  stack: DisposableStack,
  providers?: readonly unknown[],
  beforeOpen?: () => void,
  useCurrentViewport = false,
) {
  await using view = new AsyncDisposableStack();
  const size = [window.innerWidth, window.innerHeight] as const;
  if (!useCurrentViewport) view.defer(() => page.viewport(...size));
  const thread = threadWithHistory("Orchestrator", 2);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useRightPanelStore.getState().removeThread(ref);
  stack.defer(() => useRightPanelStore.getState().removeThread(ref));
  const previous = useOrchestrators.getState();
  stack.defer(() => useOrchestrators.setState(previous, true));
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId: ENVIRONMENT_ID, relayOrigin: "" })]: {
        main: thread.id,
        projects: {},
      },
    },
  });
  stack.use(
    installFakeEnvironment([thread], {
      acceptCommands: true,
      ...(providers ? { providers } : {}),
    }),
  );
  stack.use(
    answerRpc(TASK_LEASE_WS_METHODS.orchestrator, () =>
      Effect.succeed({ main: thread.id, projects: {} }),
    ),
  );
  if (!useCurrentViewport) await page.viewport(1440, 900);
  beforeOpen?.();
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  view.use(await openRoute(path, router));
  return Object.assign(view.move(), { router });
}

it("can close the main orchestrator's tab while its conversation is open", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  localStorage.removeItem(TABS_STORAGE_KEY);
  localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
  __reloadTabsForTests();
  __reloadWorkspaceTabsForTests();
  await using app = await openOrchestrator(stack);

  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const tab = page.getByRole("tab", { name: "Thread Orchestrator", exact: true });
  await expect.element(tab).toBeVisible();
  await userEvent.hover(tab);
  await page.getByRole("button", { name: "Close Thread Orchestrator", exact: true }).click();

  await expect.element(tab).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toMatch(/^\/(?:draft\/[^/]+)?$/),
  );
});

it.each([
  { loading: "providers", notice: "Waiting for providers…", submit: "Return" },
  { loading: "environment", notice: "Waiting for the environment to connect", submit: "Return" },
  {
    loading: "environment",
    notice: "Waiting for the environment to connect",
    submit: "Send button",
  },
])(
  "sends one follow-up from $submit after the existing orchestrator loads $loading",
  async ({ loading, notice, submit }) => {
    using _storage = keepBrowserStorage();
    using stack = new DisposableStack();
    const catalog = loading === "providers" ? gateProviderCatalog(stack) : null;
    await using _app = await openOrchestrator(stack);
    const composer = page.getByTestId("composer-editor");
    const prompt = "Continue the weekend plan.";
    await composer.fill(prompt);
    if (!catalog) {
      await expect
        .element(page.getByRole("button", { name: "Submit message", exact: true }))
        .toBeEnabled();
      await act(() => showConnecting(true));
      stack.defer(() => showConnecting(false));
    }
    if (submit === "Return") await userEvent.keyboard("{Enter}");
    else await page.getByRole("button", { name: "Submit message", exact: true }).click();
    await expect.element(page.getByText(notice, { exact: true })).toBeVisible();
    expect(
      dispatchedCommands().filter((command) => command.type === "message.dispatch"),
    ).toHaveLength(0);
    if (catalog) catalog.ready();
    else await act(() => showConnecting(false));
    await vi.waitFor(() =>
      expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual(
        [expect.objectContaining({ threadId: "Orchestrator", text: prompt })],
      ),
    );
  },
);

it.each([
  { blockedBy: "an empty catalog", reason: "No provider available" },
  { blockedBy: "loading thread details", reason: "Messages loading" },
])("explains why Return cannot send with $blockedBy", async ({ blockedBy, reason }) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  gateProviderCatalog(stack).ready();
  const noProvider = blockedBy === "an empty catalog";
  if (!noProvider)
    stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => Stream.never));
  await using _app = await openOrchestrator(stack, noProvider ? [] : undefined);
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))).not.toBeNull(),
  );
  const composer = page.getByTestId("composer-editor");
  if (noProvider) {
    await expect
      .element(composer)
      .toHaveAttribute("aria-placeholder", "Enable a provider in Settings to send a message");
  }
  const prompt = "Keep the unsent follow-up.";
  await composer.fill(prompt);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("status").filter({ hasText: reason })).toBeVisible();
  await expect.element(composer).toHaveTextContent(prompt);
  expect(
    dispatchedCommands().filter((command) => command.type === "message.dispatch"),
  ).toHaveLength(0);
});

it.each([
  { exit: "fails", reason: "Couldn't load providers. Send again when providers are available." },
  { exit: "is cancelled", reason: "Send cancelled." },
])("keeps the draft when the held provider send $exit", async ({ exit, reason }) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const catalog = gateProviderCatalog(stack);
  const launch = vi.fn(() => Effect.never);
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  await using _app = await openNoProjectDraft(stack);
  const composer = page.getByTestId("composer-editor");
  const prompt = "Keep this draft.";
  await composer.fill(prompt);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Waiting for providers…", { exact: true })).toBeVisible();

  if (exit === "fails") {
    catalog.fail();
  } else {
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    catalog.ready();
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))).not.toBeNull(),
    );
  }

  await expect.element(page.getByText(reason, { exact: true })).toBeVisible();
  await expect.element(composer).toHaveTextContent(prompt);
  expect(launch).not.toHaveBeenCalled();
});

it.each(["edit", "model", "Settings"] as const)(
  "cancels a held draft after a change to %s",
  async (change) => {
    using _storage = keepBrowserStorage();
    using stack = new DisposableStack();
    const catalog = gateProviderCatalog(stack);
    const launch = vi.fn(() => Effect.never);
    stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
    const path = "/draft/saved-no-project-draft";
    const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
    await using _app = await openNoProjectDraft(stack, undefined, router);
    const editor = page.getByTestId("composer-editor");
    await editor.fill("Keep the original draft.");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Waiting for providers…", { exact: true })).toBeVisible();

    if (change === "edit") {
      await editor.fill("Keep the edited draft.");
    } else if (change === "model") {
      const draft = useComposerDraftStore
        .getState()
        .getDraftThread(DraftId.make("saved-no-project-draft"));
      if (!draft) throw new Error("Missing draft");
      const models = draftFanoutSelectionsAtom(
        scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, draft.threadId)),
      );
      const selection = threadWithHistory("model", 1).modelSelection!;
      await act(() =>
        appAtomRegistry.set(models, [selection, { ...selection, model: "another-model" }]),
      );
    } else {
      await act(() => router.navigate({ to: "/settings/general" }));
      await expect
        .element(page.getByRole("heading", { name: "Time format", exact: true }))
        .toBeVisible();
    }
    catalog.ready();
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))).not.toBeNull(),
    );
    expect(launch).not.toHaveBeenCalled();
    if (change === "Settings") {
      await act(() =>
        router.navigate({ to: "/draft/$draftId", params: { draftId: "saved-no-project-draft" } }),
      );
    }
    await expect.element(page.getByText(/^Not sent\./)).toBeVisible();
    await expect
      .element(editor)
      .toHaveTextContent(change === "edit" ? "Keep the edited draft." : "Keep the original draft.");
  },
);

it.each([
  { instanceId: "provider-a", model: "model-a" },
  { instanceId: "codex", model: "retired-model" },
])(
  "keeps a held draft when $instanceId/$model is absent from the catalog",
  async ({ instanceId, model }) => {
    using _storage = keepBrowserStorage();
    using stack = new DisposableStack();
    const catalog = gateProviderCatalog(stack);
    const launch = vi.fn(() => Effect.never);
    stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
    const draftId = DraftId.make(`held-model-${instanceId}`);
    await using _app = await openNoProjectDraft(stack, undefined, undefined, {
      id: draftId,
      prepare() {
        useComposerDraftStore
          .getState()
          .setModelSelection(
            draftId,
            { instanceId: ProviderInstanceId.make(instanceId), model },
            { explicit: true },
          );
      },
    });
    const editor = page.getByTestId("composer-editor");
    const prompt = "Send with my chosen model.";
    await editor.fill(prompt);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Waiting for providers…", { exact: true })).toBeVisible();

    catalog.ready();

    await expect
      .element(
        page.getByRole("status").filter({
          hasText: `${model} isn't available — choose a model to send`,
        }),
      )
      .toBeVisible();
    expect(launch).not.toHaveBeenCalled();
    await expect.element(editor).toHaveTextContent(prompt);
  },
);

function holdSendAccess(stack: DisposableStack, denied = false) {
  const reply = Promise.withResolvers<void>();
  stack.defer(reply.resolve);
  const fetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const response = await fetch(input, init);
    if (
      new URL(input instanceof Request ? input.url : String(input), window.location.href)
        .pathname !== "/api/auth/session"
    ) {
      return response;
    }
    await reply.promise;
    if (!denied) return response;
    const session = await response.json();
    return Response.json({
      ...session,
      scopes: session.scopes.filter((scope: string) => scope !== AuthOrchestrationOperateScope),
    });
  });
  stack.defer(() => spy.mockRestore());
  return reply.resolve;
}

it("cancels a held draft when routing moves it after permission is granted", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  gateProviderCatalog(stack).ready();
  const launch = vi.fn(() => Effect.never);
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  const draftId = DraftId.make("held-routing-draft");
  const refresh = vi.fn(async () => {
    useComposerDraftStore.getState().setDraftThreadContext(draftId, {
      projectRef: scopeProjectRef(EnvironmentId.make("destination"), PROJECT_ID),
    });
    return true;
  });
  replayRouting.refresh = refresh;
  stack.defer(() => {
    replayRouting.refresh = null;
  });
  await using _app = await openNoProjectDraft(stack, undefined, undefined, { id: draftId });
  const editor = page.getByTestId("composer-editor");
  const prompt = "Keep this on the original machine.";
  await editor.fill(prompt);
  await expect
    .element(page.getByRole("button", { name: "Submit message", exact: true }))
    .toBeEnabled();
  await act(() => setSendingAccessPending(true));
  stack.defer(() => setSendingAccessPending(false));
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Checking permission to send…", { exact: true }))
    .toBeVisible();
  expect(refresh).not.toHaveBeenCalled();

  await act(() => setSendingAccessPending(false));

  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(useComposerDraftStore.getState().getDraftThread(draftId)?.environmentId).toBe(
    "destination",
  );
  await expect
    .element(page.getByText("Not sent — the target machine changed", { exact: true }))
    .toBeVisible();
  expect(launch).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(prompt);
});

it.each([
  { access: "granted", submit: "Send button" },
  { access: "denied", submit: "Return" },
])(
  "holds $submit while session access is pending, then handles $access access",
  async ({ access, submit }) => {
    using _storage = keepBrowserStorage();
    using stack = new DisposableStack();
    gateProviderCatalog(stack).ready();
    let settleAccess!: () => void;
    await using _app = await openOrchestrator(stack, undefined, () => {
      settleAccess = holdSendAccess(stack, access === "denied");
    });
    const editor = page.getByTestId("composer-editor");
    const prompt = "Keep this pending message.";
    await editor.fill(prompt);
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(serverEnvironment.configValueAtom(ENVIRONMENT_ID))).not.toBeNull(),
    );
    if (submit === "Send button") {
      const send = page.getByRole("button", { name: "Submit message", exact: true });
      await expect.element(send).toBeEnabled();
      await send.click();
    } else {
      await userEvent.keyboard("{Enter}");
    }
    await expect.element(page.getByText("Checking permission to send…")).toBeVisible();
    expect(
      dispatchedCommands().filter((command) => command.type === "message.dispatch"),
    ).toHaveLength(0);
    settleAccess();
    if (access === "denied") {
      await expect
        .element(page.getByText("This connection cannot change threads.", { exact: true }))
        .toBeVisible();
      await expect.element(editor).toHaveTextContent(prompt);
      expect(
        dispatchedCommands().filter((command) => command.type === "message.dispatch"),
      ).toHaveLength(0);
    } else {
      await vi.waitFor(() =>
        expect(
          dispatchedCommands().filter((command) => command.type === "message.dispatch"),
        ).toEqual([expect.objectContaining({ threadId: "Orchestrator", text: prompt })]),
      );
    }
  },
);

it("explains why Return cannot submit an incomplete required answer", async () => {
  using _storage = keepBrowserStorage();
  const fixture = threadWithQuestion("Choose", "What should we do?");
  const thread = {
    ...fixture,
    items: fixture.items.map((item) =>
      item.type === "user_input_request"
        ? {
            ...item,
            questions: item.questions.map((question) => ({ ...question, allowCustomAnswer: true })),
          }
        : item,
    ),
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("What should we do?", { exact: true })).toBeVisible();
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Answer the required question before submitting."))
    .toBeVisible();
  expect(dispatchedCommands().filter(({ type }) => type !== "thread.visit")).toHaveLength(0);
});

it("shows the minimap again when the approval resolves and its history row remains", async () => {
  using _storage = keepBrowserStorage();
  const fixture = threadWithQuestion("Approval", "Allow pwd?");
  const source = fixture.items.at(-1);
  const request = fixture.runtimeRequests?.[0];
  if (source?.type !== "user_input_request" || !request) throw new Error("Missing request fixture");
  const history = threadWithHistory("Approval", 18);
  const approval = {
    ...source,
    runId: null,
    ordinal: history.items.length,
    type: "approval_request" as const,
    requestId: request.id,
    requestKind: "command" as const,
    status: "waiting" as const,
    prompt: "Allow pwd?",
  };
  const pending = {
    ...request,
    kind: "command" as const,
    responseCapability: {
      type: "live" as const,
      providerSessionId: ProviderSessionId.make("approval-session"),
    },
  };
  const thread = {
    ...history,
    items: [...history.items, approval],
    runtimeRequests: [pending],
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  const rail = page.getByTestId("timeline-minimap");
  const card = page.getByRole("group", { name: "Command approval" });
  await expect.element(card).toBeVisible();
  await expect.element(rail).not.toBeVisible();
  await emitThreadEvent(thread.id, {
    type: "turn-item.updated",
    payload: { ...approval, status: "completed" },
  });
  await emitThreadEvent(thread.id, {
    type: "runtime-request.updated",
    payload: { ...pending, status: "resolved", resolvedAt: request.createdAt, decision: "accept" },
  });
  await expect.element(card).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-v2-item-type="approval_request"][data-work-entry-id]'),
    ).not.toBeNull(),
  );
  await vi.waitFor(() => expect(getComputedStyle(rail.element()).visibility).toBe("visible"));
});

it.each(["message", "notification"] as const)(
  "keeps a late approval above the next turn's %s",
  async (boundary) => {
    using _storage = keepBrowserStorage();
    const thread = threadWithHistory("ApprovalOrder", 2);
    const oldRun = thread.runs[0]!;
    const source = threadWithQuestion("ApprovalOrder", "Allow pwd?");
    const item = source.items.at(-1);
    const request = source.runtimeRequests?.[0];
    if (item?.type !== "user_input_request" || !request) throw new Error("Missing request fixture");
    const approval = {
      ...item,
      runId: oldRun.id,
      ordinal: 2,
      type: "approval_request" as const,
      requestId: request.id,
      requestKind: "command" as const,
      status: "waiting" as const,
      prompt: "Allow pwd?",
    };
    const nextPrompt = thread.items[2];
    if (nextPrompt?.type !== "user_message") throw new Error("Missing next prompt fixture");
    const notification = {
      ...nextPrompt,
      type: "notification" as const,
      ordinal: 1,
      source: { kind: "background_task" as const },
      outcome: "completed" as const,
      summary: "Background task finished",
    };
    using _environment = installFakeEnvironment([
      {
        ...thread,
        items:
          boundary === "notification"
            ? [thread.items[0]!, notification, approval]
            : [
                ...thread.items.slice(0, 2),
                approval,
                ...thread.items.slice(2).map((next) => ({
                  ...next,
                  ordinal: next.ordinal + 1,
                })),
              ],
        runtimeRequests: [
          {
            ...request,
            kind: "command",
            responseCapability: {
              type: "live",
              providerSessionId: ProviderSessionId.make("approval-order"),
            },
          },
        ],
      },
    ]);
    await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
    const card = page.getByRole("group", { name: "Command approval" });
    const nextTurn = page.getByText(
      boundary === "notification" ? notification.summary : "ApprovalOrder: question 1",
      { exact: true },
    );
    const expectOrder = () =>
      expect(
        card.element().compareDocumentPosition(nextTurn.element()) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await vi.waitFor(() => {
      const firstPrompt = page.getByText("ApprovalOrder: question 0", { exact: true }).element();
      expect(
        firstPrompt.compareDocumentPosition(card.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expectOrder();
    });
    // A replayed update can arrive at the tail while the runtime request still shows as pending.
    await emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: {
        ...approval,
        status: "completed",
        ordinal: 5,
        prompt: "Allow pwd after review?",
        updatedAt: DateTime.makeUnsafe("2026-03-17T19:13:28.000Z"),
      },
    });
    await vi.waitFor(() => expect(card.element().textContent).toContain("Allow pwd after review?"));
    await vi.waitFor(expectOrder);
  },
);

function exactCall(thread: FakeThread, turn = thread.runs[0]!.id): CallApproval {
  return {
    id: "proposal-call",
    threadId: thread.id,
    threadTitle: thread.title,
    turn,
    source: "banneret",
    name: "banneret_memory_propose",
    args: JSON.stringify({ key: "small-batches" }),
    sensitive: false,
    allowAlways: false,
    created: Date.parse("2026-12-04T09:00:00.000Z"),
    state: "pending",
    actor: "",
    reason: "",
  };
}

it("omits a resolved call approval until its originating turn loads", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const history = threadWithHistory("Missing turn", 2);
  const thread = { ...history, runs: history.runs.slice(1), items: history.items.slice(2) };
  stack.use(installFakeEnvironment([thread]));
  const resolved = { ...exactCall(history), actor: "Ada", state: "ran" as const };
  const visible = {
    ...exactCall(thread),
    id: "visible-call",
    actor: "Bela",
    state: "ran" as const,
  };
  stack.use(
    answerRpc("plugins.approvals", () =>
      Stream.succeed([resolved, visible]).pipe(Stream.concat(Stream.never)),
    ),
  );
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  const receipt = (call: CallApproval) =>
    page.getByRole("region", { name: "Exact call approval" }).filter({ hasText: call.actor });
  await expect.element(receipt(visible)).toBeVisible();
  await expect.element(receipt(resolved)).not.toBeInTheDocument();
});

it("keeps a pending call approval reachable after scrolling to the top", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const thread = threadWithHistory("Long chat", 24);
  stack.use(installFakeEnvironment([thread]));
  stack.use(
    answerRpc("plugins.approvals", () =>
      Stream.succeed([exactCall(thread, thread.runs.at(-1)!.id)]).pipe(Stream.concat(Stream.never)),
    ),
  );
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Long chat: question 23", { exact: true })).toBeVisible();
  const scroller = document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(scroller.clientHeight));
  scroller.focus();
  await userEvent.keyboard("{PageUp}");
  await vi.waitFor(() =>
    expect(scroller.scrollTop).toBeLessThan(scroller.scrollHeight - scroller.clientHeight - 100),
  );
  await userEvent.keyboard("{Home}");
  await expect.element(page.getByText("Long chat: question 0", { exact: true })).toBeInViewport();
  await expect
    .element(page.getByText("1 waiting for your decision", { exact: true }))
    .toBeInViewport();
  await page.getByRole("button", { name: "Review decisions" }).click();
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeInViewport();
});

it("references a foreign proposal in the decision banner and omits it from history", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-03-17T19:12:32.000Z"));
  vi.setSystemTime(now);
  stack.defer(() => vi.useRealTimers());
  const thread = threadWithHistory("Orchestrator", 2);
  const source = threadWithHistory("Source thread", 1);
  stack.use(installFakeEnvironment([thread, source]));
  const note = {
    key: "small-batches",
    text: "Send changes in small batches.",
    kind: "feedback",
    scope: "project",
    source: "Agent",
    why: "",
    flaggedBy: "",
    reason: "",
    version: "proposal-version",
    origin: { threadId: source.id, title: source.title, turn: thread.runs[0]!.id },
    trust: "proposed",
  };
  stack.use(
    answerRpc("memory.summary", () =>
      Effect.succeed({ total: 1, proposed: 1, disputed: 0, place: "p", person: true }),
    ),
  );
  stack.use(answerRpc("memory.list", () => Effect.succeed([{ ...note, place: "p" }])));
  stack.use(
    answerRpc(
      "memory.confirmProposals",
      (
        input: { notes: readonly { key: string; version: string }[] } | { confirmationId: string },
      ) =>
        Effect.sync(() => {
          if ("confirmationId" in input) {
            note.trust = "proposed";
            return null;
          }
          expect(input.notes).toEqual([{ key: note.key, version: note.version }]);
          note.trust = "confirmed";
          return { id: "foreign-receipt", expiresAt: now + 5000 };
        }),
    ),
  );
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Orchestrator: question 0", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Memory proposals to review", { exact: true })).toBeVisible();
  expect(page.getByText(note.text, { exact: true }).query()).toBeNull();
  await page.getByRole("button", { name: "Review decisions" }).click();
  await expect.element(page.getByText(`From ${source.title}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect
    .element(page.getByText("Memory proposals to review", { exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Memory proposals confirmed", { exact: true })).toBeVisible();
  expect(note.trust).toBe("confirmed");
  expect(page.getByText(note.text, { exact: true }).query()).toBeNull();
});

function mockProposalReview(stack: DisposableStack, thread: FakeThread, count: number) {
  const notes = Array.from({ length: count }, (_, index) => ({
    key: `review-${index + 1}`,
    text: `Review proposal ${index + 1}`,
    kind: "feedback",
    scope: "project",
    source: index % 2 ? "Provider capture" : "Orchestrator",
    ...(index % 2 ? { captureBatch: "capture" } : {}),
    why: "Example proposal",
    flaggedBy: "",
    reason: "",
    version: "proposal-version",
    origin: { threadId: thread.id, title: thread.title },
    trust: "proposed",
  }));
  let pending = notes;
  stack.use(installFakeEnvironment([thread], { acceptCommands: true }));
  stack.use(
    answerRpc("memory.summary", () =>
      Effect.succeed({
        total: pending.length,
        proposed: pending.length,
        disputed: 0,
        place: "p",
        person: true,
      }),
    ),
  );
  stack.use(
    answerRpc("memory.list", () => Effect.succeed(pending.map((n) => ({ ...n, place: "p" })))),
  );
  const review = vi.fn(({ key }: { key: string }) =>
    Effect.sync(() => {
      pending = pending.filter((note) => note.key !== key);
    }),
  );
  stack.use(answerRpc("memory.review", review));
  const confirm = vi.fn(
    (
      input: { notes: readonly { key: string; version: string }[] } | { confirmationId: string },
    ) => {
      const expiresAt = Date.now() + 5000;
      return Effect.sync(() => {
        if ("confirmationId" in input) {
          expect(input.confirmationId).toBe("review-receipt");
          pending = notes;
          return null;
        }
        const keys = new Set(input.notes.map((note) => note.key));
        pending = pending.filter((note) => !keys.has(note.key));
        return { id: "review-receipt", expiresAt };
      });
    },
  );
  stack.use(answerRpc("memory.confirmProposals", confirm));
  return { review, confirm, notes };
}

async function clickAtCenter(element: Element, overlay?: Element) {
  // A nested dialog slides in; a center read mid-transition misses once the click lands.
  const moving = [element.closest('[role="alertdialog"], [role="dialog"]') ?? element, overlay];
  await Promise.allSettled(
    moving
      .flatMap((node) => node?.getAnimations({ subtree: true }) ?? [])
      .filter((a) => a.effect?.getTiming().iterations !== Infinity)
      .map((a) => a.finished),
  );
  const { x, y, width, height } = element.getBoundingClientRect();
  const center = { x: x + width / 2, y: y + height / 2 };
  if (overlay) {
    const bounds = overlay.getBoundingClientRect();
    expect(center.x).toBeGreaterThan(bounds.left);
    expect(center.x).toBeLessThan(bounds.right);
    expect(center.y).toBeGreaterThan(bounds.top);
    expect(center.y).toBeLessThan(bounds.bottom);
  }
  await commands.clickAt(center.x, center.y);
}

async function desktopViewport() {
  const viewport = [window.innerWidth, window.innerHeight] as const;
  await page.viewport(900, 700);
  return { [Symbol.asyncDispose]: () => page.viewport(...viewport) };
}

it("puts the proposal dismissal dialog above Review for pointer clicks", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  await using _viewport = await desktopViewport();
  const thread = threadWithHistory("Review dialog", 1);
  const { review } = mockProposalReview(stack, thread, 7);
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  const popup = page.getByRole("dialog", { name: "Pending decisions" });
  await page.getByRole("button", { name: "Review decisions" }).click();
  await popup.getByRole("button", { name: "Review", exact: true }).first().click();
  const dismiss = popup.getByRole("button", { name: "Dismiss", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "Dismiss this proposal?" });
  const popupElement = popup.element();
  await dismiss.click();
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect.element(cancel).toHaveFocus();
  await clickAtCenter(cancel.element(), popupElement);
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(dismiss).toHaveFocus();
  expect(review).not.toHaveBeenCalled();
  await dismiss.click();
  const confirm = dialog.getByRole("button", { name: "Dismiss proposal" });
  await expect.element(confirm).toBeVisible();
  await clickAtCenter(confirm.element(), popupElement);
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(popup.getByRole("button", { name: "Confirm all 6" })).toBeVisible();
  expect(review).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      key: "review-1",
      action: { kind: "dismiss" },
    }),
  );
});

it.each(["Escape", "outside click", "last decision"] as const)(
  "returns Review focus to the composer and sends once after %s",
  async (close) => {
    using _storage = keepBrowserStorage();
    using stack = new DisposableStack();
    const thread = threadWithHistory(`Review focus ${close}`, 1);
    await using _viewport = await desktopViewport();
    gateProviderCatalog(stack).ready();
    mockProposalReview(stack, thread, 1);
    await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
    const editor = page.getByTestId("composer-editor");
    await editor.fill("Send once.");
    await page.getByRole("button", { name: "Review decisions" }).click();
    const popup = page.getByRole("dialog", { name: "Pending decisions" });
    await expect.element(popup).toBeVisible();
    if (close === "Escape") await userEvent.keyboard("{Escape}");
    else if (close === "outside click")
      await clickAtCenter(page.getByText(`${thread.id}: question 0`).element());
    else await popup.getByRole("button", { name: "Dismiss review-1" }).click();
    await expect.element(popup, { timeout: 2500 }).not.toBeInTheDocument();
    await expect.element(editor, { timeout: 2500 }).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(dispatchedCommands().filter(({ type }) => type === "message.dispatch")).toEqual([
        expect.objectContaining({ threadId: thread.id, text: "Send once." }),
      ]),
    );
  },
);

it("confirms all seven mixed proposals and restores them using the server receipt", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const thread = threadWithHistory("Mixed review", 1);
  const { confirm, notes } = mockProposalReview(stack, thread, 7);
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Review decisions" }).click();
  const popup = page.getByRole("dialog", { name: "Pending decisions" });
  await expect.element(popup.getByRole("button", { name: "+2 more" })).toBeVisible();
  expect(popup.getByText("Review proposal 7", { exact: true }).query()).toBeNull();
  await popup.getByRole("button", { name: "Confirm all 7" }).click();
  expect(confirm).toHaveBeenCalledWith({
    threadId: thread.id,
    notes: notes.map(({ key, version }) => ({ key, version })),
  });
  await popup.getByRole("button", { name: "Undo" }).click();
  await expect.element(popup.getByRole("button", { name: "Confirm all 7" })).toBeVisible();
});

it("uses the same group in the expanded Memory panel", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const thread = threadWithHistory("Panel proposals", 1);
  mockProposalReview(stack, thread, 7);
  const ref = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
  stack.defer(() => setMemoryPanel(ref, false));
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Review decisions" })).toBeVisible();
  await act(() => setMemoryPanel(ref, true));
  const panel = page.getByRole("region", { name: "Memory", exact: true });
  const proposals = panel.getByRole("region", { name: "Memory proposals" });
  await expect.element(proposals.getByRole("button", { name: "Confirm all 7" })).toBeVisible();
  await proposals.getByRole("button", { name: "+2 more" }).click();
  await expect.element(proposals.getByText("Review proposal 7", { exact: true })).toBeVisible();
});

it("keeps resolved call approvals and notes above the next prompt and reply", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const history = threadWithHistory("Card order", 2);
  const followup = DateTime.makeUnsafe("2026-03-17T19:12:32.000Z");
  const now = DateTime.toEpochMillis(followup);
  vi.setSystemTime(now);
  stack.defer(() => vi.useRealTimers());
  const thread = { ...history, runs: history.runs.slice(0, 1), items: history.items.slice(0, 2) };
  const pending = exactCall(thread);
  const resolved = { ...pending, state: "ran" as const, actor: "Owner" };
  const approval = Deferred.makeUnsafe<readonly CallApproval[]>();
  stack.use(installFakeEnvironment([thread], { acceptCommands: true }));
  stack.use(
    answerRpc("plugins.approvals", () =>
      Stream.succeed<readonly CallApproval[]>([pending]).pipe(
        Stream.concat(Stream.fromEffect(Deferred.await(approval))),
        Stream.concat(Stream.never),
      ),
    ),
  );
  stack.use(
    answerRpc("plugins.decide", () => {
      Deferred.doneUnsafe(approval, Effect.succeed([resolved]));
      return Effect.succeed(resolved);
    }),
  );
  stack.use(
    answerRpc("memory.summary", () =>
      Effect.succeed({ total: 1, proposed: 1, disputed: 0, place: "p", person: true }),
    ),
  );
  const note = {
    key: "small-batches",
    text: "Send changes in small batches.",
    kind: "feedback",
    scope: "project",
    trust: "proposed",
    source: "Agent",
    why: "",
    flaggedBy: "",
    reason: "",
    version: "proposal-version",
    captureBatch: "card-order-batch",
    origin: { threadId: thread.id, title: thread.title, turn: thread.runs[0]!.id },
  };
  stack.use(answerRpc("memory.list", () => Effect.succeed([{ ...note, place: "p" }])));
  stack.use(
    answerRpc("memory.confirmProposals", (input) =>
      Effect.sync(() => {
        if ("confirmationId" in input) {
          note.trust = "proposed";
          return null;
        }
        note.trust = "confirmed";
        return { id: "card-order-confirmation", expiresAt: now + 5000 };
      }),
    ),
  );
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  const first = page.getByText("Card order: question 0", { exact: true });
  const proposal = page.getByText(note.text, { exact: true });
  const card = page.getByRole("region", { name: "Exact call approval" });
  await expect.element(first).toBeVisible();
  // One exact call is waiting and one memory proposal: memory adds nothing to the count.
  await expect
    .element(page.getByText("1 waiting for your decision", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "Review decisions" }).click();
  await card.getByRole("button", { name: "Approve once" }).click();
  await expect.element(card.getByText(/Decision saved/)).toBeVisible();
  const batch = page.getByRole("region", { name: "Memory proposals" });
  await expect.element(batch.getByText(note.text, { exact: true })).toBeVisible();
  expect(page.getByText(note.text, { exact: true }).all()).toHaveLength(1);
  expect(batch.getByRole("button", { name: /Confirm all/ }).query()).toBeNull();
  await batch.getByRole("button", { name: "Confirm small-batches" }).click();
  await expect.element(proposal).toBeVisible();
  await expect.element(page.getByText("Memory proposals confirmed", { exact: true })).toBeVisible();
  await first.click();
  await page.getByRole("button", { name: "Review decisions" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.element(page.getByText("Memory proposals to review", { exact: true })).toBeVisible();
  await first.click();
  await page.getByRole("button", { name: "Review decisions" }).click();
  await expect.element(batch.getByText(note.text, { exact: true })).toBeVisible();
  await batch.getByRole("button", { name: "Confirm small-batches" }).click();

  const run = history.runs[1]!;
  await emitThreadEvent(thread.id, {
    type: "run.created",
    payload: { ...run, requestedAt: followup, startedAt: followup, completedAt: followup },
  });
  for (const item of history.items.slice(2)) {
    await emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: { ...item, startedAt: followup, completedAt: followup, updatedAt: followup },
    });
  }

  const next = page.getByText("Card order: question 1", { exact: true });
  const reply = page.getByText("Answer 1 for Card order.", { exact: true });
  await expect.element(reply).toBeVisible();
  await vi.waitFor(() => {
    const after = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(first.element(), proposal.element()), "proposal follows original prompt").toBe(
      true,
    );
    expect(after(first.element(), card.element()), "approval follows original prompt").toBe(true);
    expect(after(proposal.element(), next.element()), "proposal precedes follow-up").toBe(true);
    expect(after(card.element(), next.element()), "approval precedes follow-up").toBe(true);
    expect(after(next.element(), reply.element()), "follow-up precedes reply").toBe(true);
  });
});

it.each([
  { entry: "palette search", target: "No project" },
  { entry: "palette picker", target: "No project" },
  { entry: "palette picker", target: "Other project" },
  { entry: "palette picker", target: "No project (project)" },
  { entry: "sidebar button", target: "No project" },
  { entry: "sidebar button", target: "No project", activeLegacy: true },
  { entry: "sidebar button", target: "Other project" },
  { entry: "project menu", target: "No project" },
  { entry: "project menu", target: "No project", activeLegacy: true },
  { entry: "project menu", target: "Other project" },
  { entry: "chat breadcrumb", target: "No project" },
])("launches a thread in $target from the $entry", async (row) => {
  const { entry, target, activeLegacy } = row;
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const scratch = ProjectId.make("scratch-target");
  const legacy = ProjectId.make("legacy-scratch");
  const other = ProjectId.make("other-target");
  const prior = ProjectId.make("ordinary-no-project");
  const projectId =
    target === "No project" ? scratch : target === "No project (project)" ? prior : other;
  const fromSidebar = entry === "sidebar button" || entry === "project menu";
  // The sidebar and the New thread picker name No project after its machine.
  const folder = target === "No project" ? "No project · Render scenarios" : target;
  const thread = {
    ...threadWithHistory("Prior tab", 1),
    projectId:
      entry === "chat breadcrumb"
        ? scratch
        : entry === "palette search"
          ? prior
          : activeLegacy
            ? legacy
            : PROJECT_ID,
  };
  const pinnedAt = "2026-03-17T19:12:28.000Z";
  const extraProjects = [
    {
      id: scratch,
      title: "No project",
      workspaceRoot: "/Users/test-user/.banneret/scratch",
      pinnedAt,
    },
    {
      id: legacy,
      title: "No project",
      workspaceRoot: "/Users/test-user/.t3/scratch",
      legacyScratch: true,
    },
    { id: prior, title: "No project" },
    { id: other, title: "Other project", pinnedAt },
  ];
  stack.use(
    installFakeEnvironment(
      [
        thread,
        { ...threadWithHistory("Saved scratch", 1), projectId: scratch },
        { ...threadWithHistory("Saved other", 1), projectId: other },
      ],
      { extraProjects },
    ),
  );
  const resolveScratch = vi.fn(() => Effect.succeed({ projectId: scratch }));
  stack.use(answerRpc(WS_METHODS.projectsEnsureScratch, resolveScratch));
  const launch = vi.fn((_input: OrchestrationV2ThreadLaunchInput) => Effect.never);
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, ({ relativePath }: ProjectReadFileInput) =>
      Effect.succeed({
        relativePath,
        contents: "",
        byteLength: 0,
        truncated: false,
        exists: false,
      }),
    ),
  );
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  const viewport = [window.innerWidth, window.innerHeight] as const;
  await using _viewport = {
    [Symbol.asyncDispose]: async () => {
      if (fromSidebar) await page.viewport(...viewport);
    },
  };
  if (fromSidebar) {
    await page.viewport(1440, 900);
    localStorage.setItem("chat_thread_sidebar_open", "true");
  }
  gateProviderCatalog(stack).ready();
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await using _app = await openRoute(path, router, { boringSidebarEnabled: true });
  await expect.element(page.getByText("Prior tab: question 0", { exact: true })).toBeVisible();
  if (fromSidebar && !document.querySelector("[data-app-sidebar]")?.checkVisibility()) {
    await page.getByRole("button", { name: "Toggle main sidebar" }).click();
  }
  switch (entry) {
    case "palette search":
      await act(() => openCommandPalette({ query: `New thread in ${target}` }));
      await page
        .getByRole("option", {
          name: new RegExp(`^New thread in ${folder}(?! [·(])(?:$| )`),
        })
        .click();
      break;
    case "palette picker":
      await act(() => openCommandPalette({ open: "new-thread-in" }));
      await page
        .getByRole("option", {
          name:
            target === "No project (project)"
              ? /No project \(project\)/
              : new RegExp(`^${folder}(?! [·(])(?:$| )`),
        })
        .click();
      break;
    // Loading the sidebar can move folders. Its shift guard deliberately drops pointer
    // presses on moved rows, so use the keyboard to exercise the destination actions.
    case "sidebar button": {
      const button = page
        .getByTestId("sidebar-project-folder")
        .getByRole("button", { name: `New thread in ${folder}`, exact: true });
      await expect.element(button).toBeVisible();
      button.element().focus();
      await expect.element(button).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      break;
    }
    case "project menu": {
      const folderButton = page
        .getByTestId("sidebar-project-folder")
        .getByRole("button", { name: folder, exact: true });
      await expect.element(folderButton).toBeVisible();
      folderButton.element().focus();
      await expect.element(folderButton).toHaveFocus();
      await userEvent.keyboard("{Shift>}{F10}{/Shift}");
      await expect
        .element(page.getByRole("menuitem", { name: "New thread", exact: true }))
        .toHaveFocus();
      await userEvent.keyboard("{Enter}");
      break;
    }
    case "chat breadcrumb":
      await page
        .getByRole("navigation", { name: "Thread breadcrumb" })
        .getByRole("button", { name: `New thread in ${target}`, exact: true })
        .click();
      break;
  }
  await vi.waitFor(() => {
    const draftId = DraftId.make(router.state.location.pathname.split("/")[2] ?? "");
    expect(router.state.location.pathname).toMatch(/^\/draft\//);
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(projectId);
  });
  if (target === "No project" && entry !== "chat breadcrumb") {
    expect(resolveScratch).toHaveBeenCalledOnce();
  }
  const composer = page.getByTestId("composer-editor");
  await composer.click();
  await userEvent.type(composer, "Start in the chosen project.");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        initialMessage: expect.objectContaining({ text: "Start in the chosen project." }),
      }),
    ),
  );
});

forEachViewport("grouped proposals in the Review popover", async (at) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const thread = threadWithHistory("Review layout", 1);
  mockProposalReview(stack, thread, 7);
  await using _app = await openRoute(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Review decisions" }).click();
  const popup = page.getByRole("dialog", { name: "Pending decisions" });
  await expect.element(popup.getByRole("button", { name: "Confirm all 7" })).toBeInViewport();
  await expect.element(popup.getByRole("button", { name: "+2 more" })).toBeVisible();
  expectInside(popup.element(), windowRect(), "Review popover");
  expectUnclipped(popup.element(), "Review popover", "x");
  await at.screenshot();
});

it("opens the remembered Orchestrator surface tab from the chat header", async () => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const previous = useSurfaceState.getState();
  stack.defer(() => useSurfaceState.setState(previous, true));
  useSurfaceState.getState().setTab(personKey("", undefined), "memory");
  await using _app = await openOrchestrator(stack);
  const header = page.getByRole("button", { name: "Open Orchestrator surface", exact: true });
  await header.click();
  const tabs = page.getByRole("tablist", { name: "Orchestrator tabs" });
  await expect
    .element(tabs.getByRole("tab", { name: "Memory", exact: true }))
    .toHaveAttribute("aria-selected", "true");
});

forEachViewport("Orchestrator sidebar opens Work", async (at) => {
  using _storage = keepBrowserStorage();
  using stack = new DisposableStack();
  const previous = useSurfaceState.getState();
  stack.defer(() => useSurfaceState.setState(previous, true));
  localStorage.setItem("chat_thread_sidebar_open", "true");
  useSurfaceState.getState().setTab(personKey("", undefined), "memory");
  await using _app = await openOrchestrator(stack, undefined, undefined, true);
  await expect
    .element(page.getByRole("button", { name: "Open Orchestrator surface", exact: true }))
    .toBeInViewport();
  await page
    .getByRole("navigation", { name: "Threads", exact: true })
    .getByRole("button", { name: /^Orchestrator(?:\s|$)/ })
    .click();
  const tabs = page.getByRole("tablist", { name: "Orchestrator tabs" });
  await expect
    .element(tabs.getByRole("tab", { name: /^Work/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(tabs).toBeInViewport();
  await at.screenshot();
});
