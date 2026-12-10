import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { createMemoryHistory } from "@tanstack/react-router";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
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

import { answerRpc, PROJECT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getRouter } from "../router";
import { installChatRouteCommands } from "../shortcuts/chatRouteCommands";
import { scratchDraftOwner } from "./scratchOwnership";
import { keepBrowserStorage } from "./test/browserStorage";
import { useWorkspacesStore } from "./workspacesStore";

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

const button = (name: string) => page.getByRole("button", { name, exact: true });
const emptyState = () => button("Start without a project");
const switchQuestion = () => page.getByText(/Switch workspace\?/);

it("a new Solo workspace shows its empty state and New thread stays in it", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  // The machine has one Default project and no No project home yet; asking for one adds it.
  const scratchAsked = Deferred.makeUnsafe<void>();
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
          Stream.fromEffect(Deferred.await(scratchAsked)).pipe(
            Stream.map(() => ({
              kind: "project.updated" as const,
              sequence: 2,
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
    answerRpc(
      BANNERET_WORKSPACES_WS_METHODS.put,
      (input: { workspaces: ReadonlyArray<BanneretWorkspace> }) => Effect.succeed(input),
    ),
  );
  const viewport = [window.innerWidth, window.innerHeight] as const;
  stack.defer(() => void page.viewport(...viewport));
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
  // Home opens a draft in the Default workspace's project.
  await expect.poll(path, { timeout: 10_000 }).toMatch(/^\/draft\//);

  await button("Switch workspace").click();
  await page.getByRole("menuitem", { name: "New workspace…" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Side projects");
  await button("Create workspace").click();
  const solo = useWorkspacesStore.getState().activeId;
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
  const draft = useComposerDraftStore
    .getState()
    .getDraftSession(DraftId.make(path().slice("/draft/".length)));
  expect(draft?.projectId).toBe(SCRATCH_ID);
  expect(scratchDraftOwner(draft?.logicalProjectKey)).toBe(solo);
  expect(useWorkspacesStore.getState().activeId).toBe(solo);
  await expect.element(page.getByText("What should we work on?")).toBeVisible();
  await expect.element(switchQuestion()).not.toBeInTheDocument();

  // With that draft open, New thread keeps to it instead of going back to Default.
  await button("New thread").click();
  await expect.element(switchQuestion()).not.toBeInTheDocument();
  expect(useWorkspacesStore.getState().activeId).toBe(solo);
});
