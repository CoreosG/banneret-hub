import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { createMemoryHistory } from "@tanstack/react-router";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  TaskLeaseError,
  WS_METHODS,
  type BanneretWorkspace,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { answerRpc, ENVIRONMENT_ID, PROJECT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getRouter } from "../router";
import { installChatRouteCommands } from "../shortcuts/chatRouteCommands";
import { scratchDraftOwner } from "./scratchOwnership";
import { keepBrowserStorage } from "./test/browserStorage";
import { openWorkspaceDialog, useWorkspacesStore } from "./workspacesStore";

// App imports start primary discovery, so its HTTP fixture must already be installed.
await vi.hoisted(async () => {
  const { installFakeEnvironment } = await import("../../test/fakeEnvironment");
  installFakeEnvironment([], { scratchWorkspaceRoot: "/workspace/scratch" });
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const shell = (id: ProjectId, title: string): OrchestrationProjectShell => ({
  id,
  title,
  workspaceRoot: `/workspace/${title}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
});
const SCRATCH_ID = ProjectId.make("project-scratch");
const ADDED_ROOT = "/workspace/added";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const emptyState = () => button("Start without a project");
const switchQuestion = () => page.getByText(/Switch workspace\?/);

it("a new workspace keeps the chat it takes; an empty one keeps New thread and Add project", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(keepBrowserStorage());
  // The machine has one Default project and no No project home yet; asking for one adds it.
  const scratchAsked = Deferred.makeUnsafe<void>();
  const projectAdded = Deferred.makeUnsafe<ProjectId>();
  const addedIds: ProjectId[] = [];
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
      Stream.make(
        {
          kind: "snapshot" as const,
          snapshot: {
            schemaVersion: 1 as const,
            snapshotSequence: 1,
            projects: [shell(PROJECT_ID, "render")],
            threads: [],
            archivedThreads: [],
          },
        },
        { kind: "synchronized" as const },
      ).pipe(
        Stream.concat(
          Stream.fromEffect(Deferred.await(projectAdded)).pipe(
            Stream.map((id) => ({
              kind: "project.updated" as const,
              sequence: 2,
              project: shell(id, "added"),
            })),
          ),
        ),
        Stream.concat(
          Stream.fromEffect(Deferred.await(scratchAsked)).pipe(
            Stream.map(() => ({
              kind: "project.updated" as const,
              sequence: 3,
              project: shell(SCRATCH_ID, "scratch"),
            })),
          ),
        ),
        Stream.concat(Stream.never),
      ),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.projectsEnsureScratch, () =>
      Deferred.succeed(scratchAsked, undefined).pipe(Effect.as({ projectId: SCRATCH_ID })),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.filesystemBrowse, () =>
      Effect.succeed({ parentPath: "/workspace", entries: [] }),
    ),
  );
  stack.use(
    answerRpc(
      WS_METHODS.projectsMutate,
      (input: { projectId: ProjectId; workspaceRoot: string }) => {
        addedIds.push(input.projectId);
        return Deferred.succeed(projectAdded, input.projectId).pipe(
          Effect.as({
            ...shell(input.projectId, "added"),
            workspaceRoot: input.workspaceRoot,
            deletedAt: null,
          }),
        );
      },
    ),
  );
  stack.use(
    answerRpc(
      BANNERET_WORKSPACES_WS_METHODS.put,
      (input: { workspaces: ReadonlyArray<BanneretWorkspace> }) => Effect.succeed(input),
    ),
  );
  const viewport = [window.innerWidth, window.innerHeight] as const;
  stack.defer(async () => {
    await page.viewport(...viewport);
  });
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  stack.defer(installChatRouteCommands(router));
  const path = () => router.state.location.pathname;
  const openDraft = () =>
    useComposerDraftStore.getState().getDraftSession(DraftId.make(path().slice("/draft/".length)));
  // Home opens a draft in the Default workspace's project.
  await expect.poll(path, { timeout: 10_000 }).toMatch(/^\/draft\//);
  const defaultChat = path();
  const projectDraft = page.getByRole("heading", { name: /What should we build in/ });
  await expect.element(projectDraft).toBeVisible();

  const createWorkspace = async (name: string, project?: RegExp) => {
    await button("Switch workspace").click();
    await page.getByRole("menuitem", { name: "New workspace…" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(name);
    if (project) await page.getByRole("checkbox", { name: project }).click();
    await button("Create workspace").click();
    await expect.element(button("Create workspace")).not.toBeInTheDocument();
    return useWorkspacesStore.getState().activeId;
  };

  // A workspace that takes the open chat's project keeps that chat on screen.
  const visited: string[] = [];
  const stopWatching = router.history.subscribe(({ location }) => visited.push(location.pathname));
  expect(await createWorkspace("Work", /render/)).not.toBeNull();
  await expect.element(projectDraft).toBeVisible();
  expect(visited).toEqual([]);
  expect(path()).toBe(defaultChat);
  await expect.element(switchQuestion()).not.toBeInTheDocument();
  stopWatching();

  // Add project, the empty state's main button, adds it to the workspace on screen.
  const client = await createWorkspace("Client");
  await button("Add project").click();
  await page.getByRole("option", { name: /Local folder/ }).click();
  const folder = page.getByRole("combobox");
  await folder.fill(ADDED_ROOT);
  await userEvent.keyboard("{Enter}");
  await expect.poll(path, { timeout: 10_000 }).toMatch(/^\/draft\//);
  expect(addedIds).toEqual([openDraft()?.projectId]);
  expect(
    useWorkspacesStore.getState().local.find((workspace) => workspace.id === client)?.projectKeys,
  ).toEqual([`path:${ENVIRONMENT_ID}:${ADDED_ROOT}`]);
  await expect.element(projectDraft).toBeVisible();
  await expect.element(switchQuestion()).not.toBeInTheDocument();
  expect(useWorkspacesStore.getState().activeId).toBe(client);
  // The palette is still closing and the draft still resolving; either one shuts a menu opened now.
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.poll(() => router.state.resolvedLocation?.pathname).toBe(path());

  const solo = await createWorkspace("Side projects");
  expect(solo).not.toBeNull();
  await expect.element(emptyState()).toBeVisible();
  await expect.element(switchQuestion()).not.toBeInTheDocument();

  // The shortcut and the button both offer only this workspace's projects and No project.
  const noProject = page.getByRole("option", { name: /^No project/ });
  await userEvent.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");
  await expect.element(noProject).toBeVisible();
  await expect.element(page.getByRole("option", { name: /render/ })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(noProject).not.toBeInTheDocument();
  await button("New thread").click();
  await noProject.click();

  await expect.poll(path, { timeout: 10_000 }).toMatch(/^\/draft\//);
  const draft = openDraft();
  expect(draft?.projectId).toBe(SCRATCH_ID);
  expect(scratchDraftOwner(draft?.logicalProjectKey)).toBe(solo);
  expect(useWorkspacesStore.getState().activeId).toBe(solo);
  await expect.element(page.getByText("What should we work on?")).toBeVisible();
  await expect.element(switchQuestion()).not.toBeInTheDocument();

  // With text in that draft, New thread opens a second one, still in this workspace.
  const first = path();
  useComposerDraftStore.getState().setPrompt(DraftId.make(first.slice("/draft/".length)), "Notes");
  await button("New thread").click();
  await expect.poll(path, { timeout: 10_000 }).not.toBe(first);
  expect(scratchDraftOwner(openDraft()?.logicalProjectKey)).toBe(solo);
  await expect.element(page.getByText("What should we work on?")).toBeVisible();
  await expect.element(switchQuestion()).not.toBeInTheDocument();
  expect(useWorkspacesStore.getState().activeId).toBe(solo);
});

it("plugin results outlive a reopened list, and claims read as the provider declared them", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(keepBrowserStorage());
  const before = useWorkspacesStore.getState();
  stack.defer(() => {
    useWorkspacesStore.setState(before, true);
  });
  stack.defer(() => openWorkspaceDialog(null));
  const tools: BanneretWorkspace = {
    id: "tools",
    name: "Tools",
    kind: "solo",
    projectKeys: [],
    updatedAt: "2026-03-17T19:12:28.000Z",
  };
  useWorkspacesStore.setState({ local: [...before.local, tools] });

  const plugin = {
    source: "example",
    endpoint: "https://plugins.example.test/mcp",
    description: "Example tasks",
    auth: "service" as const,
    capabilities: ["tasks" as const],
  };
  // One machine's plugins. Each write and each held read is answered only when the test says so.
  const installed = new Set<unknown>();
  // What the provider's manifest says beyond the above; an older machine passes nothing on.
  let declared: { atomicClaim?: boolean; capabilities?: Array<"tasks" | "health"> } = {};
  const listOf = (workspaceId: unknown) =>
    installed.has(workspaceId) ? [{ ...plugin, ...declared }] : [];
  /** `asked` settles when the request arrives; `answer` takes why it failed, if it did. */
  const held = () => ({
    asked: Promise.withResolvers<void>(),
    answer: Promise.withResolvers<string | undefined>(),
  });
  const writes = [held(), held(), held(), held(), held()] as const;
  const heldReads: Array<ReturnType<typeof held>> = [];
  const sent: string[] = [];
  const write = (tag: string, workspaceId: unknown) =>
    Effect.suspend(() => {
      const next = writes[sent.push(tag) - 1]!;
      next.asked.resolve();
      return Effect.promise(() => next.answer.promise).pipe(
        Effect.flatMap((failure) => {
          if (failure !== undefined)
            return Effect.fail(new TaskLeaseError({ reason: "failed", detail: failure }));
          if (tag === "plugins.add") installed.add(workspaceId);
          else installed.delete(workspaceId);
          return Effect.succeed(listOf(workspaceId));
        }),
      );
    });
  stack.use(
    answerRpc("plugins.list", (input: { workspaceId: unknown }) =>
      Effect.suspend(() => {
        // What the machine had when asked, however late the reply is.
        const reply = listOf(input.workspaceId);
        const next = heldReads.shift();
        if (!next) return Effect.succeed(reply);
        next.asked.resolve();
        return Effect.promise(() => next.answer.promise).pipe(Effect.as(reply));
      }),
    ),
  );
  stack.use(
    answerRpc("plugins.preview", () =>
      Effect.succeed({
        ...plugin,
        ...declared,
        manifestUrl: "https://plugins.example.test/plugin.json",
        reviewId: "review",
      }),
    ),
  );
  stack.use(
    answerRpc("plugins.add", (input: { workspaceId: unknown }) =>
      write("plugins.add", input.workspaceId),
    ),
  );
  stack.use(
    answerRpc("plugins.remove", (input: { workspaceId: unknown }) =>
      write("plugins.remove", input.workspaceId),
    ),
  );

  const viewport = [window.innerWidth, window.innerHeight] as const;
  stack.defer(async () => {
    await page.viewport(...viewport);
  });
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });

  const dialog = page.getByRole("dialog");
  const inDialog = (name: string) => dialog.getByRole("button", { name, exact: true });
  const workspaceChoice = dialog.getByRole("combobox", { name: "Workspace" });
  const listed = dialog.getByText("Example tasks");
  const added = dialog.getByText(/^Plugin added/);
  const install = async () => {
    await dialog.getByRole("textbox", { name: "Plugin link" }).fill(plugin.endpoint);
    await inDialog("Review plugin").click();
    await inDialog("Install plugin").click();
    await expect.element(inDialog("Adding plugin…")).toBeDisabled();
  };
  const answer = async (write: ReturnType<typeof held>, failure?: string) => {
    await write.asked.promise;
    write.answer.resolve(failure);
  };

  openWorkspaceDialog({ kind: "manage", workspaceId: tools.id });
  // The project list shows the machine is connected.
  await expect
    .element(dialog.getByRole("checkbox", { name: /render/ }), { timeout: 10_000 })
    .toBeVisible();
  await inDialog("Plugins").click();
  await install();

  // General and back: the reopened list reads empty, and cannot install a second time.
  await inDialog("General").click();
  await inDialog("Plugins").click();
  await expect.element(inDialog("Adding plugin…")).toBeDisabled();
  await expect.element(listed).not.toBeInTheDocument();
  // Another workspace stays usable and hears nothing of this one.
  await workspaceChoice.selectOptions("Default");
  await expect.element(inDialog("Review plugin")).toBeEnabled();
  await workspaceChoice.selectOptions(tools.id);
  await expect.element(inDialog("Adding plugin…")).toBeDisabled();
  await answer(writes[0]);
  await expect.element(listed).toBeVisible();
  await expect.element(added).toBeVisible();

  // A removal ends while a reopened list is still reading: the older reply is ignored.
  await inDialog("Remove example").click();
  await inDialog("Confirm removal").click();
  await inDialog("General").click();
  const oldRead = held();
  heldReads.push(oldRead);
  await inDialog("Plugins").click();
  await oldRead.asked.promise;
  await answer(writes[1]);
  await expect.element(dialog.getByText("Plugin removed.")).toBeVisible();
  await act(() => oldRead.answer.resolve(undefined));
  await expect.element(listed).not.toBeInTheDocument();

  // A failure that lands while elsewhere waits for its own workspace.
  await install();
  await workspaceChoice.selectOptions("Default");
  await answer(writes[2], "The plugin server is unavailable. Try again later.");
  await expect.element(inDialog("Review plugin")).toBeEnabled();
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  await workspaceChoice.selectOptions(tools.id);
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("The plugin server is unavailable. Try again later.");
  await expect.element(added).not.toBeInTheDocument();
  expect(sent).toEqual(["plugins.add", "plugins.remove", "plugins.add"]);
  await install();
  await answer(writes[3]);
  await expect.element(listed).toBeVisible();
  await expect.element(added).toBeVisible();
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  expect(sent).toEqual(["plugins.add", "plugins.remove", "plugins.add", "plugins.add"]);

  // Claims on the installed plugin: nothing undeclared, each declaration, nothing without tasks.
  const exclusive = dialog.getByText(/only one gets it/);
  const shared = dialog.getByText(/both think they claimed/);
  const reopen = async () => {
    await inDialog("General").click();
    await inDialog("Plugins").click();
    await expect.element(listed).toBeVisible();
  };
  await expect.element(exclusive).not.toBeInTheDocument();
  await expect.element(shared).not.toBeInTheDocument();
  declared = { atomicClaim: true };
  await reopen();
  await expect.element(exclusive).toBeVisible();
  declared = { atomicClaim: false };
  await reopen();
  await expect.element(shared).toBeVisible();
  await expect.element(exclusive).not.toBeInTheDocument();
  declared = { atomicClaim: false, capabilities: ["health"] };
  await reopen();
  await expect.element(shared).not.toBeInTheDocument();

  // Review in a workspace without the plugin: cancel sends nothing, and a changed claim shows anew.
  declared = { atomicClaim: true };
  await workspaceChoice.selectOptions("Default");
  await dialog.getByRole("textbox", { name: "Plugin link" }).fill(plugin.endpoint);
  await inDialog("Review plugin").click();
  await expect.element(exclusive).toBeVisible();
  await inDialog("Back to link").click();
  await expect.element(exclusive).not.toBeInTheDocument();
  await inDialog("Review plugin").click();
  await inDialog("Install plugin").click();
  declared = { atomicClaim: false };
  await answer(writes[4], "Plugin details changed. Review the plugin again before installing.");
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Plugin details changed. Review the plugin again before installing.");
  await inDialog("Review plugin").click();
  await expect.element(shared).toBeVisible();
  await expect.element(exclusive).not.toBeInTheDocument();
  expect(sent).toHaveLength(5);
});
